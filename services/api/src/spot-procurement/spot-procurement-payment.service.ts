import { createHash } from "node:crypto";
import {
  appendRegisteredOperationalPayment,
  readRegisteredOperationalPayment,
  type OperationalPaymentResult,
  type OperationalPaymentSettledMeta
} from "../fund-account/registered-operational-payment";
import { BankFeeService } from "../fund-account/bank-fee.service";
import {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "../fund-account/bank-fee-validation";
import {
  assertPaymentExecutionAuthority,
  paymentExecutionAuditMetadata
} from "../payment/payment-execution-authority";
import type { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "../payment/payment-remaining-void.helper";
import { assertRegisteredPaymentActor } from "../payment/registered-payment-funding";
import {
  lockProcurementsInCanonicalOrder
} from "../expense-claim/expense-claim-procurement-links";
import { SpotPaymentExecutionNotificationService } from "./spot-payment-execution-notification.service";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { effectiveSpotCompanyPaymentAmount } from "./spot-payment-execution-duty";
import { chinaDateOnly, requiredPastChinaDate } from "@jiangkong/shared-domain";
import { assertProjectApprovalNodesConfigured } from "../approval/project-approval-configuration";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  resolveEffectiveRoleKeys,
  type RoleKey,
  type SpotProcurementPaymentMethod
} from "@jiangkong/shared-domain";
import { pendingRoleKeysForFrozenApprovalNode } from "../approval/approval-node-access";
import {
  hasInvalidLegacySerialCutoverMarker,
  isLegacySerialCutoverRound,
  pendingSpotPaymentPayerApprovalRoles,
  planSpotPaymentApprovalCutover
} from "./spot-payment-approval-cutover";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { ApprovalFormService } from "../approval/approval-form.service";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { snapshotApprovalSignature, verifyApprovalSignatureSnapshot, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { assertCanWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { PrismaService } from "../database/prisma.service";
import { lockActiveProjectForUpdate, lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { FileService } from "../file/file.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import { isWithinPostgresBigIntRange } from "../money/money-storage-range";
import {
  isPostgresSerializationFailure,
  postgresSqlState
} from "../project/project-operating-constraint";
import type { CreateDirectSpotPaymentDto } from "./dto/create-direct-spot-payment.dto";
import type { RecordSpotProcurementPaymentDto } from "./dto/record-spot-procurement-payment.dto";
import type { AbandonSpotProcurementPaymentDraftDto } from "./dto/abandon-spot-procurement-payment-draft.dto";
import type { ReviewSpotProcurementPaymentDto } from "./dto/review-spot-procurement-payment.dto";
import type { UpdateSpotPaymentPayerDto } from "./dto/update-spot-payment-payer.dto";
import {
  type SpotProcurementPaymentAttachmentDto,
  type SpotProcurementPaymentChannelDto,
  SPOT_PROCUREMENT_PAYMENT_METHODS,
  type SpotProcurementPaymentPath,
  type UpdateSpotProcurementPaymentDraftDto
} from "./dto/update-spot-procurement-payment-draft.dto";
import { SpotProcurementClosureService } from "./spot-procurement-closure.service";
import {
  batchPaymentApprovalNodes,
  paymentApprovalNodes,
  type SpotProcurementApprovalNode
} from "./spot-procurement-approval-nodes";
import { deriveSpotProcurementPaymentExecutionStatus } from "./spot-procurement-payment-status";
import { isSpotPaymentPayerTaskComplete } from "./spot-payment-payer-task";
import { SpotProcurementPilotService } from "./spot-procurement-pilot.service";
import { SpotProcurementPaymentArchiveService } from "./spot-procurement-payment-archive.service";
import {
  buildSpotPaymentVoidRemainingOperatingSnapshot,
  SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
  SPOT_PROCUREMENT_PAYMENT_EXECUTION_SOURCE_TYPE,
  SpotProcurementPaymentApprovalOperatingSourceAdapter
} from "./spot-procurement-operating-source.adapter";
import { SPOT_PROCUREMENT_BUSINESS_TYPES } from "./spot-procurement.constants";
import { calculateSpotProcurementLine } from "./spot-procurement-money";

const HANDLER_ROLES = new Set<RoleKey>([
  "material_staff",
  "material_director"
]);
const VOID_ROLES = new Set<RoleKey>([
  "project_manager",
  "finance_director"
]);
const ACTIVE_CAPACITY_STATUSES = new Set([
  "approval_pending",
  "approved",
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "settled"
]);
const PLANNED_PAYMENT_STATUSES = ACTIVE_CAPACITY_STATUSES;
const PAYER_TASK_COMPLETED_ERROR = {
  code: "SPOT_PAYMENT_PAYER_TASK_COMPLETED",
  message: "付款主体任务已由其他岗位完成，请刷新后查看最新事实"
} as const;
const EXISTING_PAYER_IMMUTABLE_ERROR = {
  code: "SPOT_PAYMENT_EXISTING_PAYER_IMMUTABLE",
  message: "已有付款主体只能补齐名称或拟付款方式，不能变更主体"
} as const;
const NON_VOIDABLE_EXECUTION_STATUSES = new Set([
  "partially_paid",
  "paid",
  "settled"
]);
const VOIDABLE_PAYMENT_STATUSES = new Set([
  "draft",
  "approval_pending",
  "approved_pending_payment"
]);
const PAYMENT_METHODS = new Set<string>(
  SPOT_PROCUREMENT_PAYMENT_METHODS
);
const VAT_RATE_PERCENT = /^(?:(?:0|[1-9]\d?)(?:\.\d{1,2})?|100(?:\.0{1,2})?)$/u;
type VersionLockRow = {
  requestProtocolVersion: number;
  id: string;
  procurementId: string;
  projectId: string;
  procurementCode: string;
  currentVersionId: string | null;
  rootStatus: string;
  versionStatus: string;
  versionNo: number;
  supplierPartyId: string | null;
  supplierKey: string;
  supplierNameSnapshot: string;
  handlerUserId: string;
  totalAmountCents: bigint;
};

type PaymentLockRow = {
  id: string;
  projectId: string;
  procurementId: string;
  procurementVersionId: string;
  code: string;
  status: string;
  settlementAmountCents: bigint;
  supplierBalanceAmountCents: bigint;
  companyPaymentAmountCents: bigint;
  paidAmountCents: bigint;
  executedSupplierBalanceAmountCents: bigint;
  canceledAmountCents: bigint;
  canceledCompanyPaymentAmountCents: bigint;
  canceledSupplierBalanceAmountCents: bigint;
  paymentPath: string | null;
  paymentMethod: string | null;
  payeePartyId: string | null;
  payeeUserId: string | null;
  payeeNameSnapshot: string | null;
  payeeAccountNameSnapshot: string | null;
  payeeBankNameSnapshot: string | null;
  payeeBankAccountSnapshot: string | null;
  expectedPaymentAt: Date | null;
  paymentNote: string | null;
  supportingAttachmentFileId: string | null;
  merchantPaymentProofFileId: string | null;
  balanceOverrideReason: string | null;
  handlerUserId: string;
  createdByUserId: string;
  submittedAt: Date | null;
  approvedAt: Date | null;
  invalidatedAt: Date | null;
  invalidatedByUserId: string | null;
  invalidatedReason: string | null;
  paymentType: string | null;
  merchantNameSnapshot: string | null;
  merchantPayeeMismatchNote: string | null;
  originalDebtorCompanyId: string | null;
  payerAccountKind: string | null;
  payerCompanyEntityId: string | null;
  payerCompanyNameSnapshot: string | null;
  payerUnifiedSocialCreditCodeSnapshot: string | null;
  approvalAmountCents: bigint;
  primaryPaymentChannelId: string | null;
  factsFrozenAt: Date | null;
  draftOrigin: string | null;
  actualPurchaseBatchId?: string | null;
  actualLines?: Prisma.JsonValue | null;
  closedShortAt?: Date | null;
  closedShortReason?: string | null;
  sourcePaymentId: string | null;
  updatedAt: Date;
};

type PaymentReservationLockRow = {
  paymentId: string;
  amountCents: bigint;
  releasedAmountCents: bigint;
  status: string;
};

type ApprovalLockRow = {
  id: string;
  status: string;
  currentNodeIndex: number;
  frozenNodes: Prisma.JsonValue;
  applicantUserId: string;
};

type SpotPaymentExecutionRow = {
  id: string;
  paymentId: string;
  amountCents: bigint;
  paidAt: Date;
  paymentMethod: string;
  paymentChannelId: string | null;
  executedByUserId: string;
  voucherFileId: string | null;
  idempotencyKey: string;
  voidedAt: Date | null;
  voidedByUserId: string | null;
  voidReason: string | null;
  createdAt: Date;
};

type PreparedPayment = {
  settlementAmountCents: bigint;
  supplierBalanceAmountCents: bigint;
  companyPaymentAmountCents: bigint;
  paymentPath: SpotProcurementPaymentPath | null;
  paymentMethod: string | null;
  payeePartyId: string | null;
  payeeUserId: string | null;
  payeeNameSnapshot: string;
  payeeAccountNameSnapshot: string | null;
  payeeBankNameSnapshot: string | null;
  payeeBankAccountSnapshot: string | null;
  expectedPaymentAt: Date | null;
  paymentNote: string | null;
  supportingAttachmentFileId: string | null;
  merchantPaymentProofFileId: string | null;
  balanceOverrideReason: string | null;
};

@Injectable()
export class SpotProcurementPaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pilot: SpotProcurementPilotService,
    private readonly auth: AuthService,
    private readonly files: FileService,
    private readonly approvalForms: ApprovalFormService,
    private readonly closure: SpotProcurementClosureService,
    private readonly archives?: SpotProcurementPaymentArchiveService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService(),
    @Optional() private readonly paymentNotifications?: SpotPaymentExecutionNotificationService,
    @Optional() private readonly rejectionNotifications?: IndependentRejectionNotificationService,
    @Optional() private readonly bankFees?: BankFeeService,
    @Optional() private readonly operatingLedger?: OperatingLedgerService
  ) {}

  /** Internal cutover operation for an authorized caller with application writers frozen. */
  migrateLegacyApprovalRound(paymentId: string, actorUserId: string) {
    return this.runWrite(() => this.runSerializable(async (tx) => {
      const version = await this.requireLockedVersionForPayment(tx, paymentId);
      const payments = await this.lockProcurementPayments(tx, version.procurementId);
      const payment = this.requirePayment(payments, paymentId);
      if (payment.status !== "approval_pending") {
        throw new ConflictException("只有在途零采付款可迁移审批轮次");
      }
      const paymentSource = await tx.spotProcurementPayment.findUnique({
        where: { id: paymentId },
        select: { actualPurchaseBatchId: true }
      });
      if (!paymentSource || paymentSource.actualPurchaseBatchId) {
        throw new ConflictException("采购批次付款不适用历史审批迁移");
      }
      const approval = await this.requireLockedApproval(tx, paymentId);
      const pendingRounds = await tx.approvalInstance.count({
        where: {
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: paymentId,
          status: "approval_pending"
        }
      });
      if (pendingRounds !== 1) {
        throw new ConflictException("在途审批轮次不唯一，请核对原付款记录");
      }
      await this.requireActiveUser(tx, actorUserId, "审批迁移经办人不存在或已停用");
      if (isLegacySerialCutoverRound(approval.frozenNodes)) {
        return { status: "already_mapped" as const };
      }

      const methodCount = await tx.spotProcurementPaymentMethodOption.count({
        where: { paymentId }
      });
      if (!isSpotPaymentPayerTaskComplete(payment, methodCount)) {
        throw new ConflictException("原付款主体或拟付款方式未核对完成");
      }
      const actionLogs = await tx.approvalActionLog.findMany({
        where: { approvalInstanceId: approval.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      });
      const plan = planSpotPaymentApprovalCutover({ ...approval, actionLogs });
      if (plan.status === "blocked") {
        throw new ConflictException("原审批岗位或签批记录无法唯一对应，请核对后再迁移");
      }
      for (const log of actionLogs.filter(({ action }) => action === "approve")) {
        const signature = await tx.handwrittenSignatureVersion.findUnique({
          where: { id: log.signatureVersionIdSnapshot! }
        });
        if (!signature || signature.source !== "canvas" ||
            signature.userId !== log.actorUserId ||
            signature.fileId !== log.signatureFileIdSnapshot ||
            signature.contentSha256.toLowerCase() !== log.signatureSha256Snapshot?.toLowerCase()) {
          throw new BadRequestException("原审批签名版本与签批记录不一致");
        }
        const { file, buffer } = await this.files.getFileBuffer(signature.fileId, tx);
        if (file.storageStatus !== "active" ||
            file.contentSha256?.toLowerCase() !== signature.contentSha256.toLowerCase()) {
          throw new BadRequestException("原审批签名文件状态或摘要不一致");
        }
        verifyApprovalSignatureSnapshot(buffer, signature.contentSha256);
      }

      await tx.approvalInstance.update({
        where: { id: approval.id },
        data: {
          currentNodeIndex: plan.pendingNodeIndexes[0]!,
          frozenNodes: plan.frozenNodes as unknown as Prisma.InputJsonValue
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "spot_procurement.payment.approval.legacy_cutover",
        businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        businessId: payment.id,
        metadata: {
          approvalInstanceId: approval.id,
          previousNodeIndex: approval.currentNodeIndex,
          completedActionIds: plan.completedActionIds,
          pendingNodeIndexes: plan.pendingNodeIndexes
        }
      });
      return { status: "mapped" as const, pendingNodeIndexes: plan.pendingNodeIndexes };
    }));
  }

  async recordExecution(
    paymentId: string,
    actorUserId: string,
    input: RecordSpotProcurementPaymentDto
  ): Promise<{
    execution: {
      id: string;
      amountCents: string;
      voucherFileId: string | null;
      paidAt: string;
      paymentMethod: string;
      paymentChannelId: string | null;
      idempotencyKey: string;
      voucherFileIds: string[];
      registeredFunding?: OperationalPaymentResult;
    };
    payment: {
      id: string;
      status: string;
      paidAmountCents: string;
      remainingCompanyPaymentAmountCents: string;
    };
  }> {
    const amountCents = parsePositiveExecutionAmount(
      input.amountCents
    );
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    if (!input.registeredFunding) {
      throw new BadRequestException("零星采购实际付款必须选择已登记资金账户");
    }
    const registeredFundingInput = input.registeredFunding;
    assertAttachedBankFeeAccountEligible(
      registeredFundingInput.scopeKey,
      bankFeeCents,
      input.feeSourceAllocations
    );
    let paidAt: Date;
    try { paidAt = requiredPastChinaDate(input.paidAt, "实付日期"); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "实付日期格式不正确，请核对实际日期"); }
    if (!PAYMENT_METHODS.has(input.paymentMethod)) {
      throw new BadRequestException("实际付款方式不正确");
    }
    const voucherFileIds = requiredExecutionVoucherFileIds(input);
    const voucherFileId = voucherFileIds[0];
    const paymentChannelId = optionalExecutionText(input.paymentChannelId);
    const idempotencyKey = requiredExecutionText(
      input.idempotencyKey,
      "幂等键不能为空",
      128,
      "幂等键不能超过 128 个字符"
    );
    const confirmationPassword = requiredExecutionText(
      input.confirmationPassword,
      "请输入当前登录密码",
      256,
      "当前密码不能超过 256 个字符"
    );
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = input.voidRemainingReason?.trim() ?? "";
    if (
      voidRemainingAfterPayment &&
      (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)
    ) {
      throw new BadRequestException("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
    }

    await Promise.all(
      voucherFileIds.map((fileId) =>
        this.files.assertCanDownloadFileById(fileId, actorUserId)
      )
    );
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { spotProcurementPayment?: { findUnique?: unknown } })?.spotProcurementPayment?.findUnique === "function" &&
      typeof (this.prisma as unknown as { spotProcurementPaymentExecution?: { findUnique?: unknown } })?.spotProcurementPaymentExecution?.findUnique === "function";
    let skipPasswordForReplay = false;
    if (hasPreCheckPrisma) {
      const fundingScope = await this.prisma.spotProcurementPayment.findUnique({
        where: { id: paymentId },
        select: { id: true, projectId: true, status: true }
      });
      if (fundingScope === null) {
        throw new NotFoundException("付款申请不存在");
      }
      if (fundingScope) {
        if (
          input.registeredFunding &&
          typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
        ) {
          await assertRegisteredPaymentActor(this.prisma as unknown as Prisma.TransactionClient, actorUserId);
        }
        const existingByIdempotencyKey = await this.prisma.spotProcurementPaymentExecution.findUnique({
          where: { idempotencyKey },
          select: { id: true }
        });
        if (existingByIdempotencyKey) {
          skipPasswordForReplay = true;
        } else {
          if (
            fundingScope.projectId &&
            typeof (this.prisma as unknown as { user?: { findUnique?: unknown } })?.user?.findUnique === "function" &&
            typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
          ) {
            await this.requireActiveUser(
              this.prisma as unknown as Prisma.TransactionClient,
              actorUserId,
              "实际付款登记人不存在或已停用"
            );
            const actorRoles = await this.loadActorRoleScopes(
              this.prisma as unknown as Prisma.TransactionClient,
              actorUserId,
              fundingScope.projectId
            );
            if (actorRoles.isSuperAdmin) {
              throw new ForbiddenException("技术管理员不能登记零星采购实际付款");
            }
            const isPublicCashFunding = input.registeredFunding?.scopeKey === "public_cash";
            if (isPublicCashFunding) {
              if (
                typeof (this.prisma as unknown as { registeredFundAccount?: { findUnique?: unknown } })?.registeredFundAccount?.findUnique === "function" &&
                typeof (this.prisma as unknown as { publicCashCustody?: { findUnique?: unknown } })?.publicCashCustody?.findUnique === "function"
              ) {
                await assertPaymentExecutionAuthority(
                  this.prisma as unknown as Prisma.TransactionClient,
                  {
                    actorUserId,
                    accountKind: "public_cash",
                    directorProxyReason: input.directorProxyReason,
                    globalRoles: actorRoles.globalRoleKeys,
                    effectiveRoles: actorRoles.effectiveRoleKeys
                  }
                );
              } else if (!actorRoles.globalRoleKeys.includes("comprehensive_director")) {
                throw new ForbiddenException("只有当前具名公共现金保管人可以登记公共现金实际付款");
              }
            } else {
              await assertPaymentExecutionAuthority(
                this.prisma as unknown as Prisma.TransactionClient,
                {
                  actorUserId,
                  accountKind: "company",
                  directorProxyReason: input.directorProxyReason,
                  globalRoles: actorRoles.globalRoleKeys,
                  effectiveRoles: actorRoles.effectiveRoleKeys
                }
              );
            }
          }
          if (
            typeof fundingScope.status === "string" &&
            !["approved_pending_payment", "partially_paid"].includes(fundingScope.status)
          ) {
            throw new ConflictException(
              fundingScope.status === "approval_pending"
                ? "当前付款申请尚未批准，不能登记实际付款"
                : "当前付款申请状态不允许登记实际付款"
            );
          }
        }
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    try {
      const result = await this.runSerializable(async (tx) => {
        const fundingScope =
          await tx.spotProcurementPayment.findUnique({
            where: { id: paymentId },
            select: { id: true, projectId: true }
          });
        if (!fundingScope) {
          throw new NotFoundException("付款申请不存在");
        }
        // 统一锁序：项目 -> 资金账户 -> 采购版本 -> 该采购全部付款 -> 实付明细。
        await lockActiveProjectForUpdate(
          tx,
          fundingScope.projectId
        );
        await assertRegisteredPaymentActor(tx, actorUserId);
        await tx.$queryRaw`SELECT id FROM public."RegisteredFundAccount" WHERE "scopeKey" = ${registeredFundingInput.scopeKey} FOR UPDATE`;
        const version = await this.requireLockedVersionForPayment(
          tx,
          paymentId
        );
        this.pilot.assertEnabled(version.projectId);
        const procurementPayments =
          await this.lockProcurementPayments(
            tx,
            version.procurementId
          );
        const payment = this.requirePayment(
          procurementPayments,
          paymentId
        );
        if (
          fundingScope.id !== payment.id ||
          fundingScope.projectId !== version.projectId ||
          fundingScope.projectId !== payment.projectId
        ) {
          throw new ConflictException(
            "零星采购付款的项目资金范围已变化，请刷新后重试"
          );
        }
        const isRealFormPayment = Boolean(payment.paymentType);
        await this.requireActiveUser(
          tx,
          actorUserId,
          "实际付款登记人不存在或已停用"
        );
        const actorRoles = await this.loadActorRoleScopes(
          tx,
          actorUserId,
          version.projectId
        );
        if (actorRoles.isSuperAdmin) {
          throw new ForbiddenException("技术管理员不能登记零星采购实际付款");
        }
        const isPublicCashFunding =
          input.registeredFunding?.scopeKey === "public_cash" ||
          (!input.registeredFunding && payment.payerAccountKind === "public_cash");
        const authority = await assertPaymentExecutionAuthority(tx, {
          actorUserId,
          accountKind: isPublicCashFunding ? "public_cash" : "company",
          directorProxyReason: input.directorProxyReason,
          globalRoles: actorRoles.globalRoleKeys,
          effectiveRoles: actorRoles.effectiveRoleKeys
        });
        if (voidRemainingAfterPayment) {
          const voidChannel =
            payment.payerAccountKind === "public_cash"
              ? "public_cash"
              : payment.payerAccountKind === "company"
                ? "company"
                : "any";
          await assertVoidRemainingAuthority(tx, {
            actorUserId,
            channel: voidChannel,
            globalRoles: actorRoles.globalRoleKeys,
            projectRoles: actorRoles.projectRoleKeys
          });
        }

        let effectiveOriginalDebtorCompanyId =
          payment.originalDebtorCompanyId ?? null;
        if (
          effectiveOriginalDebtorCompanyId === null &&
          payment.status === "approved_pending_payment" &&
          payment.paidAmountCents === 0n &&
          payment.payerAccountKind === "company" &&
          payment.payerCompanyEntityId &&
          payment.payerCompanyNameSnapshot?.trim() &&
          payment.paymentType &&
          payment.factsFrozenAt &&
          typeof (tx.spotProcurementPayment as { update?: unknown })?.update === "function"
        ) {
          // 历史存量「待定/公共现金过审后改公司主体」单据若在迁移前未初始化 originalDebtorCompanyId，
          // 在首笔实付前经由 jg_spot_freeze_original_debtor 触发器一次性原子冻结。
          const frozen = await tx.spotProcurementPayment.update({
            where: { id: payment.id },
            data: {
              payerAccountKind: "company",
              payerCompanyEntityId: payment.payerCompanyEntityId,
              payerCompanyNameSnapshot: payment.payerCompanyNameSnapshot
            },
            select: { originalDebtorCompanyId: true }
          });
          effectiveOriginalDebtorCompanyId =
            frozen?.originalDebtorCompanyId ?? null;
        }
        const registeredOperation = {
          sourceType: "spot_procurement_payment_execution" as const,
          actorUserId,
          projectId: version.projectId,
          originalDebtorCompanyId: effectiveOriginalDebtorCompanyId,
          amountCents,
          paidAt,
          directorProxyReason: input.directorProxyReason,
          effectiveRoles: actorRoles.effectiveRoleKeys
        };
        const projectWithoutDebtorCompany =
          registeredOperation.originalDebtorCompanyId === null &&
          (payment.payerAccountKind === "public_cash" ||
            payment.payerAccountKind === "pending" ||
            payment.payerCompanyEntityId == null);
        if (!registeredOperation.originalDebtorCompanyId && !projectWithoutDebtorCompany) {
          throw new ConflictException("原付款首次批准的债务公司未明确，请先核对原单");
        }
        const existingByIdempotencyKey =
          await tx.spotProcurementPaymentExecution.findUnique({
            where: { idempotencyKey },
            include: { registeredOperationalPayment: { select: { id: true } } }
          });
        if (existingByIdempotencyKey) {
          if (isRealFormPayment) {
            await this.assertSameRealExecutionFacts(
              tx,
              existingByIdempotencyKey,
              {
                paymentId,
                amountCents,
                paidAt,
                paymentMethod: input.paymentMethod,
                actorUserId,
                voucherFileIds,
                paymentChannelId
              }
            );
          } else {
            this.assertSameExecutionFacts(existingByIdempotencyKey, {
              paymentId,
              amountCents,
              paidAt,
              paymentMethod: input.paymentMethod,
              actorUserId,
              voucherFileId
            });
          }
          await this.assertSameVoidRemainingExecutionFacts(
            tx,
            payment,
            existingByIdempotencyKey.id,
            { voidRemainingAfterPayment, voidRemainingReason }
          );
          const funding = await readRegisteredOperationalPayment(tx, {
            ...registeredOperation,
            executionId: existingByIdempotencyKey.id,
            funding: registeredFundingInput
          });
          if (!funding) {
            throw new ConflictException("原实付记录缺少已登记资金账户资金明细，请核对原单后处理");
          }
          return this.executionReadModel(
            existingByIdempotencyKey,
            payment,
            isRealFormPayment ? voucherFileIds : undefined,
            funding
          );
        }
        const pendingDiscrepancy =
          await tx.spotProcurementDiscrepancy.findFirst({
            where: {
              procurementId: version.procurementId,
              status: "pending_resolution",
              invalidatedAt: null
            },
            select: { id: true }
          });
        if (pendingDiscrepancy) {
          throw new ConflictException(
            "收货差异正在等待物资主管确认，暂不能登记实际付款"
          );
        }

        if (
          !["approved_pending_payment", "partially_paid"].includes(
            payment.status
          )
        ) {
          throw new ConflictException(
            payment.status === "approval_pending"
              ? "当前付款申请尚未批准，不能登记实际付款"
              : "当前付款申请状态不允许登记实际付款"
          );
        }

        let approvedChannel: { id: string; channelType: string } | null = null;
        if (isRealFormPayment) {
          const payerSatisfied =
            isSpotPaymentPayerTaskComplete(payment, 1) ||
            Boolean(input.registeredFunding);
          if (
            !payerSatisfied ||
            !payment.payeeNameSnapshot ||
            !paymentChannelId
          ) {
            throw new ConflictException(
              "付款主体、收款对象或付款渠道未冻结，不能登记实际付款"
            );
          }
          const [methods, channels] = await Promise.all([
            tx.spotProcurementPaymentMethodOption.findMany({
              where: { paymentId: payment.id },
              select: { paymentMethod: true }
            }),
            tx.spotProcurementPaymentChannel.findMany({
              where: { paymentId: payment.id },
              select: { id: true, channelType: true }
            })
          ]);
          if (!methods.some((row) => row.paymentMethod === input.paymentMethod)) {
            throw new BadRequestException("实际付款方式不在审批通过的拟付款方式内");
          }
          approvedChannel = channels.find((row) => row.id === paymentChannelId) ?? null;
          if (!approvedChannel || approvedChannel.channelType !== input.paymentMethod) {
            throw new BadRequestException("实际付款渠道不属于审批通过的付款方式");
          }
        }

        const effectiveCompanyPaymentAmountCents =
          this.effectiveCompanyPaymentAmount(payment);
        const remainingCompanyPaymentAmountCents =
          effectiveCompanyPaymentAmountCents -
          payment.paidAmountCents;
        if (
          remainingCompanyPaymentAmountCents <= 0n ||
          amountCents > remainingCompanyPaymentAmountCents
        ) {
          throw new BadRequestException(
            `实付金额超过剩余公司付款额度，当前最多可实付 ¥${formatMoneyCentsAsYuan(
              remainingCompanyPaymentAmountCents > 0n
                ? remainingCompanyPaymentAmountCents
                : 0n
            )}`
          );
        }
        if (
          voidRemainingAfterPayment &&
          amountCents === remainingCompanyPaymentAmountCents
        ) {
          throw new BadRequestException("本次实付已全额结清，无剩余未付金额可作废");
        }

        const vouchers = isRealFormPayment
          ? await tx.fileObject.findMany({
              where: { id: { in: voucherFileIds } },
              select: { id: true, storageStatus: true, uploadedByUserId: true }
            })
          : [await tx.fileObject.findUnique({
              where: { id: voucherFileId },
              select: { id: true, storageStatus: true, uploadedByUserId: true }
            })];
        if (vouchers.length !== voucherFileIds.length || vouchers.some((voucher) => !voucher)) {
          throw new NotFoundException("付款凭证不存在");
        }
        for (const voucher of vouchers) {
          if (voucher!.storageStatus !== "active") {
            throw new BadRequestException("付款凭证当前不可用");
          }
          await this.files.assertCanDownloadFile(tx, voucher!.id, actorUserId);
        }
        if (assertPasswordInTx) {
          await assertPasswordInTx(tx);
        } else {
          await this.auth.confirmPassword(actorUserId, confirmationPassword, tx);
        }

        const activeExecutions =
          await this.lockActivePaymentExecutions(
            tx,
            payment.id
          );
        const activeExecutionTotal = activeExecutions.reduce(
          (total, execution) =>
            total +
            dbMoneyToBigInt(
              execution.amountCents,
              "零星采购实际付款金额"
            ),
          0n
        );
        if (activeExecutionTotal !== payment.paidAmountCents) {
          throw new ConflictException(
            "付款累计已付与实际付款明细不一致，请联系财务核对"
          );
        }

        const existingVoucher = isRealFormPayment
          ? await tx.spotProcurementPaymentExecutionVoucher.findFirst({
              where: { fileId: { in: voucherFileIds } },
              select: { id: true, paymentExecutionId: true, fileId: true }
            })
          : await tx.spotProcurementPaymentExecution.findFirst({
              where: {
                voucherFileId,
                voidedAt: null
              },
              select: {
                id: true,
                paymentId: true,
                voucherFileId: true
              }
            });
        if (existingVoucher) {
          throw new ConflictException(
            "该付款凭证已绑定其他有效实际付款记录"
          );
        }
        await Promise.all(
          voucherFileIds.map((fileId) =>
            this.files.assertFileHasNoBusinessBinding(tx, fileId)
          )
        );

        const newPaidAmountCents =
          payment.paidAmountCents + amountCents;
        const remainingAfterThisCents =
          effectiveCompanyPaymentAmountCents - newPaidAmountCents;
        const didVoidRemaining =
          voidRemainingAfterPayment && remainingAfterThisCents > 0n;
        const nextCanceledCompanyPaymentAmountCents = didVoidRemaining
          ? payment.canceledCompanyPaymentAmountCents + remainingAfterThisCents
          : payment.canceledCompanyPaymentAmountCents;
        const nextCanceledAmountCents = didVoidRemaining
          ? payment.canceledAmountCents + remainingAfterThisCents
          : payment.canceledAmountCents;
        const newStatus =
          deriveSpotProcurementPaymentExecutionStatus({
            ...payment,
            paidAmountCents: newPaidAmountCents,
            canceledCompanyPaymentAmountCents: nextCanceledCompanyPaymentAmountCents
          });
        const execution =
          await tx.spotProcurementPaymentExecution.create({
            data: {
              paymentId: payment.id,
              amountCents,
              paidAt,
              paymentMethod: input.paymentMethod,
              ...(isRealFormPayment
                ? { paymentChannelId: approvedChannel!.id }
                : {}),
              executedByUserId: actorUserId,
              voucherFileId: isRealFormPayment ? null : voucherFileId,
              idempotencyKey
            }
          });
        if (isRealFormPayment) {
          await tx.spotProcurementPaymentExecutionVoucher.createMany({
            data: voucherFileIds.map((fileId, index) => ({
              paymentExecutionId: execution.id,
              fileId,
              sortOrder: index + 1,
              uploadedByUserId: actorUserId
            }))
          });
        }
        let opMeta: OperationalPaymentSettledMeta | null = null;
        const registeredFunding = await appendRegisteredOperationalPayment(tx, {
          ...registeredOperation,
          executionId: execution.id,
          funding: registeredFundingInput,
          ...(bankFeeCents > 0n ? { onSettled: (meta: OperationalPaymentSettledMeta) => { opMeta = meta; } } : {})
        });
        let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
        if (bankFeeCents > 0n && opMeta) {
          if (!this.bankFees) {
            throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
          }
          const settledMeta: OperationalPaymentSettledMeta = opMeta;
          const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
            actorId: actorUserId,
            accountId: settledMeta.accountId,
            expectedRegistrationId: settledMeta.registrationId,
            sourceBusinessType: "operational_payment",
            sourceBusinessId: settledMeta.operationalPaymentId,
            sourceBusinessCodeSnapshot: payment.code,
            bankFeeCents,
            openingTreatment:
              registeredFundingInput.openingTreatment === "included_in_opening"
                ? "included_in_opening"
                : "post_opening_deduct",
            occurredOn: chinaDateOnly(paidAt),
            feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
              input.feeSourceAllocations,
              settledMeta.sourceBatchIdMap
            ),
            preferredSourceBatchIds: settledMeta.allocatedSourceBatchIds.map(
              (sourceBatchId) => settledMeta.sourceBatchIdMap.get(sourceBatchId) ?? sourceBatchId
            ),
            idempotencyKey: `spot-payment-bank-fee:${idempotencyKey}`
          });
          if (feeRecord) {
            attachedBankFee = {
              id: feeRecord.id,
              code: feeRecord.code,
              amountCents: feeRecord.amountCents,
              registrationId: feeRecord.registrationId
            };
          }
        }
        const voidedNow = didVoidRemaining ? new Date() : null;
        const updated =
          await tx.spotProcurementPayment.updateMany({
            where: {
              id: payment.id,
              status: payment.status,
              paidAmountCents: payment.paidAmountCents,
              companyPaymentAmountCents:
                payment.companyPaymentAmountCents,
              canceledCompanyPaymentAmountCents:
                payment.canceledCompanyPaymentAmountCents
            },
            data: {
              paidAmountCents: newPaidAmountCents,
              status: newStatus,
              ...(didVoidRemaining
                ? {
                    canceledAmountCents: nextCanceledAmountCents,
                    canceledCompanyPaymentAmountCents: nextCanceledCompanyPaymentAmountCents,
                    closedShortAt: voidedNow,
                    closedShortByUserId: actorUserId,
                    closedShortReason: voidRemainingReason
                  }
                : {})
            }
          });
        if (updated.count !== 1) {
          throw new ConflictException(
            "付款状态或已付金额已变化，请刷新后重试"
          );
        }
        if (didVoidRemaining) {
          await this.appendVoidRemainingOperatingCorrection(
            tx,
            payment,
            remainingAfterThisCents,
            actorUserId,
            voidRemainingReason,
            voidedNow!
          );
          await finalizeVoidRemainingSideEffects(tx, {
            audit: this.audit,
            actorUserId,
            domainAction: "spot_procurement.payment.remaining_voided",
            businessType: "spot_procurement_payment",
            businessId: payment.id,
            code: payment.code,
            projectId: payment.projectId,
            originalApprovedCents: effectiveCompanyPaymentAmountCents,
            paidCents: newPaidAmountCents,
            voidedRemainingCents: remainingAfterThisCents,
            reason: voidRemainingReason,
            applicantUserId: payment.handlerUserId,
            extraMetadata: {
              triggeredByExecutionId: execution.id,
              mode: "short_close_on_payment"
            }
          });
        }
        if (registeredFundingInput.openingTreatment !== "included_in_opening") {
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: version.projectId,
              sourceType: SPOT_PROCUREMENT_PAYMENT_EXECUTION_SOURCE_TYPE,
              sourceBusinessId: execution.id
            },
            actorUserId
          );
        }

        const paymentAfter = {
          ...payment,
          paidAmountCents: newPaidAmountCents,
          canceledAmountCents: nextCanceledAmountCents,
          canceledCompanyPaymentAmountCents: nextCanceledCompanyPaymentAmountCents,
          status: newStatus
        };
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.execution.record",
          businessType:
            SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            executionId: execution.id,
            paymentId: payment.id,
            projectId: payment.projectId,
            amountCents: amountCents.toString(),
            paidAt: paidAt.toISOString(),
            paymentMethod: input.paymentMethod,
            voucherFileId,
            voucherFileIds,
            paymentChannelId: isRealFormPayment ? approvedChannel!.id : null,
            actorUserId,
            statusBefore: payment.status,
            statusAfter: newStatus,
            paidAmountCents: newPaidAmountCents.toString(),
            remainingCompanyPaymentAmountCents: (
              effectiveCompanyPaymentAmountCents -
              newPaidAmountCents
            ).toString(),
            ...paymentExecutionAuditMetadata(authority),
            registeredFunding,
            ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {})
          }
        });
        // Later actual purchase batches or direct_v2 payments may still be entered for this request.
        if (
          version.requestProtocolVersion !== 2 &&
          payment.draftOrigin !== "direct_v2"
        ) {
          await this.closure.recalculateAndClose(
            tx,
            version.procurementId,
            "payment.execution.record",
            actorUserId
          );
        }
        return this.executionReadModel(
          execution,
          paymentAfter,
          isRealFormPayment ? voucherFileIds : undefined, registeredFunding
        );
      });
      await this.approvalForms.tryRefreshLatestForBusiness(
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        paymentId,
        actorUserId,
        "payment.execution.record"
      );
      await this.archives?.tryCreateVersion(
        paymentId,
        actorUserId,
        "payment.execution.record"
      );
      if (voidRemainingAfterPayment) {
        afterVoidRemainingCommitted();
      }
      return result;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = prismaErrorCode(error);
      if (code === "P2002") {
        if (input.registeredFunding) throw new ConflictException("实付请求可能已受理，请用原凭据查询并重试");
        const concurrentResult =
          await this.resolveConcurrentExecutionResult({
            paymentId,
            actorUserId,
            amountCents,
            paidAt,
            paymentMethod: input.paymentMethod,
            voucherFileIds,
            paymentChannelId,
            idempotencyKey,
            voidRemainingAfterPayment,
            voidRemainingReason
          });
        if (concurrentResult) {
          await this.approvalForms.tryRefreshLatestForBusiness(
            SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
            paymentId,
            actorUserId,
            "payment.execution.record"
          );
          await this.archives?.tryCreateVersion(
            paymentId,
            actorUserId,
            "payment.execution.record"
          );
          return concurrentResult;
        }
        throw new ConflictException(
          "实际付款唯一事实已变化，请刷新后重试"
        );
      }
      if (code === "P2034" || isPostgresSerializationFailure(error)) {
        const concurrentResult =
          await this.resolveConcurrentExecutionResult({
            paymentId,
            actorUserId,
            amountCents,
            paidAt,
            paymentMethod: input.paymentMethod,
            voucherFileIds,
            paymentChannelId,
            idempotencyKey,
            voidRemainingAfterPayment,
            voidRemainingReason
          });
        if (concurrentResult) {
          await this.approvalForms.tryRefreshLatestForBusiness(
            SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
            paymentId,
            actorUserId,
            "payment.execution.record"
          );
          await this.archives?.tryCreateVersion(
            paymentId,
            actorUserId,
            "payment.execution.record"
          );
          return concurrentResult;
        }
        throw new ConflictException(
          "实际付款并发冲突，请刷新后重试"
        );
      }
      if (code === "P2003" || code === "P2025") {
        throw new ConflictException(
          "实际付款关联数据已变化，请刷新后重试"
        );
      }
      throw error;
    }
  }

  createNextDraft(procurementId: string, actorUserId: string) {
    return this.runWrite(() =>
      this.runSerializable(async (tx) => {
        const version = await this.requireLockedCurrentApprovedVersion(
          tx,
          procurementId
        );
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(tx, version.procurementId);
        const { payment, suggestion, amountCents } = await this.createLegacyNextDraft(
          tx,
          version,
          payments,
          actorUserId
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.draft.create",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            settlementAmountCents: amountCents.toString(),
            suggestedBalanceAmountCents:
              suggestion.suggestedBalanceAmountCents
          }
        });
        return this.paymentReadModel(payment, suggestion);
      })
    );
  }

  /**
   * 零星材料采购审批通过后直接发起付款（无需先建实际采购批次）。
   * 允许原采购发起人、物资部主管与同项目其他物资员发起一笔或多笔付款审批。
   */
  createDirectPayment(
    procurementId: string,
    actorUserId: string,
    input: CreateDirectSpotPaymentDto
  ) {
    return this.runWrite(async () => {
      const created = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedCurrentApprovedVersion(
          tx,
          procurementId
        );
        this.pilot.assertEnabled(version.projectId);
        const procurement = await tx.spotProcurement.findUnique({
          where: { id: version.procurementId },
          select: { id: true, projectId: true, applicantUserId: true, handlerUserId: true, status: true, code: true }
        });
        if (!procurement || procurement.status !== "approved_in_progress") {
          throw new ConflictException("只有审批通过并办理中的零星材料采购可以发起付款");
        }
        if ((input.paymentType as string) !== "company_direct") {
          throw new BadRequestException("零采直接付款仅支持直接付款给商家；经办人垫付或使用备用金请走员工垫付报销");
        }
        await this.requireActiveUser(tx, actorUserId, "付款发起人不存在或已停用");
        const roles = await this.loadActorRoleKeys(tx, actorUserId, version.projectId);
        const canInitiate =
          actorUserId === procurement.applicantUserId ||
          actorUserId === procurement.handlerUserId ||
          actorUserId === version.handlerUserId ||
          roles.includes("material_director") ||
          roles.includes("material_staff");
        if (!canInitiate) {
          throw new ForbiddenException("只有采购发起人、物资部主管或本项目物资员可以发起零星材料付款");
        }
        const requestedAmountCents = parsePositiveExecutionAmount(input.requestedAmountCents);
        const merchantName = requiredText(input.merchantName, "请填写实际商家名称");
        const actor = await tx.user.findUnique({
          where: { id: actorUserId },
          select: { id: true, name: true, isActive: true }
        });
        if (!actor?.isActive) throw new ConflictException("当前经办人不存在或已停用");
        const payeeName = requiredText(input.payeeName, "请填写收款对象");
        const merchantPayeeMismatchNote =
          merchantName === payeeName
            ? null
            : requiredText(
                input.merchantPayeeMismatchNote,
                "实际商家与收款对象不一致时必须填写说明"
              );
        if (
          !input.paymentMethods?.length ||
          new Set(input.paymentMethods).size !== input.paymentMethods.length
        ) {
          throw new BadRequestException("拟付款方式至少选择一种且不能重复");
        }
        if (input.channels.filter((channel) => channel.isPrimary).length !== 1) {
          throw new BadRequestException("必须且只能选择一个主收款渠道");
        }
        const channels = input.channels.map((channel) => this.normalizeRealFormChannel(channel));
        const primary = channels.find((channel) => channel.isPrimary);
        if (!primary || !input.paymentMethods.includes(primary.channelType)) {
          throw new BadRequestException("主收款渠道必须属于已选择的拟付款方式");
        }
        const attachments = await this.validateRealFormAttachments(
          tx,
          input.attachments ?? [],
          actorUserId
        );
        const actualLines = normalizeDirectActualLines(input.actualLines);
        const payerKind: "company" | "public_cash" | "pending" =
          input.payerAccountKind ?? "pending";
        let payerCompany: { id: string; name: string; unifiedSocialCreditCode: string | null } | null = null;
        if (payerKind === "company") {
          const companyId = requiredText(input.payerCompanyEntityId, "请选择付款主体公司");
          payerCompany = await tx.companyEntity.findFirst({
            where: { id: companyId, isActive: true },
            select: { id: true, name: true, unifiedSocialCreditCode: true }
          });
          if (!payerCompany) {
            throw new BadRequestException("所选付款主体公司不存在或已停用");
          }
        }
        const payerCompanyNameSnapshot =
          payerKind === "public_cash"
            ? "公共现金"
            : payerKind === "pending"
              ? "待付款时确定"
              : payerCompany!.name;
        const payments = await this.lockProcurementPayments(tx, version.procurementId);
        const submitNow = Boolean(input.submitImmediately);
        const clientRequestKey = optionalText(input.clientRequestKey);
        const requestFingerprint = clientRequestKey
          ? createHash("sha256")
              .update(
                JSON.stringify({
                  actorUserId,
                  procurementId: version.procurementId,
                  requestedAmountCents: requestedAmountCents.toString(),
                  paymentType: input.paymentType,
                  merchantName,
                  payeeName,
                  merchantPayeeMismatchNote,
                  payerKind,
                  payerCompanyEntityId: payerCompany?.id ?? null,
                  paymentNote: optionalText(input.paymentNote),
                  paymentMethods: input.paymentMethods,
                  channels,
                  actualLines,
                  attachments,
                  submitImmediately: submitNow
                })
              )
              .digest("hex")
          : null;
        if (clientRequestKey && typeof tx.auditLog?.findFirst === "function") {
          const priorAudit = await tx.auditLog.findFirst({
            where: {
              action: {
                in: [
                  "spot_procurement.payment.approval.submit",
                  "spot_procurement.payment.direct_create"
                ]
              },
              businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
              metadata: { path: ["clientRequestKey"], equals: clientRequestKey }
            },
            orderBy: { createdAt: "desc" },
            select: { businessId: true, actorUserId: true, metadata: true }
          });
          if (priorAudit) {
            const meta =
              priorAudit.metadata &&
              typeof priorAudit.metadata === "object" &&
              !Array.isArray(priorAudit.metadata)
                ? (priorAudit.metadata as Record<string, unknown>)
                : {};
            if (
              priorAudit.actorUserId !== actorUserId ||
              meta.procurementId !== version.procurementId ||
              meta.requestFingerprint !== requestFingerprint
            ) {
              throw new ConflictException({
                code: "SPOT_PAYMENT_IDEMPOTENCY_CONFLICT",
                message: "重复提交的付款请求内容不一致，请刷新后核对"
              });
            }
            const existingPayment = payments.find((row) => row.id === priorAudit.businessId);
            if (!existingPayment) {
              throw new ConflictException({
                code: "SPOT_PAYMENT_DRAFT_ALREADY_DELETED",
                message: "该付款草稿已删除，请刷新页面后重新发起"
              });
            }
            return {
              payment: this.paymentReadModel(existingPayment),
              submitted: false
            };
          }
        }
        if (!input.confirmDuplicateSubmit) {
          const duplicateActive = payments.find(
            (row) =>
              ACTIVE_CAPACITY_STATUSES.has(row.status) &&
              (row.invalidatedAt ?? null) === null &&
              ((row.approvalAmountCents > 0n
                ? row.approvalAmountCents
                : row.settlementAmountCents) === requestedAmountCents)
          );
          if (duplicateActive) {
            throw new ConflictException({
              code: "SPOT_PAYMENT_DUPLICATE_CONFIRM_REQUIRED",
              message: `该采购单已存在相同金额（¥${formatMoneyCentsAsYuan(requestedAmountCents)}）的有效付款申请（${duplicateActive.code}），如确需再次发起同额付款请二次确认`,
              existingPaymentId: duplicateActive.id,
              existingPaymentCode: duplicateActive.code
            });
          }
        }
        const code = await this.nextPaymentCode(tx, version, payments);
        const now = new Date();
        const approvalNodes = batchPaymentApprovalNodes();
        if (submitNow) {
          await assertProjectApprovalNodesConfigured(tx, version.projectId, approvalNodes, actorUserId);
        }
        const payment = await tx.spotProcurementPayment.create({
          data: {
            projectId: version.projectId,
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            actualPurchaseBatchId: null,
            code,
            status: submitNow ? "approval_pending" : "draft",
            settlementAmountCents: requestedAmountCents,
            supplierBalanceAmountCents: 0n,
            companyPaymentAmountCents: requestedAmountCents,
            paidAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n,
            canceledAmountCents: 0n,
            canceledCompanyPaymentAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            paymentPath: "supplier_direct",
            paymentMethod: primary.channelType,
            paymentType: input.paymentType,
            merchantNameSnapshot: merchantName,
            merchantPayeeMismatchNote,
            payeePartyId: null,
            payeeUserId: null,
            payeeNameSnapshot: payeeName,
            payeeAccountNameSnapshot: primary.accountName,
            payeeBankNameSnapshot: primary.bankName,
            payeeBankAccountSnapshot: primary.accountNumber,
            payerAccountKind: payerKind,
            payerCompanyEntityId: payerCompany?.id ?? null,
            payerCompanyNameSnapshot,
            payerUnifiedSocialCreditCodeSnapshot: payerCompany?.unifiedSocialCreditCode ?? null,
            approvalAmountCents: requestedAmountCents,
            handlerUserId: actorUserId,
            createdByUserId: actorUserId,
            draftOrigin: "direct_v2",
            actualLines: actualLines as Prisma.InputJsonValue,
            paymentNote: optionalText(input.paymentNote),
            ...(submitNow
              ? {
                  submittedAt: now,
                  submittedVersionNo: version.versionNo,
                  factsFrozenAt: now
                }
              : {})
          }
        });
        const createdChannels = await Promise.all(
          channels.map((channel, index) =>
            tx.spotProcurementPaymentChannel.create({
              data: {
                paymentId: payment.id,
                sortOrder: index + 1,
                channelType: channel.channelType,
                accountNameSnapshot: channel.accountName,
                accountNumberSnapshot: channel.accountNumber,
                bankNameSnapshot: channel.bankName,
                channelNote: channel.note,
                isPrimary: channel.isPrimary
              }
            })
          )
        );
        await tx.spotProcurementPaymentMethodOption.createMany({
          data: input.paymentMethods.map((paymentMethod, index) => ({
            paymentId: payment.id,
            paymentMethod,
            sortOrder: index + 1
          }))
        });
        if (attachments.length) {
          await tx.spotProcurementPaymentAttachment.createMany({
            data: attachments.map((attachment) => ({
              paymentId: payment.id,
              fileId: attachment.fileId,
              category: attachment.category,
              uploadedByUserId: actorUserId
            }))
          });
        }
        const primaryRow = createdChannels.find((channel) => channel.isPrimary);
        await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: { primaryPaymentChannelId: primaryRow?.id ?? null }
        });
        let approvalInstanceId: string | undefined;
        if (submitNow) {
          const approval = await tx.approvalInstance.create({
            data: {
              flowType: "spot_procurement.payment.approve",
              businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
              businessId: payment.id,
              status: "approval_pending",
              currentNodeIndex: 0,
              frozenNodes: approvalNodes as unknown as Prisma.InputJsonValue,
              applicantUserId: actorUserId
            }
          });
          approvalInstanceId = approval.id;
        }
        await this.audit.record(tx, {
          actorUserId,
          action: submitNow
            ? "spot_procurement.payment.approval.submit"
            : "spot_procurement.payment.direct_create",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            code,
            draftOrigin: "direct_v2",
            paymentType: input.paymentType,
            merchantName,
            payeeName,
            payerAccountKind: payerKind,
            payerCompanyEntityId: payerCompany?.id ?? null,
            approvalAmountCents: requestedAmountCents.toString(),
            lineCount: actualLines.length,
            attachmentCount: attachments.length,
            ...(clientRequestKey ? { clientRequestKey, requestFingerprint } : {}),
            ...(approvalInstanceId ? { approvalInstanceId } : {})
          }
        });
        return {
          payment: this.paymentReadModel(payment),
          submitted: submitNow
        };
      });
      if (created.submitted) {
        await this.approvalForms.tryRefreshLatestForBusiness(
          SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          created.payment.id,
          actorUserId,
          "approval.submit"
        );
      }
      return created.payment;
    });
  }

  recreateDraft(procurementId: string, actorUserId: string) {
    return this.runWrite(() =>
      this.runSerializable(async (tx) => {
        const version = await this.requireLockedCurrentApprovedVersion(tx, procurementId);
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(tx, version.procurementId);
        await this.requireHandler(tx, version, actorUserId);
        if (payments.some((payment) => payment.status === "draft" || ACTIVE_CAPACITY_STATUSES.has(payment.status))) {
          throw new ConflictException("当前采购已存在活动付款草稿或申请");
        }
        const source = payments
          .filter((payment) => payment.procurementVersionId === version.id && payment.status === "invalidated")
          .sort(
            (left, right) => {
              const timeDifference =
                (right.invalidatedAt?.getTime() ?? 0) -
                (left.invalidatedAt?.getTime() ?? 0);
              return timeDifference || right.id.localeCompare(left.id);
            }
          )[0];
        if (!source) {
          throw new ConflictException("当前采购没有可重新创建的已放弃付款草稿");
        }
        const facts = await this.lockPaymentTerminationFacts(
          tx,
          payments.map((payment) => payment.id)
        );
        const sourceReservation = facts.reservations.find(
          (reservation) => reservation.paymentId === source.id
        );
        if (
          facts.approvalBusinessIds.has(source.id) ||
          facts.executionPaymentIds.has(source.id) ||
          facts.invoicePaymentIds.has(source.id) ||
          facts.archivePaymentIds.has(source.id) ||
          facts.refundPaymentIds.has(source.id) ||
          (sourceReservation !== undefined &&
            (sourceReservation.status === "executed" ||
              sourceReservation.amountCents > sourceReservation.releasedAmountCents))
        ) {
          throw new ConflictException("已放弃付款草稿存在正式事实或残余额度占用，不能重新创建");
        }

        if (version.totalAmountCents !== null) {
          const { payment, suggestion } = await this.createLegacyNextDraft(
            tx,
            version,
            payments,
            actorUserId,
            { draftOrigin: "manual_recreate", sourcePaymentId: source.id }
          );
          await this.recordDraftRecreationAudit(tx, actorUserId, version, source.id, payment.id);
          return this.paymentReadModel(payment, suggestion, {
            sourcePaymentId: source.id,
            draftOrigin: "manual_recreate"
          });
        }

        const payment = await this.createDraftFromFacts(
          tx,
          version,
          payments,
          {
            settlementAmountCents: 0n,
            supplierBalanceAmountCents: 0n,
            companyPaymentAmountCents: 0n,
            paymentPath: null,
            paymentMethod: null,
            payeePartyId: null,
            payeeUserId: null,
            payeeNameSnapshot: null,
            payeeAccountNameSnapshot: null,
            payeeBankNameSnapshot: null,
            payeeBankAccountSnapshot: null,
            expectedPaymentAt: null,
            paymentNote: null,
            supportingAttachmentFileId: null,
            merchantPaymentProofFileId: null,
            balanceOverrideReason: null,
            handlerUserId: version.handlerUserId
          },
          actorUserId,
          { draftOrigin: "manual_recreate", sourcePaymentId: source.id }
        );
        await this.recordDraftRecreationAudit(tx, actorUserId, version, source.id, payment.id);
        return this.paymentReadModel(payment, undefined, {
          sourcePaymentId: source.id,
          draftOrigin: "manual_recreate"
        });
      })
    );
  }

  abandonDraft(
    paymentId: string,
    actorUserId: string,
    input: AbandonSpotProcurementPaymentDraftDto
  ) {
    return this.runWrite(() =>
      this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(tx, paymentId);
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(tx, version.procurementId);
        const payment = this.requirePayment(payments, paymentId);
        if (payment.draftOrigin === "direct_v2") {
          await this.requireActiveUser(tx, actorUserId, "付款经办人不存在或已停用");
          if (payment.handlerUserId !== actorUserId) {
            throw new ForbiddenException("只有当前付款草稿经办人可以放弃付款草稿");
          }
        } else {
          await this.requireHandler(tx, version, actorUserId, payment);
          if (payment.handlerUserId !== actorUserId) {
            throw new ForbiddenException("只有当前采购经办人可以放弃付款草稿");
          }
        }
        if (payment.status === "invalidated" && payment.invalidatedAt) {
          return this.paymentReadModel(payment);
        }
        const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
        if (payment.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("付款草稿已被更新，请刷新后重试");
        }
        const reason = requiredText(input.reason, "请填写放弃付款草稿原因");
        if (payment.status !== "draft" || payment.submittedAt !== null) {
          throw new ConflictException("只能放弃尚未提交的付款草稿");
        }

        const facts = await this.lockPaymentTerminationFacts(tx, payments.map((row) => row.id));
        if (facts.approvalBusinessIds.has(payment.id)) {
          throw new ConflictException("付款草稿已形成审批历史，不能放弃");
        }
        if (facts.executionPaymentIds.has(payment.id)) {
          throw new ConflictException("付款草稿已形成实际付款历史，不能放弃");
        }
        const reservation = facts.reservations.find((row) => row.paymentId === payment.id);
        if (reservation?.status === "executed") {
          throw new ConflictException("付款草稿已执行供应商余额抵扣，不能放弃");
        }
        if (facts.invoicePaymentIds.has(payment.id) || facts.archivePaymentIds.has(payment.id) || facts.refundPaymentIds.has(payment.id)) {
          throw new ConflictException("付款草稿已形成发票、归档或退款事实，不能放弃");
        }
        if (reservation?.status === "reserved") {
          const remaining = reservation.amountCents - reservation.releasedAmountCents;
          if (remaining > 0n) {
            throw new ConflictException("供应商余额预留状态异常，请联系财务处理");
          }
        }
        const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
          SELECT public.jg_delete_unsubmitted_spot_payment(${payment.id}, ${actorUserId}, (${expectedUpdatedAt}::timestamptz AT TIME ZONE 'UTC'), ${reason}) AS deleted
        `);
        if (!result?.deleted) throw new ConflictException("付款草稿已有审批或正式资金事实，不能删除，请刷新后核对");
        return { id: payment.id, procurementId: version.procurementId, status: "deleted", deleted: true };

      })
    );
  }

  updateDraft(
    paymentId: string,
    actorUserId: string,
    input: UpdateSpotProcurementPaymentDraftDto
  ) {
    if (hasRealFormPaymentFacts(input)) {
      return this.updateRealFormDraft(paymentId, actorUserId, input);
    }
    return this.runWrite(() =>
      this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(
          tx,
          paymentId
        );
        this.pilot.assertEnabled(version.projectId);
        if (version.rootStatus !== "approved_in_progress") {
          throw new ConflictException("付款申请关联的采购单已完成，不能再编辑付款草稿");
        }
        const payments = await this.lockProcurementPayments(
          tx,
          version.procurementId
        );
        const payment = this.requirePayment(payments, paymentId);
        this.assertDraft(payment);
        await this.requireHandler(tx, version, actorUserId, payment);
        const paymentFacts = await this.preparePayment(
          tx,
          version,
          payment,
          input,
          actorUserId
        );
        if (paymentFacts.supplierBalanceAmountCents > 0n) {
          throw new BadRequestException(
            "零星材料付款已停用供应商余额抵扣，请直接按公司应付金额填报"
          );
        }
        const suggestion = {
          availableBalanceAmountCents: "0",
          suggestedBalanceAmountCents: "0"
        };
        const prepared = {
          ...paymentFacts,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: paymentFacts.settlementAmountCents,
          balanceOverrideReason: null
        };
        const capacityLimit =
          await this.paymentCapacityLimit(tx, version);
        if (
          prepared.settlementAmountCents >
          capacityLimit
        ) {
          throw new ConflictException(
            "收货差异确认后付款申请金额不能超过本次采购实际成本"
          );
        }
        const updated = await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: prepared
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.draft.update",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            settlementAmountCents:
              prepared.settlementAmountCents.toString(),
            supplierBalanceAmountCents:
              prepared.supplierBalanceAmountCents.toString(),
            companyPaymentAmountCents:
              prepared.companyPaymentAmountCents.toString(),
            paymentPath: prepared.paymentPath,
            suggestedBalanceAmountCents:
              suggestion.suggestedBalanceAmountCents,
            balanceOverrideReason:
              prepared.balanceOverrideReason
          }
        });
        return this.paymentReadModel(updated, suggestion);
      })
    );
  }

  updatePayer(
    paymentId: string,
    actorUserId: string,
    input: UpdateSpotPaymentPayerDto
  ) {
    return this.runPayerWriteWithRetry(() => this.runSerializable(async (tx) => {
      const payment = await this.lockPaymentForPayerUpdate(tx, paymentId);
      if (!payment) throw new NotFoundException("零星材料付款申请不存在");
      this.pilot.assertEnabled(payment.projectId);
      if (!["draft", "approval_pending", "approved_pending_payment"].includes(payment.status)) {
        throw new ConflictException("当前付款申请已锁定付款主体");
      }
      const existingExecution =
        await tx.spotProcurementPaymentExecution.findFirst({
          where: { paymentId: payment.id, voidedAt: null },
          select: { id: true }
        });
      if (existingExecution) {
        throw new ConflictException("已发生实际付款，不能再调整付款主体或拟付款方式");
      }
      const roles = await this.loadActorRoleKeys(tx, actorUserId, payment.projectId);
      this.requireAnyRole(
        roles,
        new Set(["finance_staff", "finance_accountant", "comprehensive_director", "finance_director"]),
        "只有财务人员、综合部主管或财务主管可以维护付款主体"
      );
      const approval = payment.status === "approval_pending"
        ? await this.requireLockedApproval(tx, payment.id)
        : null;
      if (hasInvalidLegacySerialCutoverMarker(approval?.frozenNodes)) {
        throw new ConflictException("历史付款审批迁移标记不一致，请核对原审批轮次");
      }
      const pendingRoles = approval
        ? pendingSpotPaymentPayerApprovalRoles(
            approval.frozenNodes,
            approval.currentNodeIndex
          )
        : [];
      const isParallelModernRound = Boolean(
        approval &&
          (isParallelApprovalRound(approval.frozenNodes) || isSerialApprovalRound(approval.frozenNodes)) &&
          !isLegacySerialCutoverRound(approval.frozenNodes)
      );
      const isPostApprovalPendingPayer = payment.status === "approved_pending_payment";
      const isFinanceDirectorReapproval =
        !isParallelModernRound &&
        !isPostApprovalPendingPayer &&
        pendingRoles.includes("finance_director") &&
        roles.includes("finance_director");
      if (
        !input.paymentMethods?.length ||
        new Set(input.paymentMethods).size !== input.paymentMethods.length
      ) {
        throw new BadRequestException("拟付款方式至少保留一种且不能重复");
      }
      const existingMethodCount =
        await tx.spotProcurementPaymentMethodOption.count({
          where: { paymentId: payment.id }
        });
      const payerTaskComplete = isSpotPaymentPayerTaskComplete(
        payment,
        existingMethodCount
      );
      const canAdjustModernPayer =
        (isParallelModernRound || isPostApprovalPendingPayer) &&
        roles.some((role) =>
          ["finance_director", "finance_accountant", "finance_staff", "comprehensive_director"].includes(role)
        );
      if (payerTaskComplete && !isFinanceDirectorReapproval && !canAdjustModernPayer) {
        throw new ConflictException(PAYER_TASK_COMPLETED_ERROR);
      }
      if (
        approval &&
        !isFinanceDirectorReapproval &&
        !isParallelModernRound &&
        approval.currentNodeIndex !== 0
      ) {
        throw new ConflictException("首个审批节点完成后，只有财务主管可在财务审批节点调整付款主体");
      }
      if (isFinanceDirectorReapproval && !optionalText(input.changeReason)) {
        throw new BadRequestException("财务主管调整付款主体时必须填写变更原因");
      }
      const requestedPayerKind: "company" | "public_cash" | "pending" =
        input.payerAccountKind ?? "company";
      const requestedCompanyEntityId =
        requestedPayerKind === "company"
          ? requiredText(input.companyEntityId, "请选择付款主体")
          : null;
      const existingPayerKind =
        payment.payerAccountKind ?? (payment.payerCompanyEntityId ? "company" : null);
      const preservesExistingPayer = Boolean(
        (existingPayerKind === "public_cash" ||
          existingPayerKind === "pending" ||
          payment.payerCompanyEntityId) &&
          !isFinanceDirectorReapproval &&
          !canAdjustModernPayer
      );
      if (
        preservesExistingPayer &&
        (requestedPayerKind !== existingPayerKind ||
          (requestedPayerKind === "company" &&
            requestedCompanyEntityId !== payment.payerCompanyEntityId))
      ) {
        throw new ConflictException(EXISTING_PAYER_IMMUTABLE_ERROR);
      }
      const completesLegacyMethods = Boolean(
        preservesExistingPayer &&
          (existingPayerKind === "public_cash" ||
            existingPayerKind === "pending" ||
            payment.payerCompanyNameSnapshot?.trim())
      ) &&
        existingMethodCount === 0 &&
        !isFinanceDirectorReapproval;
      const repairsExistingPayerSnapshot =
        preservesExistingPayer &&
        existingPayerKind === "company" &&
        !payment.payerCompanyNameSnapshot?.trim();
      if (
        requestedPayerKind === "company" &&
        requestedCompanyEntityId &&
        !completesLegacyMethods &&
        !repairsExistingPayerSnapshot
      ) {
        await lockMasterDataRow(tx, "CompanyEntity", requestedCompanyEntityId);
      }
      const company =
        requestedPayerKind !== "company"
          ? null
          : completesLegacyMethods
            ? {
                id: payment.payerCompanyEntityId as string,
                name: payment.payerCompanyNameSnapshot,
                unifiedSocialCreditCode:
                  payment.payerUnifiedSocialCreditCodeSnapshot
              }
            : repairsExistingPayerSnapshot
              ? await tx.companyEntity.findFirst({
                  where: { id: payment.payerCompanyEntityId as string },
                  select: { id: true, name: true, unifiedSocialCreditCode: true }
                })
            : await tx.companyEntity.findFirst({
                where: { id: requestedCompanyEntityId!, isActive: true },
                select: { id: true, name: true, unifiedSocialCreditCode: true }
              });
      if (requestedPayerKind === "company" && !company) {
        if (repairsExistingPayerSnapshot) {
          throw new ConflictException("原付款主体档案不存在，无法补齐冻结名称");
        }
        throw new BadRequestException("付款主体不存在或已停用");
      }
      const resolvedPayerName =
        requestedPayerKind === "public_cash"
          ? "公共现金"
          : requestedPayerKind === "pending"
            ? "待付款时确定"
            : company!.name;
      if (
        payment.paymentMethod &&
        !input.paymentMethods.includes(
          payment.paymentMethod as SpotProcurementPaymentMethod
        )
      ) {
        throw new BadRequestException("拟付款方式必须包含当前主收款渠道");
      }
      await tx.spotProcurementPaymentMethodOption.deleteMany({
        where: { paymentId: payment.id }
      });
      await tx.spotProcurementPaymentMethodOption.createMany({
        data: input.paymentMethods.map((paymentMethod, index) => ({
          paymentId: payment.id,
          paymentMethod,
          sortOrder: index + 1
        }))
      });
      const frozenNodes = isFinanceDirectorReapproval && approval
        ? resetPaymentApprovalToComprehensive(approval.frozenNodes)
        : undefined;
      if (isFinanceDirectorReapproval && approval) {
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: approval.id,
            action: "payer_changed_reapproval",
            actorUserId,
            comment: optionalText(input.changeReason),
            metadata: {
              previousPayerAccountKind: existingPayerKind,
              previousPayerCompanyEntityId: payment.payerCompanyEntityId,
              nextPayerAccountKind: requestedPayerKind,
              nextPayerCompanyEntityId: company?.id ?? null,
              reason: optionalText(input.changeReason)
            }
          }
        });
        await tx.approvalInstance.update({
          where: { id: approval.id },
          data: {
            currentNodeIndex: 0,
            status: "approval_pending",
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
          }
        });
      }
      const updated = completesLegacyMethods
        ? payment
        : await tx.spotProcurementPayment.update({
            where: { id: payment.id },
            data: {
              payerAccountKind: requestedPayerKind,
              payerCompanyEntityId: company?.id ?? null,
              payerCompanyNameSnapshot: resolvedPayerName,
              payerUnifiedSocialCreditCodeSnapshot: company?.unifiedSocialCreditCode ?? null,
              factsFrozenAt: isFinanceDirectorReapproval
                ? new Date()
                : payment.factsFrozenAt
            }
          });
      await this.audit.record(tx, {
        actorUserId,
        action: "spot_procurement.payment.payer.update",
        businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        businessId: payment.id,
        metadata: {
          payerAccountKind: requestedPayerKind,
          companyEntityId: company?.id ?? null,
          companyName: resolvedPayerName,
          changeReason: optionalText(input.changeReason),
          reapprovalFromComprehensive: isFinanceDirectorReapproval,
          completedLegacyPaymentMethods: completesLegacyMethods
        }
      });
      return this.paymentReadModel(updated);
    }));
  }

  private async lockPaymentForPayerUpdate(
    tx: Prisma.TransactionClient,
    paymentId: string
  ) {
    const rows = await tx.$queryRaw<Array<PaymentLockRow>>(Prisma.sql`
      SELECT
        "id",
        "projectId",
        "procurementId",
        "procurementVersionId",
        "code",
        "status",
        "settlementAmountCents",
        "supplierBalanceAmountCents",
        "companyPaymentAmountCents",
        "paidAmountCents",
        "executedSupplierBalanceAmountCents",
        "canceledAmountCents",
        "canceledCompanyPaymentAmountCents",
        "canceledSupplierBalanceAmountCents",
        "paymentPath",
        "paymentMethod",
        "payeePartyId",
        "payeeUserId",
        "payeeNameSnapshot",
        "payeeAccountNameSnapshot",
        "payeeBankNameSnapshot",
        "payeeBankAccountSnapshot",
        "expectedPaymentAt",
        "paymentNote",
        "supportingAttachmentFileId",
        "merchantPaymentProofFileId",
        "balanceOverrideReason",
        "handlerUserId",
        "createdByUserId",
        "submittedAt",
        "approvedAt",
        "invalidatedAt",
        "invalidatedByUserId",
        "invalidatedReason",
        "paymentType",
        "merchantNameSnapshot",
        "merchantPayeeMismatchNote",
        "originalDebtorCompanyId",
        "payerAccountKind",
        "payerCompanyEntityId",
        "payerCompanyNameSnapshot",
        "payerUnifiedSocialCreditCodeSnapshot",
        "approvalAmountCents",
        "primaryPaymentChannelId",
        "factsFrozenAt"
      FROM "SpotProcurementPayment"
      WHERE "id" = ${paymentId}
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  submit(paymentId: string, actorUserId: string) {
    return this.runWrite(async () => {
      const payment = await this.prisma.spotProcurementPayment.findUnique({
        where: { id: paymentId },
        select: { paymentType: true, merchantNameSnapshot: true }
      });
      if (payment?.paymentType || payment?.merchantNameSnapshot) {
        return this.submitRealForm(paymentId, actorUserId);
      }
      return this.submitLegacyPayment(paymentId, actorUserId);
    });
  }

  private submitLegacyPayment(paymentId: string, actorUserId: string) {
    return this.runWrite(async () => {
      const result = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(
          tx,
          paymentId
        );
        this.pilot.assertEnabled(version.projectId);
        if (version.rootStatus !== "approved_in_progress") {
          throw new ConflictException("付款申请关联的采购单已完成，不能再提交付款审批");
        }
        const payments = await this.lockProcurementPayments(
          tx,
          version.procurementId
        );
        const payment = this.requirePayment(payments, paymentId);
        this.assertDraft(payment);
        await this.requireHandler(tx, version, actorUserId, payment);
        const paymentFacts = await this.preparePayment(
          tx,
          version,
          payment,
          {},
          actorUserId,
          true
        );
        if (paymentFacts.supplierBalanceAmountCents > 0n) {
          throw new BadRequestException(
            "零星材料付款已停用供应商余额抵扣，请直接按公司应付金额填报"
          );
        }
        const suggestion = {
          availableBalanceAmountCents: "0",
          suggestedBalanceAmountCents: "0"
        };
        const prepared = {
          ...paymentFacts,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: paymentFacts.settlementAmountCents,
          balanceOverrideReason: null
        };
        const occupied = this.activeSettlementTotal(
          payments.filter((row) => row.id !== payment.id),
          version.id
        );
        const capacityLimit =
          await this.paymentCapacityLimit(tx, version);
        if (
          occupied + prepared.settlementAmountCents >
          capacityLimit
        ) {
          throw new ConflictException(
            capacityLimit === version.totalAmountCents
              ? "有效付款申请累计结算金额不能超过当前采购批准金额"
              : "收货差异确认后有效付款申请累计不能超过本次采购实际成本"
          );
        }
        const reservation = { reserved: false, reservationId: null as string | null };
        await assertProjectApprovalNodesConfigured(tx, payment.projectId, paymentApprovalNodes(), payment.handlerUserId);
        const now = new Date();
        const approval = await tx.approvalInstance.create({
          data: {
            flowType: "spot_procurement.payment.approve",
            businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
            businessId: payment.id,
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes:
              paymentApprovalNodes() as unknown as Prisma.InputJsonValue,
            applicantUserId: payment.handlerUserId
          }
        });
        const updated = await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: {
            ...prepared,
            status: "approval_pending",
            submittedAt: now
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.approval.submit",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            approvalInstanceId: approval.id,
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            reservationId: reservation.reservationId,
            availableBalanceAmountCents:
              suggestion.availableBalanceAmountCents,
            suggestedBalanceAmountCents:
              suggestion.suggestedBalanceAmountCents,
            ...this.paymentSnapshot(prepared)
          }
        });
        return this.paymentReadModel(updated);
      });
      await this.approvalForms.tryRefreshLatestForBusiness(
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        paymentId,
        actorUserId,
        "approval.submit"
      );
      return result;
    });
  }

  review(
    paymentId: string,
    actorUserId: string,
    input: ReviewSpotProcurementPaymentDto
  ) {
    return this.runWrite(async () => {
      const result = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(
          tx,
          paymentId
        );
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(
          tx,
          version.procurementId
        );
        const payment = this.requirePayment(payments, paymentId);
        const realPaymentForm = isRealPaymentForm(payment, version);
        if (
          realPaymentForm &&
          input.decision === "reject"
        ) {
          throw new BadRequestException(
            "项目零星付款只允许通过或退回申请人修改"
          );
        }
        if (input.adjustedSupplierBalanceAmountCents !== undefined) {
          throw new BadRequestException(
            "项目零星付款不支持调整供应商余额抵扣金额"
          );
        }
        if (payment.status !== "approval_pending") {
          throw new ConflictException("当前付款申请不在审批中");
        }
        const approval = await this.requireLockedApproval(tx, payment.id);
        await this.requireActiveUser(
          tx,
          actorUserId,
          "付款审批人不存在或已停用"
        );
        const actorRoles = await this.loadActorRoleKeys(
          tx,
          actorUserId,
          version.projectId
        );
        const frozenNodes = approval.frozenNodes;
        if (hasInvalidLegacySerialCutoverMarker(frozenNodes)) {
          throw new ConflictException("历史付款审批迁移标记不一致，请核对原审批轮次");
        }
        const legacyParallelRound = isLegacySerialCutoverRound(frozenNodes);
        const isReturnToPrevious =
          input.decision === "return_to_previous" || input.decision === "reject_previous";
        if (isParallelApprovalRound(frozenNodes) && !legacyParallelRound) {
          if (isReturnToPrevious) {
            throw new BadRequestException("并联审批只能退回原申请人修改");
          }
          return this.reviewBatchParallelPayment(
            tx,
            version,
            payments,
            payment,
            approval,
            actorUserId,
            actorRoles,
            input
          );
        }
        if (legacyParallelRound && isReturnToPrevious) {
          throw new BadRequestException("并联审批只能退回原申请人修改");
        }
        const nodeIndexes = legacyParallelRound
          ? activeApprovalNodeIndexes(approval.frozenNodes, approval.currentNodeIndex)
          : [approval.currentNodeIndex];
        if (input.expectedNodeIndex !== undefined) {
          if (
            !Number.isInteger(input.expectedNodeIndex) ||
            input.expectedNodeIndex < 0 ||
            !nodeIndexes.includes(input.expectedNodeIndex)
          ) {
            throw new ConflictException("该审批职责已处理或坐标已变化，请刷新页面后重试");
          }
        }
        const candidateNodeIndexes =
          input.expectedNodeIndex !== undefined ? [input.expectedNodeIndex] : nodeIndexes;
        const reviewNodeIndex = candidateNodeIndexes.find((index) =>
          pendingRoleKeysForFrozenApprovalNode(approval.frozenNodes, index)
            .some((roleKey) => actorRoles.includes(roleKey))
        );
        const approvedRoleKey = reviewNodeIndex === undefined
          ? undefined
          : pendingRoleKeysForFrozenApprovalNode(approval.frozenNodes, reviewNodeIndex)
            .find((roleKey) => actorRoles.includes(roleKey));
        if (reviewNodeIndex === undefined || !approvedRoleKey) {
          throw new ForbiddenException("当前用户不是本付款审批节点处理人");
        }
        const selfReview = await confirmApprovalSelfReview({
          applicantUserId: approval.applicantUserId,
          actorUserId,
          actorRoleKeys: actorRoles,
          approvedRoleKey,
          selfReviewReason: input.selfReviewReason,
          confirmationPassword: input.confirmationPassword,
          confirmPassword: (password) =>
            this.auth.confirmPassword(actorUserId, password)
        });
        const selfReviewMetadata = selfReview.metadata;
        const comment = realPaymentForm
          ? input.decision === "approve"
            ? optionalText(input.comment) ?? "同意"
            : requiredText(
                input.comment,
                "退回付款申请时必须填写原因"
              )
          : optionalText(input.comment);
        if (input.decision !== "approve" && !comment) {
          throw new BadRequestException(
            "驳回或退回付款申请时必须填写审批意见"
          );
        }
        if (
          !isSerialApprovalRound(frozenNodes) &&
          ["material_director", "comprehensive_director"].includes(approvedRoleKey) &&
          input.decision === "approve"
        ) {
          const [realPayment, methodCount] = await Promise.all([
            tx.spotProcurementPayment.findUnique({
              where: { id: payment.id },
              select: {
                paymentType: true,
                payerAccountKind: true,
                payerCompanyEntityId: true,
                payerCompanyNameSnapshot: true
              }
            }),
            tx.spotProcurementPaymentMethodOption.count({
              where: { paymentId: payment.id }
            })
          ]);
          if (
            realPayment?.paymentType &&
            !isSpotPaymentPayerTaskComplete(realPayment, methodCount)
          ) {
            throw new BadRequestException(
              "首个审批节点通过前必须确定付款主体和至少一种拟付款方式"
            );
          }
        }
        const nextNodes =
          input.decision === "approve"
            ? this.approveCurrentNode(
                approval.frozenNodes,
                reviewNodeIndex,
                approvedRoleKey
              )
            : [];
        const signature =
          input.decision === "approve"
            ? await snapshotApprovalSignature(tx, actorUserId, {
                required: true
              })
            : null;
        const recordApprovalAction = async () =>
          tx.approvalActionLog.create({
            data: await withApprovalIdentity(tx, {
              approvalInstanceId: approval.id,
              action: input.decision,
              actorUserId,
              comment,
              approvedRoleKey,
              representedUserId: actorUserId,
              ...(signature
                ? {
                    signatureFileIdSnapshot: signature.fileId,
                    signatureSha256Snapshot: signature.sha256,
                    signatureVersionIdSnapshot: signature.versionId
                  }
                : {}),
              metadata: {
                reviewRoleKey: approvedRoleKey,
                ...(legacyParallelRound
                  ? { parallel: true, nodeIndex: reviewNodeIndex }
                  : {}),
                ...selfReviewMetadata
              }
            }, signature)
          });

        if (isReturnToPrevious) {
          if (reviewNodeIndex === 0) {
            throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
          }
          const previousNodeIndex = reviewNodeIndex - 1;
          const resetNodes = (approval.frozenNodes as Array<Record<string, unknown>>).map((n, idx) =>
            idx === previousNodeIndex || idx === reviewNodeIndex ? { ...n, approvedRoleKeys: [] } : n
          );
          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId: approval.id,
              action: "return_to_previous",
              actorUserId,
              comment,
              approvedRoleKey,
              representedUserId: actorUserId,
              metadata: {
                reviewRoleKey: approvedRoleKey,
                nodeIndex: reviewNodeIndex,
                returnToNodeIndex: previousNodeIndex,
                ...selfReviewMetadata
              }
            }
          });
          await tx.approvalInstance.update({
            where: { id: approval.id },
            data: {
              currentNodeIndex: previousNodeIndex,
              status: "approval_pending",
              frozenNodes: resetNodes as unknown as Prisma.InputJsonValue
            }
          });
          await this.recordReviewAudit(
            tx,
            actorUserId,
            payment,
            approval.id,
            "return_to_previous",
            approvedRoleKey,
            { ...selfReviewMetadata, fromNodeIndex: reviewNodeIndex, toNodeIndex: previousNodeIndex }
          );
          return this.paymentReadModel(payment);
        }

        if (input.decision === "reject") {
          if (payment.supplierBalanceAmountCents > 0n) {
            throw new ConflictException("供应商余额预留状态异常，请联系财务处理");
          }
          await recordApprovalAction();
          await tx.approvalInstance.update({
            where: { id: approval.id },
            data: { status: "rejected" }
          });
          const updated = await tx.spotProcurementPayment.update({
            where: { id: payment.id },
            data: { status: "rejected" }
          });
          await this.recordReviewAudit(
            tx,
            actorUserId,
            payment,
            approval.id,
            input.decision,
            approvedRoleKey,
            selfReviewMetadata
          );
          await this.rejectionNotifications?.queueRejection(tx, {
            domain: "payment",
            reviewKind: "spot_procurement_payment",
            businessId: payment.id,
            recipientUserId: approval.applicantUserId,
            actorUserId,
            eventKey: `${approval.id}:reject`
          });
          return this.paymentReadModel(updated);
        }

        if (input.decision === "return_to_applicant") {
          if (payment.supplierBalanceAmountCents > 0n) {
            throw new ConflictException("供应商余额预留状态异常，请联系财务处理");
          }
          await recordApprovalAction();
          await tx.approvalInstance.update({
            where: { id: approval.id },
            data: { status: "returned_to_applicant" }
          });
          const updated = await tx.spotProcurementPayment.update({
            where: { id: payment.id },
            data: { status: "returned" }
          });
          const realClone = realPaymentForm
            ? await this.cloneSubmittedRealPaymentToDraft(
                tx,
                version,
                payments,
                payment,
                actorUserId
              )
            : null;
          const newDraft = realClone?.payment ??
            (await this.cloneSubmittedPaymentToDraft(
              tx,
              version,
              payments,
              payment,
              actorUserId
            ));
          await this.recordReviewAudit(
            tx,
            actorUserId,
            payment,
            approval.id,
            input.decision,
            approvedRoleKey,
            {
              oldPaymentId: payment.id,
              newDraftPaymentId: newDraft.id,
              ...(realClone
                ? {
                    retainedOriginalAttachmentCount:
                      realClone.retainedOriginalAttachmentCount,
                    clonedPaymentLineCount:
                      realClone.clonedPaymentLineCount,
                    clonedPaymentChannelCount:
                      realClone.clonedPaymentChannelCount,
                    clonedPaymentMethodCount:
                      realClone.clonedPaymentMethodCount
                  }
                : {}),
              ...selfReviewMetadata
            }
          );
          await this.rejectionNotifications?.queueRejection(tx, {
            domain: "payment",
            reviewKind: "spot_procurement_payment",
            businessId: payment.id,
            recipientUserId: approval.applicantUserId,
            actorUserId,
            eventKey: `${approval.id}:return_to_applicant`
          });
          return this.paymentReadModel(updated, undefined, {
            newDraftPaymentId: newDraft.id
          });
        }

        await recordApprovalAction();
        const nextNodeIndex = legacyParallelRound
          ? activeApprovalNodeIndexes(nextNodes, reviewNodeIndex)[0]
          : reviewNodeIndex < nextNodes.length - 1 ? reviewNodeIndex + 1 : undefined;
        if (nextNodeIndex !== undefined) {
          await tx.approvalInstance.update({
            where: { id: approval.id },
            data: {
              currentNodeIndex: nextNodeIndex,
              status: "approval_pending",
              frozenNodes: nextNodes as unknown as Prisma.InputJsonValue
            }
          });
          await this.recordReviewAudit(
            tx,
            actorUserId,
            payment,
            approval.id,
            input.decision,
            approvedRoleKey,
            selfReviewMetadata
          );
          return this.paymentReadModel(payment);
        }

        const now = new Date();
        await tx.approvalInstance.update({
          where: { id: approval.id },
          data: {
            status: "approved",
            ...(legacyParallelRound ? { currentNodeIndex: nextNodes.length } : {}),
            frozenNodes: nextNodes as unknown as Prisma.InputJsonValue
          }
        });
        const updated = await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: {
            status: "approved_pending_payment",
            approvedAt: now
          }
        });
        if (payment.draftOrigin === "direct_v2") {
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: payment.projectId,
              sourceType: SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
              sourceBusinessId: payment.id
            },
            actorUserId
          );
        }
        await this.recordReviewAudit(
          tx,
          actorUserId,
          payment,
          approval.id,
          input.decision,
          approvedRoleKey,
          selfReviewMetadata
        );
        await this.paymentNotifications?.queue(tx,updated,approval.id,actorUserId);
        return this.paymentReadModel(updated);
      });
      await this.approvalForms.tryRefreshLatestForBusiness(
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        paymentId,
        actorUserId,
        `approval.${input.decision}`
      );
      if (result.status === "approved_pending_payment") {
        void this.paymentNotifications?.afterCommit();
        await this.archives?.tryCreateVersion(
          paymentId,
          actorUserId,
          "payment.approval.completed"
        );
      }
      if (result.status === "rejected" || result.status === "returned") {
        void this.rejectionNotifications?.afterCommit();
      }
      return result;
    });
  }

  withdrawApproval(paymentId: string, actorUserId: string, reason?: string) {
    return this.runWrite(async () => {
      const result = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(
          tx,
          paymentId
        );
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(
          tx,
          version.procurementId
        );
        const payment = this.requirePayment(payments, paymentId);
        if (payment.status !== "approval_pending") {
          throw new ConflictException("当前付款申请不在审批中，不能撤回");
        }
        const approval = await this.requireLockedApproval(tx, payment.id);
        if (payment.draftOrigin === "direct_v2") {
          await this.requireActiveUser(tx, actorUserId, "付款经办人不存在或已停用");
          if (
            actorUserId !== payment.handlerUserId ||
            actorUserId !== approval.applicantUserId
          ) {
            throw new ForbiddenException("只有发起付款审批的经办人可以撤回付款审批");
          }
        } else {
          await this.requireHandler(tx, version, actorUserId, payment);
          if (
            actorUserId !== payment.handlerUserId ||
            actorUserId !== approval.applicantUserId
          ) {
            throw new ForbiddenException("只有采购经办人可以撤回付款审批");
          }
        }
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, approval);
        const withdrawReason = reason?.trim() || "采购经办人撤回付款审批";
        if (payment.supplierBalanceAmountCents > 0n) {
          throw new ConflictException("供应商余额预留状态异常，请联系财务处理");
        }
        await tx.approvalInstance.update({
          where: { id: approval.id },
          data: { status: "withdrawn" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: approval.id,
            action: "withdraw",
            actorUserId,
            comment: withdrawReason
          }
        });
        const updated = await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: { status: "withdrawn" }
        });
        const newDraft = payment.paymentType
          ? (
              await this.cloneSubmittedRealPaymentToDraft(
                tx,
                version,
                payments,
                payment,
                actorUserId
              )
            ).payment
          : await this.cloneSubmittedPaymentToDraft(
              tx,
              version,
              payments,
              payment,
              actorUserId,
              undefined,
              "approval_withdrawal_clone"
            );
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.approval.withdraw",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            approvalInstanceId: approval.id,
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            newDraftPaymentId: newDraft.id
          }
        });
        return this.paymentReadModel(updated, undefined, {
          newDraftPaymentId: newDraft.id
        });
      });
      await this.approvalForms.tryRefreshLatestForBusiness(
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        paymentId,
        actorUserId,
        "approval.withdraw"
      );
      return result;
    });
  }

  async voidRemaining(
    paymentId: string,
    actorUserId: string,
    input: VoidRemainingPaymentDto
  ) {
    const { reason, confirmationPassword } = validateVoidRemainingInputs(input);

    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { spotProcurementPayment?: { findUnique?: unknown } })
        ?.spotProcurementPayment?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const prePayment = await this.prisma.spotProcurementPayment.findUnique({
        where: { id: paymentId },
        select: {
          id: true,
          projectId: true,
          status: true,
          invalidatedAt: true,
          payerAccountKind: true
        }
      });
      if (!prePayment) {
        throw new NotFoundException("零星采购付款申请不存在");
      }
      this.pilot.assertEnabled(prePayment.projectId);
      if (
        prePayment.invalidatedAt !== null ||
        !["approved_pending_payment", "partially_paid"].includes(prePayment.status)
      ) {
        throw new ConflictException("仅已审批待付或部分支付中的零星采购付款单可以作废未付余额");
      }
      const preScopes = await this.loadActorRoleScopes(
        this.prisma as unknown as Prisma.TransactionClient,
        actorUserId,
        prePayment.projectId
      );
      await this.requireActiveUser(
        this.prisma as unknown as Prisma.TransactionClient,
        actorUserId,
        "操作人不存在或已停用"
      );
      if (preScopes.isSuperAdmin) {
        throw new ForbiddenException("技术管理员不能作废已审批零星采购付款单");
      }
      const preChannel =
        prePayment.payerAccountKind === "public_cash"
          ? "public_cash"
          : prePayment.payerAccountKind === "company"
            ? "company"
            : "any";
      await assertVoidRemainingAuthority(
        this.prisma as unknown as Prisma.TransactionClient,
        {
          actorUserId,
          channel: preChannel,
          globalRoles: preScopes.globalRoleKeys,
          projectRoles: preScopes.projectRoleKeys
        }
      );
    }

    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.runWrite(async () => {
      const result = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(tx, paymentId);
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(tx, version.procurementId);
        const payment = this.requirePayment(payments, paymentId);

        if (
          payment.invalidatedAt !== null ||
          !["approved_pending_payment", "partially_paid"].includes(payment.status)
        ) {
          throw new ConflictException("仅已审批待付或部分支付中的零星采购付款单可以作废未付余额");
        }

        const actorScopes = await this.loadActorRoleScopes(tx, actorUserId, version.projectId);
        await this.requireActiveUser(tx, actorUserId, "操作人不存在或已停用");
        if (actorScopes.isSuperAdmin) {
          throw new ForbiddenException("技术管理员不能作废已审批零星采购付款单");
        }
        const channel =
          payment.payerAccountKind === "public_cash"
            ? "public_cash"
            : payment.payerAccountKind === "company"
              ? "company"
              : "any";
        await assertVoidRemainingAuthority(tx, {
          actorUserId,
          channel,
          globalRoles: actorScopes.globalRoleKeys,
          projectRoles: actorScopes.projectRoleKeys
        });

        await assertPasswordInTx(tx);

        const effectiveCompanyPaymentAmountCents =
          this.effectiveCompanyPaymentAmount(payment);
        const remainingCents =
          effectiveCompanyPaymentAmountCents - payment.paidAmountCents;
        if (remainingCents <= 0n) {
          throw new ConflictException("该零星采购付款单已无剩余未付公司付款额度可作废");
        }

        const executions = await tx.spotProcurementPaymentExecution.findMany({
          where: { paymentId: payment.id, voidedAt: null },
          select: { amountCents: true }
        });
        const activeExecutionTotal = executions.reduce(
          (sum, row) => sum + row.amountCents,
          0n
        );
        if (activeExecutionTotal !== payment.paidAmountCents) {
          throw new ConflictException("付款累计与实际执行记录不一致，请先核对后再作废剩余额度");
        }

        const now = new Date();
        const nextCanceledCompany =
          payment.canceledCompanyPaymentAmountCents + remainingCents;
        const nextCanceledTotal = payment.canceledAmountCents + remainingCents;
        const isZeroPaid =
          payment.paidAmountCents === 0n &&
          payment.executedSupplierBalanceAmountCents === 0n;
        const nextStatus = isZeroPaid
          ? "voided"
          : deriveSpotProcurementPaymentExecutionStatus({
              ...payment,
              canceledCompanyPaymentAmountCents: nextCanceledCompany
            });

        const updated = await tx.spotProcurementPayment.updateMany({
          where: {
            id: payment.id,
            status: payment.status,
            paidAmountCents: payment.paidAmountCents,
            canceledCompanyPaymentAmountCents: payment.canceledCompanyPaymentAmountCents
          },
          data: {
            status: nextStatus,
            canceledAmountCents: nextCanceledTotal,
            canceledCompanyPaymentAmountCents: nextCanceledCompany,
            closedShortAt: now,
            closedShortByUserId: actorUserId,
            closedShortReason: reason,
            ...(isZeroPaid
              ? {
                  invalidatedAt: now,
                  invalidatedByUserId: actorUserId,
                  invalidatedReason: reason
                }
              : {})
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException("付款状态或已付金额已变化，请刷新后重试");
        }

        await this.appendVoidRemainingOperatingCorrection(
          tx,
          payment,
          remainingCents,
          actorUserId,
          reason,
          now
        );

        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId,
          domainAction: "spot_procurement.payment.remaining_voided",
          businessType: "spot_procurement_payment",
          businessId: payment.id,
          code: payment.code,
          projectId: payment.projectId,
          originalApprovedCents: effectiveCompanyPaymentAmountCents,
          paidCents: payment.paidAmountCents,
          voidedRemainingCents: remainingCents,
          reason,
          applicantUserId: payment.handlerUserId,
          extraMetadata: {
            mode: isZeroPaid ? "full_unpaid_void" : "short_close_standalone"
          }
        });

        if (
          version.requestProtocolVersion !== 2 &&
          payment.draftOrigin !== "direct_v2"
        ) {
          await this.closure.recalculateAndClose(
            tx,
            version.procurementId,
            "payment.remaining_voided",
            actorUserId
          );
        }

        return {
          id: payment.id,
          code: payment.code,
          status: nextStatus,
          paidAmountCents: payment.paidAmountCents.toString(),
          voidedRemainingAmountCents: remainingCents.toString(),
          closedShortAt: now.toISOString(),
          closedShortReason: reason
        };
      });

      await this.approvalForms.tryRefreshLatestForBusiness(
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        paymentId,
        actorUserId,
        "payment.remaining_voided"
      );
      if (result.status === "paid" || result.status === "settled") {
        await this.archives?.tryCreateVersion(
          paymentId,
          actorUserId,
          "payment.remaining_voided"
        );
      }
      afterVoidRemainingCommitted();
      return result;
    });
  }

  private async appendVoidRemainingOperatingCorrection(
    tx: Prisma.TransactionClient,
    payment: Pick<
      PaymentLockRow,
      "id" | "projectId" | "procurementId" | "code" | "draftOrigin" | "actualPurchaseBatchId"
    >,
    voidedCents: bigint,
    actorUserId: string,
    reason: string,
    confirmedAt: Date
  ): Promise<void> {
    const ledger =
      this.operatingLedger ??
      (this.operatingSources as unknown as { operatingLedger?: OperatingLedgerService })
        ?.operatingLedger;
    if (
      !ledger ||
      payment.draftOrigin !== "direct_v2" ||
      payment.actualPurchaseBatchId != null ||
      voidedCents <= 0n ||
      typeof tx.operatingFact?.findUnique !== "function"
    ) {
      return;
    }
    const original = await tx.operatingFact.findUnique({
      where: {
        sourceType_sourceBusinessId: {
          sourceType: SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
          sourceBusinessId: payment.id
        }
      },
      select: {
        id: true,
        operatingLedgerEffectiveDateSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        affiliateCreditCodeSnapshot: true,
        costBearingCompanySubjectKind: true,
        costBearingCompanySubjectId: true
      }
    });
    if (
      !original ||
      !original.affiliateAssignmentId ||
      !original.affiliateBusinessPartyVersionId ||
      !original.affiliateNameSnapshot ||
      (original.costBearingCompanySubjectKind !== "participating_company" &&
        original.costBearingCompanySubjectKind !== "construction_enterprise") ||
      !original.costBearingCompanySubjectId
    ) {
      return;
    }
    const correctionBusinessId = `${payment.id}:void_remaining`;
    const existingCorrection = await tx.operatingFact.findUnique({
      where: {
        sourceType_sourceBusinessId: {
          sourceType: SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
          sourceBusinessId: correctionBusinessId
        }
      },
      select: { id: true }
    });
    if (existingCorrection) return;

    const snapshot = buildSpotPaymentVoidRemainingOperatingSnapshot({
      payment: {
        id: payment.id,
        projectId: payment.projectId,
        procurementId: payment.procurementId,
        code: payment.code
      },
      originalFact: {
        id: original.id,
        operatingLedgerEffectiveDateSnapshot: original.operatingLedgerEffectiveDateSnapshot,
        affiliateAssignmentId: original.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
        affiliateNameSnapshot: original.affiliateNameSnapshot,
        affiliateCreditCodeSnapshot: original.affiliateCreditCodeSnapshot,
        costBearingCompanySubjectKind: original.costBearingCompanySubjectKind,
        costBearingCompanySubjectId: original.costBearingCompanySubjectId
      },
      voidedCents,
      actorUserId,
      reason,
      confirmedAt
    });
    const mapped =
      new SpotProcurementPaymentApprovalOperatingSourceAdapter().toOperatingFactInput(
        snapshot
      );
    await ledger.appendConfirmedSourceInTransaction(
      tx,
      mapped.input,
      actorUserId,
      "correction"
    );
  }

  private async assertSameVoidRemainingExecutionFacts(
    tx: Pick<Prisma.TransactionClient | PrismaService, "auditLog">,
    payment: {
      id: string;
      closedShortAt?: Date | null;
      closedShortReason?: string | null;
    },
    executionId: string,
    requested: { voidRemainingAfterPayment: boolean; voidRemainingReason: string }
  ): Promise<void> {
    let didVoidOnThisExecution = false;
    if (payment.closedShortAt != null) {
      const auditClient = (tx as unknown as {
        auditLog?: {
          findFirst?: (args: Record<string, unknown>) => Promise<{ metadata?: unknown } | null>;
        };
      }).auditLog;
      if (typeof auditClient?.findFirst === "function") {
        const voidAudit = await auditClient.findFirst({
          where: {
            action: "spot_procurement.payment.remaining_voided",
            businessType: "spot_procurement_payment",
            businessId: payment.id
          },
          orderBy: { createdAt: "desc" },
          select: { metadata: true }
        });
        if (voidAudit) {
          const meta =
            voidAudit.metadata && typeof voidAudit.metadata === "object" && !Array.isArray(voidAudit.metadata)
              ? (voidAudit.metadata as Record<string, unknown>)
              : null;
          if (meta && typeof meta.triggeredByExecutionId === "string") {
            didVoidOnThisExecution = meta.triggeredByExecutionId === executionId;
          } else {
            didVoidOnThisExecution = false;
          }
        } else {
          didVoidOnThisExecution = true;
        }
      } else {
        didVoidOnThisExecution = true;
      }
    }
    if (requested.voidRemainingAfterPayment !== didVoidOnThisExecution) {
      throw new ConflictException("幂等键已用于不同的实际付款事实");
    }
    if (
      requested.voidRemainingAfterPayment &&
      (payment.closedShortReason ?? "").trim() !== requested.voidRemainingReason
    ) {
      throw new ConflictException("幂等键已用于不同的实际付款事实");
    }
  }

  voidPayment(
    paymentId: string,
    actorUserId: string,
    reasonInput: string
  ) {
    return this.runWrite(async () => {
      let shouldRefreshApprovalForm = false;
      const result = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(
          tx,
          paymentId
        );
        this.pilot.assertEnabled(version.projectId);
        const payments = await this.lockProcurementPayments(
          tx,
          version.procurementId
        );
        const payment = this.requirePayment(payments, paymentId);
        shouldRefreshApprovalForm = payment.status !== "draft";
        if (NON_VOIDABLE_EXECUTION_STATUSES.has(payment.status)) {
          throw new ConflictException(
            "付款申请已发生执行事实，不能直接作废"
          );
        }
        if (!VOIDABLE_PAYMENT_STATUSES.has(payment.status)) {
          throw new ConflictException("当前付款申请状态不允许作废");
        }
        const actorScopes = await this.loadActorRoleScopes(
          tx,
          actorUserId,
          version.projectId
        );
        await this.requireActiveUser(
          tx,
          actorUserId,
          "付款作废操作人不存在或已停用"
        );
        const hasVoidRole = actorScopes.effectiveRoleKeys.some((role) =>
          VOID_ROLES.has(role)
        );
        const isSuperAdmin = actorScopes.isSuperAdmin;
        const isAdminDraftCleanup = payment.status === "draft" && isSuperAdmin;
        if (isSuperAdmin && !isAdminDraftCleanup) {
          throw new ForbiddenException("技术管理员仅允许清理未提交付款草稿");
        }
        if (!hasVoidRole && !isAdminDraftCleanup) {
          throw new ForbiddenException("只有项目经理或财务主管可以作废付款申请");
        }
        const reason = requiredText(reasonInput, "请填写付款申请作废原因");
        let approval: ApprovalLockRow | null = null;
        if (payment.status === "approval_pending") {
          approval = await this.requireLockedApproval(tx, payment.id);
        }
        if (payment.status !== "draft" && payment.supplierBalanceAmountCents > 0n) {
          throw new ConflictException("供应商余额预留状态异常，请联系财务处理");
        }
        if (approval) {
          const approvalVoided =
            await tx.approvalInstance.updateMany({
            where: {
              id: approval.id,
              status: "approval_pending"
            },
            data: { status: "voided" }
          });
          if (approvalVoided.count !== 1) {
            throw new ConflictException(
              "付款审批状态已变化，请重试付款作废"
            );
          }
        }
        const paidAmountCents = payment.paidAmountCents ?? 0n;
        const executedSupplierBalanceCents =
          payment.executedSupplierBalanceAmountCents ?? 0n;
        if (
          payment.status === "approved_pending_payment" &&
          (paidAmountCents > 0n || executedSupplierBalanceCents > 0n)
        ) {
          throw new ConflictException(
            "付款申请已发生执行事实，不能直接作废"
          );
        }
        const now = new Date();
        const isApprovedVoid = payment.status === "approved_pending_payment";
        const remainingCompanyCents = isApprovedVoid
          ? this.effectiveCompanyPaymentAmount(payment) - paidAmountCents
          : 0n;
        const operatingVoidedCents = isApprovedVoid
          ? remainingCompanyCents > 0n
            ? remainingCompanyCents
            : payment.draftOrigin === "direct_v2" &&
                payment.actualPurchaseBatchId == null &&
                (payment.approvalAmountCents ?? 0n) > 0n
              ? payment.approvalAmountCents!
              : 0n
          : 0n;
        const nextCanceledTotal =
          (payment.canceledAmountCents ?? 0n) + operatingVoidedCents;
        const nextCanceledCompany =
          (payment.canceledCompanyPaymentAmountCents ?? 0n) +
          operatingVoidedCents;
        const paymentVoided =
          await tx.spotProcurementPayment.updateMany({
          where: {
            id: payment.id,
            status: payment.status
          },
          data: {
            status: "voided",
            invalidatedAt: now,
            invalidatedByUserId: actorUserId,
            invalidatedReason: reason,
            ...(isApprovedVoid && operatingVoidedCents > 0n
              ? {
                  canceledAmountCents: nextCanceledTotal,
                  canceledCompanyPaymentAmountCents: nextCanceledCompany,
                  closedShortAt: now,
                  closedShortByUserId: actorUserId,
                  closedShortReason: reason
                }
              : {})
          }
        });
        if (paymentVoided.count !== 1) {
          throw new ConflictException(
            "付款状态已变化，请重试付款作废"
          );
        }
        if (isApprovedVoid && operatingVoidedCents > 0n) {
          await this.appendVoidRemainingOperatingCorrection(
            tx,
            payment,
            operatingVoidedCents,
            actorUserId,
            reason,
            now
          );
          if (
            version.requestProtocolVersion !== 2 &&
            payment.draftOrigin !== "direct_v2" &&
            typeof this.closure?.recalculateAndClose === "function"
          ) {
            await this.closure.recalculateAndClose(
              tx,
              version.procurementId,
              "payment.void",
              actorUserId
            );
          }
        }
        if (approval) {
          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId: approval.id,
              action: "void",
              actorUserId,
              comment: reason
            }
          });
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.void",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            procurementId: version.procurementId,
            procurementVersionId: version.id,
            fromStatus: payment.status,
            ...(isApprovedVoid && operatingVoidedCents > 0n
              ? { voidedRemainingAmountCents: operatingVoidedCents.toString() }
              : {}),
            reason
          }
        });
        return this.paymentReadModel({
          ...payment,
          status: "voided",
          ...(isApprovedVoid && operatingVoidedCents > 0n
            ? {
                canceledAmountCents: nextCanceledTotal,
                canceledCompanyPaymentAmountCents: nextCanceledCompany
              }
            : {})
        });
      });
      if (shouldRefreshApprovalForm) {
        await this.approvalForms.tryRefreshLatestForBusiness(
          SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          paymentId,
          actorUserId,
          "approval.void"
        );
      }
      return result;
    });
  }

  private async preparePayment(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    payment: PaymentLockRow,
    input: UpdateSpotProcurementPaymentDraftDto,
    actorUserId: string,
    requireComplete = false
  ): Promise<PreparedPayment> {
    const settlementAmountCents = parseMoney(
      input.settlementAmountCents,
      payment.settlementAmountCents
    );
    const supplierBalanceAmountCents = parseMoney(
      input.supplierBalanceAmountCents,
      payment.supplierBalanceAmountCents
    );
    const companyPaymentAmountCents = parseMoney(
      input.companyPaymentAmountCents,
      payment.companyPaymentAmountCents
    );
    if (
      settlementAmountCents !==
      supplierBalanceAmountCents + companyPaymentAmountCents
    ) {
      throw new BadRequestException(
        "本次结算金额必须等于供应商余额抵扣金额与公司实际付款金额之和"
      );
    }
    if (settlementAmountCents <= 0n) {
      throw new BadRequestException("本次结算金额必须大于 0");
    }
    if (settlementAmountCents > version.totalAmountCents) {
      throw new BadRequestException(
        "本次结算金额不能超过当前采购批准金额"
      );
    }
    const inputPath =
      input.paymentPath === undefined
        ? payment.paymentPath
        : input.paymentPath;
    const paymentPath: SpotProcurementPaymentPath | null =
      companyPaymentAmountCents === 0n
        ? "supplier_direct"
        : inputPath === "supplier_direct" ||
            inputPath === "handler_reimbursement"
          ? inputPath
          : null;
    if (
      requireComplete &&
      paymentPath !== "supplier_direct" &&
      paymentPath !== "handler_reimbursement"
    ) {
      throw new BadRequestException("请选择付款路径");
    }
    const paymentMethod = mergedText(
      input.paymentMethod,
      payment.paymentMethod
    );
    if (paymentMethod && !PAYMENT_METHODS.has(paymentMethod)) {
      throw new BadRequestException("付款方式不正确");
    }
    const paymentPathChanged = paymentPath !== payment.paymentPath;
    const paymentMethodChanged =
      paymentMethod !== payment.paymentMethod;
    const resetPayeeAccountSnapshots =
      paymentPathChanged || paymentMethodChanged;
    const payeeAccountNameSnapshot = mergedText(
      input.payeeAccountName,
      resetPayeeAccountSnapshots
        ? null
        : payment.payeeAccountNameSnapshot
    );
    const payeeBankNameSnapshot = mergedText(
      input.payeeBankName,
      resetPayeeAccountSnapshots
        ? null
        : payment.payeeBankNameSnapshot
    );
    const payeeBankAccountSnapshot = mergedText(
      input.payeeBankAccount,
      resetPayeeAccountSnapshots
        ? null
        : payment.payeeBankAccountSnapshot
    );
    const expectedPaymentAt =
      input.expectedPaymentAt === undefined
        ? payment.expectedPaymentAt
        : input.expectedPaymentAt === null
          ? null
          : new Date(input.expectedPaymentAt);
    const paymentNote = mergedText(
      input.paymentNote,
      payment.paymentNote
    );
    const supportingAttachmentFileId = mergedText(
      input.supportingAttachmentFileId,
      payment.supportingAttachmentFileId
    );
    const merchantPaymentProofFileId = mergedText(
      input.merchantPaymentProofFileId,
      payment.merchantPaymentProofFileId
    );
    if (requireComplete && !paymentNote) {
      throw new BadRequestException("请填写真实付款说明");
    }
    if (requireComplete && !supportingAttachmentFileId) {
      throw new BadRequestException("请上传付款申请支撑附件");
    }
    if (companyPaymentAmountCents > 0n) {
      if (!paymentMethod) {
        if (requireComplete) {
          throw new BadRequestException("请填写公司付款方式");
        }
      }
      if (requireComplete && !expectedPaymentAt) {
        throw new BadRequestException("请选择预计付款日期");
      }
      if (
        paymentMethod === "bank_transfer" &&
        (requireComplete ||
          paymentPathChanged ||
          paymentMethodChanged) &&
        (!payeeAccountNameSnapshot ||
          !payeeBankNameSnapshot ||
          !payeeBankAccountSnapshot)
      ) {
        throw new BadRequestException("银行转账必须填写完整收款账户信息");
      }
    }
    const fileIds = [
      supportingAttachmentFileId,
      merchantPaymentProofFileId
    ].filter((fileId): fileId is string => Boolean(fileId));
    const files = fileIds.length
      ? await tx.fileObject.findMany({
          where: { id: { in: [...new Set(fileIds)] } },
          select: {
            id: true,
            storageStatus: true,
            uploadedByUserId: true
          }
        })
      : [];
    if (
      fileIds.some(
        (fileId) =>
          !files.some(
            (file) =>
              file.id === fileId && file.storageStatus === "active"
          )
      )
    ) {
      throw new BadRequestException("付款支撑附件不存在或已失效，请重新上传");
    }
    const merchantProof = merchantPaymentProofFileId
      ? files.find((file) => file.id === merchantPaymentProofFileId)
      : undefined;
    if (
      paymentPath === "handler_reimbursement" &&
      merchantProof &&
      merchantProof.uploadedByUserId !== payment.handlerUserId
    ) {
      throw new ForbiddenException(
        "商家付款证明必须由采购经办人本人上传"
      );
    }
    if (
      files.some(
        (file) =>
          file.uploadedByUserId !== payment.handlerUserId &&
          file.uploadedByUserId !== actorUserId
      )
    ) {
      throw new ForbiddenException(
        "付款支撑附件必须由采购经办人本人上传"
      );
    }

    let payeePartyId: string | null;
    let payeeUserId: string | null;
    let payeeNameSnapshot: string;
    if (paymentPath === "handler_reimbursement") {
      if (requireComplete && !merchantPaymentProofFileId) {
        throw new BadRequestException("经办人垫付报回必须上传商家付款证明");
      }
      if (
        merchantPaymentProofFileId &&
        merchantProof?.uploadedByUserId !== payment.handlerUserId
      ) {
        throw new ForbiddenException(
          "商家付款证明必须由采购经办人本人上传"
        );
      }
      const handler = await tx.user.findUnique({
        where: { id: payment.handlerUserId },
        select: { id: true, name: true, isActive: true }
      });
      if (!handler?.isActive) {
        throw new BadRequestException("采购经办人不存在或已停用");
      }
      payeePartyId = null;
      payeeUserId = handler.id;
      payeeNameSnapshot = handler.name;
    } else {
      payeePartyId = version.supplierPartyId;
      payeeUserId = null;
      payeeNameSnapshot = version.supplierNameSnapshot;
    }
    return {
      settlementAmountCents,
      supplierBalanceAmountCents,
      companyPaymentAmountCents,
      paymentPath,
      paymentMethod:
        companyPaymentAmountCents === 0n ? null : paymentMethod,
      payeePartyId,
      payeeUserId,
      payeeNameSnapshot,
      payeeAccountNameSnapshot:
        companyPaymentAmountCents === 0n ||
        paymentMethod !== "bank_transfer"
          ? null
          : payeeAccountNameSnapshot,
      payeeBankNameSnapshot:
        companyPaymentAmountCents === 0n ||
        paymentMethod !== "bank_transfer"
          ? null
          : payeeBankNameSnapshot,
      payeeBankAccountSnapshot:
        companyPaymentAmountCents === 0n ||
        paymentMethod !== "bank_transfer"
          ? null
          : payeeBankAccountSnapshot,
      expectedPaymentAt:
        companyPaymentAmountCents === 0n ? null : expectedPaymentAt,
      paymentNote,
      supportingAttachmentFileId,
      merchantPaymentProofFileId:
        paymentPath === "handler_reimbursement"
          ? merchantPaymentProofFileId
          : null,
      balanceOverrideReason: payment.balanceOverrideReason
    };
  }

  private async requireHandler(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    actorUserId: string,
    payment?: PaymentLockRow
  ) {
    const handlerUserId = payment?.handlerUserId ?? version.handlerUserId;
    if (
      actorUserId !== handlerUserId ||
      handlerUserId !== version.handlerUserId
    ) {
      throw new ForbiddenException(
        "只有采购经办人可以确认并提交付款申请"
      );
    }
    const handler = await tx.user.findUnique({
      where: { id: handlerUserId },
      select: { id: true, isActive: true }
    });
    if (!handler?.isActive) {
      throw new BadRequestException("采购经办人不存在或已停用");
    }
    const roles = await this.loadActorRoleKeys(
      tx,
      actorUserId,
      version.projectId
    );
    this.requireAnyRole(
      roles,
      HANDLER_ROLES,
      "采购经办人当前不具备物资员或物资主管岗位"
    );
  }

  private async requireLockedCurrentApprovedVersion(
    tx: Prisma.TransactionClient,
    procurementId: string
  ) {
    const rows = await tx.$queryRaw<Array<VersionLockRow>>(Prisma.sql`
      SELECT
        v."id",
        v."procurementId",
        p."projectId",
        p."code" AS "procurementCode",
        p."currentVersionId",
        p."status" AS "rootStatus",
        v."status" AS "versionStatus",
        v."versionNo", v."requestProtocolVersion",
        v."supplierPartyId",
        v."supplierKey",
        v."supplierNameSnapshot",
        v."handlerUserId",
        v."totalAmountCents"
      FROM "SpotProcurementVersion" v
      INNER JOIN "SpotProcurement" p
        ON p."id" = v."procurementId"
       AND p."currentVersionId" = v."id"
      WHERE p."id" = ${procurementId}
      LIMIT 1
      FOR UPDATE OF p, v
    `);
    return this.assertCurrentApprovedVersion(rows[0]);
  }

  private async requireLockedVersionForPayment(
    tx: Prisma.TransactionClient,
    paymentId: string
  ) {
    const rows = await tx.$queryRaw<Array<VersionLockRow>>(Prisma.sql`
      SELECT
        v."id",
        v."procurementId",
        p."projectId",
        p."code" AS "procurementCode",
        p."currentVersionId",
        p."status" AS "rootStatus",
        v."status" AS "versionStatus",
        v."versionNo", v."requestProtocolVersion",
        v."supplierPartyId",
        v."supplierKey",
        v."supplierNameSnapshot",
        v."handlerUserId",
        v."totalAmountCents"
      FROM "SpotProcurementPayment" pay
      INNER JOIN "SpotProcurementVersion" v
        ON v."id" = pay."procurementVersionId"
       AND v."procurementId" = pay."procurementId"
      INNER JOIN "SpotProcurement" p
        ON p."id" = v."procurementId"
      WHERE pay."id" = ${paymentId}
      LIMIT 1
      FOR UPDATE OF p, v
    `);
    return this.assertCurrentApprovedVersion(rows[0], { allowClosed: true });
  }

  private assertCurrentApprovedVersion(
    version?: VersionLockRow,
    options?: { allowClosed?: boolean }
  ) {
    if (!version) {
      throw new NotFoundException("零星采购付款申请不存在");
    }
    const allowedRootStatus = options?.allowClosed
      ? version.rootStatus === "approved_in_progress" || version.rootStatus === "closed"
      : version.rootStatus === "approved_in_progress";
    if (
      version.currentVersionId !== version.id ||
      version.versionStatus !== "approved" ||
      !allowedRootStatus
    ) {
      throw new ConflictException(
        "付款申请关联的采购版本已失效或不再可用"
      );
    }
    return version;
  }

  private async lockProcurementPayments(
    tx: Prisma.TransactionClient,
    procurementId: string
  ) {
    return tx.$queryRaw<Array<PaymentLockRow>>(Prisma.sql`
      SELECT
        "id",
        "projectId",
        "procurementId",
        "procurementVersionId",
        "code",
        "status",
        "settlementAmountCents",
        "supplierBalanceAmountCents",
        "companyPaymentAmountCents",
        "paidAmountCents",
        "executedSupplierBalanceAmountCents",
        "canceledAmountCents",
        "canceledCompanyPaymentAmountCents",
        "canceledSupplierBalanceAmountCents",
        "paymentPath",
        "paymentMethod",
        "payeePartyId",
        "payeeUserId",
        "payeeNameSnapshot",
        "payeeAccountNameSnapshot",
        "payeeBankNameSnapshot",
        "payeeBankAccountSnapshot",
        "expectedPaymentAt",
        "paymentNote",
        "supportingAttachmentFileId",
        "merchantPaymentProofFileId",
        "balanceOverrideReason",
        "handlerUserId",
        "createdByUserId",
        "submittedAt",
        "approvedAt",
        "invalidatedAt",
        "invalidatedByUserId",
        "invalidatedReason",
        "paymentType",
        "merchantNameSnapshot",
        "merchantPayeeMismatchNote",
        "originalDebtorCompanyId",
        "payerAccountKind",
        "payerCompanyEntityId",
        "payerCompanyNameSnapshot",
        "payerUnifiedSocialCreditCodeSnapshot",
        "approvalAmountCents",
        "primaryPaymentChannelId",
        "factsFrozenAt",
        "draftOrigin",
        "actualPurchaseBatchId",
        "actualLines",
        "closedShortAt",
        "closedShortReason",
        "sourcePaymentId",
        "updatedAt"
      FROM "SpotProcurementPayment"
      WHERE "procurementId" = ${procurementId}
      ORDER BY "id"
      FOR UPDATE
    `);
  }

  private lockActivePaymentExecutions(
    tx: Prisma.TransactionClient,
    paymentId: string
  ) {
    return tx.$queryRaw<Array<SpotPaymentExecutionRow>>(
      Prisma.sql`
        SELECT
          "id",
          "paymentId",
          "amountCents",
          "paidAt",
          "paymentMethod",
          "paymentChannelId",
          "executedByUserId",
          "voucherFileId",
          "idempotencyKey",
          "voidedAt",
          "voidedByUserId",
          "voidReason",
          "createdAt"
        FROM "SpotProcurementPaymentExecution"
        WHERE "paymentId" = ${paymentId}
          AND "voidedAt" IS NULL
        ORDER BY "id"
        FOR UPDATE
      `
    );
  }

  private effectiveCompanyPaymentAmount(
    payment: Pick<
      PaymentLockRow,
      | "companyPaymentAmountCents"
      | "canceledCompanyPaymentAmountCents"
    >
  ) {
    return effectiveSpotCompanyPaymentAmount(payment);
  }

  private assertSameExecutionFacts(
    execution: {
      paymentId: string;
      amountCents: bigint;
      paidAt: Date;
      paymentMethod: string;
      executedByUserId: string;
      voucherFileId: string | null;
    },
    expected: {
      paymentId: string;
      amountCents: bigint;
      paidAt: Date;
      paymentMethod: string;
      actorUserId: string;
      voucherFileId: string | null;
    }
  ) {
    if (
      execution.paymentId !== expected.paymentId ||
      execution.amountCents !== expected.amountCents ||
      execution.paidAt.getTime() !== expected.paidAt.getTime() ||
      execution.paymentMethod !== expected.paymentMethod ||
      execution.executedByUserId !== expected.actorUserId ||
      execution.voucherFileId !== expected.voucherFileId
    ) {
      throw new ConflictException(
        "幂等键已用于不同的实际付款事实"
      );
    }
  }

  private async assertSameRealExecutionFacts(
    tx: Pick<Prisma.TransactionClient | PrismaService, "spotProcurementPaymentExecutionVoucher">,
    execution: {
      id: string;
      paymentId: string;
      amountCents: bigint;
      paidAt: Date;
      paymentMethod: string;
      paymentChannelId: string | null;
      executedByUserId: string;
    },
    expected: {
      paymentId: string;
      amountCents: bigint;
      paidAt: Date;
      paymentMethod: string;
      paymentChannelId: string | null;
      actorUserId: string;
      voucherFileIds: string[];
    }
  ) {
    if (
      execution.paymentId !== expected.paymentId ||
      execution.amountCents !== expected.amountCents ||
      execution.paidAt.getTime() !== expected.paidAt.getTime() ||
      execution.paymentMethod !== expected.paymentMethod ||
      execution.paymentChannelId !== expected.paymentChannelId ||
      execution.executedByUserId !== expected.actorUserId
    ) {
      throw new ConflictException("幂等键已用于不同的实际付款事实");
    }
    const vouchers = await tx.spotProcurementPaymentExecutionVoucher.findMany({
      where: { paymentExecutionId: execution.id },
      orderBy: { sortOrder: "asc" },
      select: { fileId: true }
    });
    if (
      vouchers.length !== expected.voucherFileIds.length ||
      vouchers.some((voucher, index) => voucher.fileId !== expected.voucherFileIds[index])
    ) {
      throw new ConflictException("幂等键已用于不同的实际付款事实");
    }
  }

  private executionReadModel(
    execution: {
      id: string;
      amountCents: bigint;
      paidAt: Date;
      paymentMethod: string;
      paymentChannelId?: string | null;
      voucherFileId: string | null;
      idempotencyKey: string;
    },
    payment: Pick<
      PaymentLockRow,
      | "id"
      | "status"
      | "paidAmountCents"
      | "companyPaymentAmountCents"
      | "canceledCompanyPaymentAmountCents"
    >,
    voucherFileIds?: readonly string[],
    funding?: OperationalPaymentResult | null
  ) {
    const remaining =
      this.effectiveCompanyPaymentAmount(payment) -
      payment.paidAmountCents;
    return {
      execution: {
        id: execution.id,
        amountCents: execution.amountCents.toString(),
        paidAt: execution.paidAt.toISOString(),
        paymentMethod: execution.paymentMethod,
        paymentChannelId: execution.paymentChannelId ?? null,
        voucherFileId: execution.voucherFileId,
        voucherFileIds: [...(voucherFileIds ?? (execution.voucherFileId ? [execution.voucherFileId] : []))],
        idempotencyKey: execution.idempotencyKey,
        ...(funding ? { registeredFunding: funding } : {})
      },
      payment: {
        id: payment.id,
        status: payment.status,
        paidAmountCents: payment.paidAmountCents.toString(),
        remainingCompanyPaymentAmountCents: (
          remaining > 0n ? remaining : 0n
        ).toString()
      }
    };
  }

  private async resolveConcurrentExecutionResult(input: {
    paymentId: string;
    actorUserId: string;
    amountCents: bigint;
    paidAt: Date;
    paymentMethod: string;
    voucherFileIds: string[];
    paymentChannelId: string | null;
    idempotencyKey: string;
    voidRemainingAfterPayment: boolean;
    voidRemainingReason: string;
  }) {
    const existing =
      await this.prisma.spotProcurementPaymentExecution.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: { registeredOperationalPayment: { select: { id: true } } }
      });
    if (existing) {
      if (existing.registeredOperationalPayment) throw new ConflictException("请用原登记资金凭据查询并重试");
      const payment =
        await this.prisma.spotProcurementPayment.findUnique({
          where: { id: input.paymentId },
          select: {
            id: true,
            status: true,
            paidAmountCents: true,
            companyPaymentAmountCents: true,
            canceledCompanyPaymentAmountCents: true,
            closedShortAt: true,
            closedShortReason: true,
            paymentType: true
          }
        });
      if (!payment) {
        throw new ConflictException(
          "实际付款关联的付款申请已变化，请刷新后重试"
        );
      }
      if (payment.paymentType) {
        await this.assertSameRealExecutionFacts(this.prisma, existing, input);
        await this.assertSameVoidRemainingExecutionFacts(
          this.prisma,
          payment,
          existing.id,
          {
            voidRemainingAfterPayment: input.voidRemainingAfterPayment,
            voidRemainingReason: input.voidRemainingReason
          }
        );
        return this.executionReadModel(existing, payment, input.voucherFileIds);
      }
      this.assertSameExecutionFacts(existing, {
        ...input,
        voucherFileId: input.voucherFileIds[0]
      });
      await this.assertSameVoidRemainingExecutionFacts(
        this.prisma,
        payment,
        existing.id,
        {
          voidRemainingAfterPayment: input.voidRemainingAfterPayment,
          voidRemainingReason: input.voidRemainingReason
        }
      );
      return this.executionReadModel(existing, payment);
    }
    const voucher = await this.prisma.spotProcurementPaymentExecution.findFirst({
      where: {
        voucherFileId: { in: input.voucherFileIds },
        voidedAt: null
      },
      select: { id: true }
    });
    if (voucher) {
      throw new ConflictException(
        "该付款凭证已绑定其他有效实际付款记录"
      );
    }
    const realVoucher = await this.prisma.spotProcurementPaymentExecutionVoucher.findFirst({
      where: { fileId: { in: input.voucherFileIds } },
      select: { id: true }
    });
    if (realVoucher) {
      throw new ConflictException("该付款凭证已绑定其他有效实际付款记录");
    }
    return null;
  }

  private requirePayment(
    payments: PaymentLockRow[],
    paymentId: string
  ) {
    const payment = payments.find((row) => row.id === paymentId);
    if (!payment) {
      throw new NotFoundException("零星采购付款申请不存在");
    }
    return payment;
  }

  private assertDraft(payment: PaymentLockRow) {
    if (payment.status !== "draft") {
      throw new ConflictException("当前付款申请不是可编辑草稿");
    }
  }

  private activeSettlementTotal(
    payments: PaymentLockRow[],
    versionId: string
  ) {
    return this.settlementTotalForStatuses(
      payments,
      versionId,
      ACTIVE_CAPACITY_STATUSES
    );
  }

  private settlementTotalForStatuses(
    payments: PaymentLockRow[],
    versionId: string,
    statuses: ReadonlySet<string>
  ) {
    return payments
      .filter(
        (payment) =>
          payment.procurementVersionId === versionId &&
          statuses.has(payment.status)
      )
      .reduce(
        (total, payment) =>
          total +
          nonnegative(
            payment.settlementAmountCents -
              payment.canceledAmountCents
          ),
        0n
      );
  }

  private async paymentCapacityLimit(
    tx: Prisma.TransactionClient,
    version: Pick<
      VersionLockRow,
      "id" | "procurementId" | "totalAmountCents"
    >
  ) {
    const discrepancy =
      await tx.spotProcurementDiscrepancy.findFirst({
        where: {
          procurementId: version.procurementId,
          invalidatedAt: null
        },
        select: {
          procurementVersionId: true,
          status: true,
          actualCostCentsSnapshot: true
        }
      });
    if (!discrepancy || discrepancy.status === "pending_resolution") {
      return version.totalAmountCents;
    }
    if (discrepancy.procurementVersionId !== version.id) {
      throw new ConflictException(
        "当前收货差异与采购版本不一致，请刷新后重试"
      );
    }
    return discrepancy.actualCostCentsSnapshot;
  }

  private async nextPaymentCode(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    payments: PaymentLockRow[]
  ) {
    // Call only under the existing procurement/version lock. Deletion audits remain
    // after a draft disappears, so its business number must not be allocated again.
    const prefix = `${version.procurementCode}-V${version.versionNo}-P`;
    const current = payments.filter(payment => payment.procurementVersionId === version.id);
    const deletionAudits = await tx.auditLog.findMany({
      where: {
        action: "spot_procurement.payment.draft.delete",
        businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        metadata: { path: ["procurementId"], equals: version.procurementId }
      },
      select: { metadata: true }
    });
    const deletedCodes = deletionAudits.map(log => {
      const metadata = log.metadata;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || typeof metadata.code !== "string") {
        throw new ConflictException("付款编号审计不完整，请联系管理员核对后重试");
      }
      return metadata.code;
    });
    let highest = BigInt(current.length);
    for (const code of [...current.map(payment => payment.code), ...deletedCodes]) {
      if (!code.startsWith(prefix)) continue; // Other versions keep their own numbering.
      const suffix = code.slice(prefix.length);
      if (!/^[0-9]+$/.test(suffix)) throw new ConflictException("付款编号审计不完整，请联系管理员核对后重试");
      const sequence = BigInt(suffix);
      if (sequence > highest) highest = sequence;
    }
    return `${prefix}${String(highest + 1n).padStart(3, "0")}`;
  }

  private async createDraftFromFacts(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    existingPayments: PaymentLockRow[],
    facts: {
      settlementAmountCents: bigint;
      supplierBalanceAmountCents: bigint;
      companyPaymentAmountCents: bigint;
      paymentPath: string | null;
      paymentMethod: string | null;
      payeePartyId: string | null;
      payeeUserId: string | null;
      payeeNameSnapshot: string | null;
      payeeAccountNameSnapshot: string | null;
      payeeBankNameSnapshot: string | null;
      payeeBankAccountSnapshot: string | null;
      expectedPaymentAt: Date | null;
      paymentNote: string | null;
      supportingAttachmentFileId: string | null;
      merchantPaymentProofFileId: string | null;
      balanceOverrideReason: string | null;
      handlerUserId: string;
    },
    actorUserId: string,
    provenance?: {
      draftOrigin: string;
      sourcePaymentId: string;
    }
  ) {
    const code = await this.nextPaymentCode(tx, version, existingPayments);
    return tx.spotProcurementPayment.create({
      data: {
        projectId: version.projectId,
        procurementId: version.procurementId,
        procurementVersionId: version.id,
        code,
        status: "draft",
        settlementAmountCents: facts.settlementAmountCents,
        supplierBalanceAmountCents:
          facts.supplierBalanceAmountCents,
        companyPaymentAmountCents: facts.companyPaymentAmountCents,
        paidAmountCents: 0n,
        executedSupplierBalanceAmountCents: 0n,
        canceledAmountCents: 0n,
        canceledCompanyPaymentAmountCents: 0n,
        canceledSupplierBalanceAmountCents: 0n,
        paymentPath: facts.paymentPath,
        paymentMethod: facts.paymentMethod,
        paymentType: null,
        merchantNameSnapshot: null,
        merchantPayeeMismatchNote: null,
        payeePartyId: facts.payeePartyId,
        payeeUserId: facts.payeeUserId,
        payeeNameSnapshot: facts.payeeNameSnapshot,
        payeeAccountNameSnapshot: facts.payeeAccountNameSnapshot,
        payeeBankNameSnapshot: facts.payeeBankNameSnapshot,
        payeeBankAccountSnapshot: facts.payeeBankAccountSnapshot,
        expectedPaymentAt: facts.expectedPaymentAt,
        paymentNote: facts.paymentNote,
        supportingAttachmentFileId:
          facts.supportingAttachmentFileId,
        merchantPaymentProofFileId:
          facts.merchantPaymentProofFileId,
        balanceOverrideReason: facts.balanceOverrideReason,
        payerCompanyEntityId: null,
        payerCompanyNameSnapshot: null,
        payerUnifiedSocialCreditCodeSnapshot: null,
        approvalAmountCents: 0n,
        primaryPaymentChannelId: null,
        handlerUserId: facts.handlerUserId,
        createdByUserId: actorUserId,
        draftOrigin: provenance?.draftOrigin ?? null,
        sourcePaymentId: provenance?.sourcePaymentId ?? null
      }
    });
  }

  private cloneSubmittedPaymentToDraft(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    payments: PaymentLockRow[],
    source: PaymentLockRow,
    actorUserId: string,
    balanceAdjustment?: {
      supplierBalanceAmountCents: bigint;
      reason: string;
    },
    draftOrigin: "approval_return_clone" | "approval_withdrawal_clone" =
      "approval_return_clone"
  ) {
    const supplierBalanceAmountCents =
      balanceAdjustment?.supplierBalanceAmountCents ??
      source.supplierBalanceAmountCents;
    const companyPaymentAmountCents =
      source.settlementAmountCents - supplierBalanceAmountCents;
    const balanceOnly = companyPaymentAmountCents === 0n;
    return this.createDraftFromFacts(
      tx,
      version,
      payments,
      {
        settlementAmountCents: source.settlementAmountCents,
        supplierBalanceAmountCents,
        companyPaymentAmountCents,
        paymentPath: balanceOnly
          ? "supplier_direct"
          : source.paymentPath,
        paymentMethod: balanceOnly ? null : source.paymentMethod,
        payeePartyId: balanceOnly
          ? version.supplierPartyId
          : source.payeePartyId,
        payeeUserId: balanceOnly ? null : source.payeeUserId,
        payeeNameSnapshot: balanceOnly
          ? version.supplierNameSnapshot
          : source.payeeNameSnapshot,
        payeeAccountNameSnapshot:
          balanceOnly ? null : source.payeeAccountNameSnapshot,
        payeeBankNameSnapshot: balanceOnly
          ? null
          : source.payeeBankNameSnapshot,
        payeeBankAccountSnapshot:
          balanceOnly ? null : source.payeeBankAccountSnapshot,
        expectedPaymentAt: balanceOnly
          ? null
          : source.expectedPaymentAt,
        paymentNote: source.paymentNote,
        supportingAttachmentFileId:
          source.supportingAttachmentFileId,
        merchantPaymentProofFileId:
          balanceOnly
            ? null
            : source.merchantPaymentProofFileId,
        balanceOverrideReason:
          balanceAdjustment?.reason ??
          source.balanceOverrideReason,
        handlerUserId: source.handlerUserId
      },
      actorUserId,
      { draftOrigin, sourcePaymentId: source.id }
    );
  }

  private async cloneSubmittedRealPaymentToDraft(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    payments: PaymentLockRow[],
    source: PaymentLockRow,
    actorUserId: string
  ) {
    const [lines, channels, methods, attachments] = await Promise.all([
      tx.spotProcurementPaymentLine.findMany({
        where: { paymentId: source.id },
        orderBy: { sortOrder: "asc" }
      }),
      tx.spotProcurementPaymentChannel.findMany({
        where: { paymentId: source.id },
        orderBy: { sortOrder: "asc" }
      }),
      tx.spotProcurementPaymentMethodOption.findMany({
        where: { paymentId: source.id },
        orderBy: { sortOrder: "asc" }
      }),
      tx.spotProcurementPaymentAttachment.findMany({
        where: { paymentId: source.id },
        orderBy: { createdAt: "asc" }
      })
    ]);
    const isFlexibleV2 = source.draftOrigin === "direct_v2";
    const primaryChannels = channels.filter(
      (channel) => channel.isPrimary
    );
    if (
      !source.paymentType ||
      !source.merchantNameSnapshot ||
      !source.payeeNameSnapshot ||
      (!isFlexibleV2 && !lines.length) ||
      !channels.length ||
      !methods.length ||
      primaryChannels.length !== 1
    ) {
      throw new ConflictException(
        "付款申请冻结事实不完整，不能退回修改"
      );
    }
    const code = await this.nextPaymentCode(tx, version, payments);
    const draft = await tx.spotProcurementPayment.create({
      data: {
        projectId: version.projectId,
        procurementId: version.procurementId,
        procurementVersionId: version.id,
        actualPurchaseBatchId: null,
        draftOrigin: source.draftOrigin ?? null,
        actualLines:
          source.actualLines === undefined || source.actualLines === null
            ? Prisma.JsonNull
            : (source.actualLines as Prisma.InputJsonValue),
        code,
        status: "draft",
        settlementAmountCents: source.settlementAmountCents,
        supplierBalanceAmountCents:
          source.supplierBalanceAmountCents,
        companyPaymentAmountCents:
          source.companyPaymentAmountCents,
        paidAmountCents: 0n,
        executedSupplierBalanceAmountCents: 0n,
        canceledAmountCents: 0n,
        canceledCompanyPaymentAmountCents: 0n,
        canceledSupplierBalanceAmountCents: 0n,
        paymentPath: source.paymentPath,
        paymentMethod: source.paymentMethod,
        paymentType: source.paymentType,
        merchantNameSnapshot: source.merchantNameSnapshot,
        merchantPayeeMismatchNote:
          source.merchantPayeeMismatchNote,
        payeePartyId: source.payeePartyId,
        payeeUserId: source.payeeUserId,
        payeeNameSnapshot: source.payeeNameSnapshot,
        payeeAccountNameSnapshot:
          source.payeeAccountNameSnapshot,
        payeeBankNameSnapshot: source.payeeBankNameSnapshot,
        payeeBankAccountSnapshot:
          source.payeeBankAccountSnapshot,
        expectedPaymentAt: source.expectedPaymentAt,
        paymentNote: source.paymentNote,
        supportingAttachmentFileId: null,
        merchantPaymentProofFileId: null,
        balanceOverrideReason: null,
        payerAccountKind: source.payerAccountKind ?? null,
        payerCompanyEntityId: source.payerCompanyEntityId,
        payerCompanyNameSnapshot:
          source.payerCompanyNameSnapshot,
        payerUnifiedSocialCreditCodeSnapshot:
          source.payerUnifiedSocialCreditCodeSnapshot,
        originalDebtorCompanyId: source.originalDebtorCompanyId ?? null,
        approvalAmountCents: source.approvalAmountCents,
        primaryPaymentChannelId: null,
        handlerUserId: source.handlerUserId,
        createdByUserId: actorUserId
      }
    });
    if (lines.length) {
      await tx.spotProcurementPaymentLine.createMany({
        data: lines.map((line) => ({
          paymentId: draft.id,
          procurementVersionId: line.procurementVersionId,
          procurementLineId: line.procurementLineId,
          sortOrder: line.sortOrder,
          approvedQuantitySnapshot:
            line.approvedQuantitySnapshot,
          paymentQuantity: line.paymentQuantity,
          unitPrice: line.unitPrice,
          amountCents: line.amountCents,
          expectedInvoiceCondition:
            line.expectedInvoiceCondition,
          vatRateOptionId: line.vatRateOptionId,
          vatRateValueSnapshot: line.vatRateValueSnapshot,
          vatRateLabelSnapshot: line.vatRateLabelSnapshot
        }))
      });
    }
    const clonedChannels = await Promise.all(
      channels.map((channel) =>
        tx.spotProcurementPaymentChannel.create({
          data: {
            paymentId: draft.id,
            sortOrder: channel.sortOrder,
            channelType: channel.channelType,
            accountNameSnapshot:
              channel.accountNameSnapshot,
            accountNumberSnapshot:
              channel.accountNumberSnapshot,
            bankNameSnapshot: channel.bankNameSnapshot,
            channelNote: channel.channelNote,
            isPrimary: channel.isPrimary
          }
        })
      )
    );
    await tx.spotProcurementPaymentMethodOption.createMany({
      data: methods.map((method) => ({
        paymentId: draft.id,
        paymentMethod: method.paymentMethod,
        sortOrder: method.sortOrder
      }))
    });
    const primaryChannel = clonedChannels.find(
      (channel) => channel.isPrimary
    );
    if (!primaryChannel) {
      throw new ConflictException(
        "付款申请主收款渠道缺失，不能退回修改"
      );
    }
    const payment = await tx.spotProcurementPayment.update({
      where: { id: draft.id },
      data: {
        primaryPaymentChannelId: primaryChannel.id,
        paymentMethod: primaryChannel.channelType,
        payeeAccountNameSnapshot:
          primaryChannel.accountNameSnapshot,
        payeeBankNameSnapshot:
          primaryChannel.bankNameSnapshot,
        payeeBankAccountSnapshot:
          primaryChannel.accountNumberSnapshot
      }
    });
    return {
      payment,
      retainedOriginalAttachmentCount: attachments.length,
      clonedPaymentLineCount: lines.length,
      clonedPaymentChannelCount: channels.length,
      clonedPaymentMethodCount: methods.length
    };
  }

  private async createLegacyNextDraft(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    payments: PaymentLockRow[],
    actorUserId: string,
    provenance?: { draftOrigin: string; sourcePaymentId: string }
  ) {
    await this.requireHandler(tx, version, actorUserId);
    const occupied = this.settlementTotalForStatuses(
      payments,
      version.id,
      PLANNED_PAYMENT_STATUSES
    );
    const capacityLimit = await this.paymentCapacityLimit(tx, version);
    const remaining = capacityLimit - occupied;
    if (remaining <= 0n) {
      throw new ConflictException("当前采购已没有可新建的付款申请金额");
    }
    const suggestion = {
      availableBalanceAmountCents: "0",
      suggestedBalanceAmountCents: "0"
    };
    const payment = await this.createDraftFromFacts(
      tx,
      version,
      payments,
      {
        settlementAmountCents: remaining,
        supplierBalanceAmountCents: 0n,
        companyPaymentAmountCents: remaining,
        paymentPath: null,
        paymentMethod: null,
        payeePartyId: version.supplierPartyId,
        payeeUserId: null,
        payeeNameSnapshot: version.supplierNameSnapshot,
        payeeAccountNameSnapshot: null,
        payeeBankNameSnapshot: null,
        payeeBankAccountSnapshot: null,
        expectedPaymentAt: null,
        paymentNote: null,
        supportingAttachmentFileId: null,
        merchantPaymentProofFileId: null,
        balanceOverrideReason: null,
        handlerUserId: version.handlerUserId
      },
      actorUserId,
      provenance
    );
    return { payment, suggestion, amountCents: remaining };
  }

  private recordDraftRecreationAudit(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    version: VersionLockRow,
    sourcePaymentId: string,
    newPaymentId: string
  ) {
    return this.audit.record(tx, {
      actorUserId,
      action: "spot_procurement.payment.draft.recreate",
      businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
      businessId: newPaymentId,
      metadata: {
        procurementId: version.procurementId,
        procurementVersionId: version.id,
        sourcePaymentId,
        draftOrigin: "manual_recreate"
      }
    });
  }

  private async lockPaymentTerminationFacts(
    tx: Prisma.TransactionClient,
    paymentIds: string[]
  ) {
    const approvals = await tx.$queryRaw<Array<{ businessId: string }>>(Prisma.sql`
      SELECT "businessId"
      FROM "ApprovalInstance"
      WHERE "businessType" = ${SPOT_PROCUREMENT_BUSINESS_TYPES.payment}
        AND "businessId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const reservations = await tx.$queryRaw<PaymentReservationLockRow[]>(Prisma.sql`
      SELECT "paymentId", "amountCents", "releasedAmountCents", "status"
      FROM "SupplierBalanceReservation"
      WHERE "paymentId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const executions = await tx.$queryRaw<Array<{ paymentId: string }>>(Prisma.sql`
      SELECT "paymentId"
      FROM "SpotProcurementPaymentExecution"
      WHERE "paymentId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const invoices = await tx.$queryRaw<Array<{ paymentId: string }>>(Prisma.sql`
      SELECT "paymentId"
      FROM "SpotProcurementPaymentInvoice"
      WHERE "paymentId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const archives = await tx.$queryRaw<Array<{ paymentId: string }>>(Prisma.sql`
      SELECT "paymentId"
      FROM "SpotProcurementPaymentArchive"
      WHERE "paymentId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const archiveRecords = await tx.$queryRaw<Array<{ businessId: string }>>(Prisma.sql`
      SELECT "businessId"
      FROM "ArchiveRecord"
      WHERE "businessType" = ${SPOT_PROCUREMENT_BUSINESS_TYPES.payment}
        AND "businessId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const refunds = await tx.$queryRaw<Array<{ paymentId: string | null }>>(Prisma.sql`
      SELECT "paymentId"
      FROM "SpotProcurementRefund"
      WHERE "paymentId" IN (${Prisma.join(paymentIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    return {
      approvalBusinessIds: new Set(approvals.map((row) => row.businessId)),
      reservations,
      executionPaymentIds: new Set(executions.map((row) => row.paymentId)),
      invoicePaymentIds: new Set(invoices.map((row) => row.paymentId)),
      archivePaymentIds: new Set([
        ...archives.map((row) => row.paymentId),
        ...archiveRecords.map((row) => row.businessId)
      ]),
      refundPaymentIds: new Set(refunds.flatMap((row) => row.paymentId ? [row.paymentId] : []))
    };
  }

  private async requireLockedApproval(
    tx: Prisma.TransactionClient,
    paymentId: string
  ) {
    const rows = await tx.$queryRaw<Array<ApprovalLockRow>>(Prisma.sql`
      SELECT
        "id",
        "status",
        "currentNodeIndex",
        "frozenNodes",
        "applicantUserId"
      FROM "ApprovalInstance"
      WHERE "flowType" = 'spot_procurement.payment.approve'
        AND "businessType" = ${SPOT_PROCUREMENT_BUSINESS_TYPES.payment}
        AND "businessId" = ${paymentId}
        AND "status" = 'approval_pending'
      LIMIT 1
      FOR UPDATE
    `);
    const approval = rows[0];
    if (!approval) {
      throw new ConflictException("当前付款审批实例不存在或状态已变化");
    }
    return approval;
  }

  /** #403 批次付款并联审批：综合部主管、项目经理、财务主管、董事长/总经理同时待办。 */
  private async reviewBatchParallelPayment(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    payments: PaymentLockRow[],
    payment: PaymentLockRow,
    approval: ApprovalLockRow,
    actorUserId: string,
    actorRoles: RoleKey[],
    input: ReviewSpotProcurementPaymentDto
  ) {
    if (!isParallelApprovalRound(approval.frozenNodes)) {
      throw new ConflictException("付款审批轮次不是并联审批");
    }
    const nodes = approval.frozenNodes as Array<Record<string, unknown>>;
    const indexes = activeApprovalNodeIndexes(nodes, 0);
    let index: number | undefined;
    if (input.expectedNodeIndex !== undefined) {
      if (
        !Number.isInteger(input.expectedNodeIndex) ||
        input.expectedNodeIndex < 0 ||
        input.expectedNodeIndex >= nodes.length ||
        !indexes.includes(input.expectedNodeIndex)
      ) {
        throw new ConflictException("该审批职责已处理或坐标已变化，请刷新页面后重试");
      }
      const targetRoles = (nodes[input.expectedNodeIndex].roleKeys as RoleKey[] | undefined) ?? [];
      if (!targetRoles.some((role) => actorRoles.includes(role))) {
        throw new ForbiddenException("当前用户不是本付款并联审批节点的有效审批人");
      }
      index = input.expectedNodeIndex;
    } else {
      index = indexes.find((candidate) =>
        ((nodes[candidate].roleKeys as RoleKey[] | undefined) ?? []).some((role) =>
          actorRoles.includes(role)
        )
      );
    }
    if (index === undefined) {
      throw new ForbiddenException("当前用户不是本付款并联审批节点的有效审批人");
    }
    const approvedRoleKey = ((nodes[index].roleKeys as RoleKey[] | undefined) ?? []).find((role) =>
      actorRoles.includes(role)
    )!;
    const selfReview = await confirmApprovalSelfReview({
      applicantUserId: approval.applicantUserId,
      actorUserId,
      actorRoleKeys: actorRoles,
      approvedRoleKey,
      selfReviewReason: input.selfReviewReason,
      confirmationPassword: input.confirmationPassword,
      confirmPassword: (password) => this.auth.confirmPassword(actorUserId, password)
    });
    const comment =
      optionalText(input.comment) ??
      (input.decision === "approve" ? "同意" : null);
    if (input.decision !== "approve" && !comment) {
      throw new BadRequestException("退回付款申请时必须填写原因");
    }
    const signature =
      input.decision === "approve"
        ? await snapshotApprovalSignature(tx, actorUserId, { required: true })
        : null;
    await tx.approvalActionLog.create({
      data: await withApprovalIdentity(
        tx,
        {
          approvalInstanceId: approval.id,
          action: input.decision === "approve" ? "approve" : "return_to_applicant",
          actorUserId,
          comment,
          approvedRoleKey,
          representedUserId: actorUserId,
          metadata: {
            parallel: true,
            nodeIndex: index,
            nodeName: String(nodes[index].name ?? "批次付款并联审批"),
            ...selfReview.metadata
          },
          ...(signature
            ? {
                signatureFileIdSnapshot: signature.fileId,
                signatureSha256Snapshot: signature.sha256,
                signatureVersionIdSnapshot: signature.versionId
              }
            : {})
        },
        signature
      )
    });
    if (input.decision !== "approve") {
      await tx.approvalInstance.update({
        where: { id: approval.id },
        data: { status: "returned_to_applicant", frozenNodes: nodes as unknown as Prisma.InputJsonValue }
      });
      const updated = await tx.spotProcurementPayment.update({
        where: { id: payment.id },
        data: { status: "returned" }
      });
      const clone = await this.cloneSubmittedRealPaymentToDraft(
        tx,
        version,
        payments,
        payment,
        actorUserId
      );
      await this.recordReviewAudit(
        tx,
        actorUserId,
        payment,
        approval.id,
        input.decision,
        approvedRoleKey,
        { ...selfReview.metadata, parallel: true, newDraftPaymentId: clone.payment?.id }
      );
      await this.rejectionNotifications?.queueRejection(tx, {
        domain: "payment",
        reviewKind: "spot_procurement_payment",
        businessId: payment.id,
        recipientUserId: approval.applicantUserId,
        actorUserId,
        eventKey: `${approval.id}:return_to_applicant`
      });
      return this.paymentReadModel(updated, undefined, {
        newDraftPaymentId: clone.payment?.id
      });
    }
    nodes[index] = { ...nodes[index], approvedRoleKeys: [approvedRoleKey] };
    const remaining = activeApprovalNodeIndexes(nodes, 0);
    if (remaining.length) {
      await tx.approvalInstance.update({
        where: { id: approval.id },
        data: {
          status: "approval_pending",
          currentNodeIndex: remaining[0]!,
          frozenNodes: nodes as unknown as Prisma.InputJsonValue
        }
      });
      await this.recordReviewAudit(
        tx,
        actorUserId,
        payment,
        approval.id,
        input.decision,
        approvedRoleKey,
        { ...selfReview.metadata, parallel: true, remainingNodes: remaining.length }
      );
      return this.paymentReadModel(payment);
    }
    const now = new Date();
    await tx.approvalInstance.update({
      where: { id: approval.id },
      data: {
        status: "approved",
        currentNodeIndex: nodes.length,
        frozenNodes: nodes as unknown as Prisma.InputJsonValue
      }
    });
    const updated = await tx.spotProcurementPayment.update({
      where: { id: payment.id },
      data: { status: "approved_pending_payment", approvedAt: now }
    });
    if (payment.draftOrigin === "direct_v2") {
      await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
        tx,
        {
          projectId: payment.projectId,
          sourceType: SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
          sourceBusinessId: payment.id
        },
        actorUserId
      );
    }
    await this.recordReviewAudit(
      tx,
      actorUserId,
      payment,
      approval.id,
      input.decision,
      approvedRoleKey,
      { ...selfReview.metadata, parallel: true, completed: true }
    );
    await this.paymentNotifications?.queue(tx, updated, approval.id, actorUserId);
    return this.paymentReadModel(updated);
  }

  private approveCurrentNode(
    frozenNodes: Prisma.JsonValue,
    currentNodeIndex: number,
    approvedRoleKey: RoleKey
  ) {
    if (!Array.isArray(frozenNodes)) {
      throw new ConflictException("付款审批节点快照损坏");
    }
    const nodes = frozenNodes.map((node) => {
      if (!node || typeof node !== "object" || Array.isArray(node)) {
        throw new ConflictException("付款审批节点快照损坏");
      }
      return { ...node } as unknown as SpotProcurementApprovalNode;
    });
    const current = nodes[currentNodeIndex];
    if (!current) {
      throw new ConflictException("付款审批当前节点不存在");
    }
    current.approvedRoleKeys = [
      ...new Set([
        ...(current.approvedRoleKeys ?? []),
        approvedRoleKey
      ])
    ];
    return nodes;
  }

  private async recordReviewAudit(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    payment: PaymentLockRow,
    approvalInstanceId: string,
    decision: string,
    approvedRoleKey: RoleKey,
    extraMetadata: Record<string, Prisma.InputJsonValue> = {}
  ) {
    await this.audit.record(tx, {
      actorUserId,
      action: `spot_procurement.payment.approval.${decision}`,
      businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
      businessId: payment.id,
      metadata: {
        approvalInstanceId,
        procurementId: payment.procurementId,
        procurementVersionId: payment.procurementVersionId,
        reviewRoleKey: approvedRoleKey,
        ...extraMetadata
      }
    });
  }

  private paymentSnapshot(payment: PreparedPayment) {
    const bankAccount = auditBankAccountFacts(
      payment.payeeBankAccountSnapshot
    );
    return {
      settlementAmountCents:
        payment.settlementAmountCents.toString(),
      supplierBalanceAmountCents:
        payment.supplierBalanceAmountCents.toString(),
      companyPaymentAmountCents:
        payment.companyPaymentAmountCents.toString(),
      paymentPath: payment.paymentPath,
      paymentMethod: payment.paymentMethod,
      payeePartyId: payment.payeePartyId,
      payeeUserId: payment.payeeUserId,
      payeeNameSnapshot: payment.payeeNameSnapshot,
      payeeAccountNameSnapshot:
        payment.payeeAccountNameSnapshot,
      payeeBankNameSnapshot: payment.payeeBankNameSnapshot,
      ...bankAccount,
      expectedPaymentAt:
        payment.expectedPaymentAt?.toISOString() ?? null,
      paymentNote: payment.paymentNote,
      supportingAttachmentFileId:
        payment.supportingAttachmentFileId,
      merchantPaymentProofFileId:
        payment.merchantPaymentProofFileId,
      balanceOverrideReason: payment.balanceOverrideReason
    };
  }

  private updateRealFormDraft(
    paymentId: string,
    actorUserId: string,
    input: UpdateSpotProcurementPaymentDraftDto
  ) {
    return this.runWrite(() =>
      this.runSerializable(async (tx) => {
        const hasLinkCheck =
          typeof (tx as { expenseClaimProcurementLink?: { findFirst?: unknown } }).expenseClaimProcurementLink?.findFirst === "function";
        const prePayment = hasLinkCheck
          ? await tx.spotProcurementPayment.findUnique({
              where: { id: paymentId },
              select: { procurementId: true }
            })
          : null;
        if (prePayment?.procurementId) {
          await lockProcurementsInCanonicalOrder(tx, "spot_material", [prePayment.procurementId]);
        }
        const payment = await tx.spotProcurementPayment.findUnique({
          where: { id: paymentId }
        });
        if (!payment) throw new NotFoundException("零星材料付款申请不存在");
        this.pilot.assertEnabled(payment.projectId);
        if (prePayment && prePayment.procurementId !== payment.procurementId) {
          throw new ConflictException("付款单关联的零星采购申请已变化，请刷新后重试");
        }
        if (payment.status !== "draft") {
          throw new ConflictException("当前付款申请不是可编辑草稿");
        }
        const isFlexibleV2 = payment.draftOrigin === "direct_v2";
        const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, payment.projectId);
        if (payment.handlerUserId !== actorUserId) {
          if (!isFlexibleV2 || (!actorRoles.includes("material_director") && !actorRoles.includes("material_staff"))) {
            const ownerProcurement =
              payment.draftOrigin === "direct_v2"
                ? await tx.spotProcurement.findUnique({
                    where: { id: payment.procurementId },
                    select: { applicantUserId: true, handlerUserId: true }
                  })
                : null;
            const isProcurementOwner =
              ownerProcurement?.applicantUserId === actorUserId ||
              ownerProcurement?.handlerUserId === actorUserId;
            if (!isProcurementOwner) {
              throw new ForbiddenException("只有采购经办人可以编辑付款申请");
            }
          }
        }
        const [procurement, version, procurementLines] = await Promise.all([
          tx.spotProcurement.findUnique({ where: { id: payment.procurementId } }),
          tx.spotProcurementVersion.findUnique({
            where: { id: payment.procurementVersionId }
          }),
          tx.spotProcurementLine.findMany({
            where: { versionId: payment.procurementVersionId },
            orderBy: { sortOrder: "asc" }
          })
        ]);
        if (
          !procurement ||
          !version ||
          procurement.currentVersionId !== version.id ||
          version.status !== "approved" ||
          procurement.status !== "approved_in_progress"
        ) {
          throw new ConflictException("付款申请关联的采购批准版本已变化，请刷新后重试");
        }
        if (isFlexibleV2 && !input.paymentLines?.length) {
          const paymentType = input.paymentType ?? (payment.paymentType as "company_direct" | "handler_reimbursement" | null);
          if (input.paymentType === "handler_reimbursement" && payment.paymentType !== "handler_reimbursement") {
            throw new BadRequestException("零采直接付款仅支持直接付款给商家；经办人垫付或使用备用金请走员工垫付报销");
          }
          if (!paymentType || !input.channels?.length || !input.paymentMethods?.length) {
            throw new BadRequestException("请完整填写付款类型、商家、收款渠道和拟付款方式");
          }
          const merchantName = requiredText(input.merchantName ?? payment.merchantNameSnapshot ?? "", "请填写实际商户名称");
          const actor = await tx.user.findUnique({
            where: { id: actorUserId },
            select: { id: true, name: true, isActive: true }
          });
          if (!actor?.isActive) throw new ConflictException("当前经办人不存在或已停用");
          const payeeName =
            paymentType === "handler_reimbursement"
              ? optionalText(input.payeeName) ?? payment.payeeNameSnapshot ?? actor.name
              : requiredText(input.payeeName ?? payment.payeeNameSnapshot ?? "", "请填写收款对象");
          const merchantPayeeMismatchNote =
            paymentType === "handler_reimbursement"
              ? optionalText(input.merchantPayeeMismatchNote) ?? "经办人垫付后报回"
              : merchantName === payeeName
                ? null
                : requiredText(
                    input.merchantPayeeMismatchNote ?? payment.merchantPayeeMismatchNote ?? "",
                    "实际商户与收款对象不一致时必须填写说明"
                  );
          const approvalAmountCents = input.requestedAmountCents
            ? parsePositiveExecutionAmount(input.requestedAmountCents)
            : payment.approvalAmountCents;
          if (approvalAmountCents <= 0n) {
            throw new BadRequestException("付款申请金额必须大于 0");
          }
          if (new Set(input.paymentMethods).size !== input.paymentMethods.length) {
            throw new BadRequestException("拟付款方式不能重复");
          }
          if (input.channels.filter((channel) => channel.isPrimary).length !== 1) {
            throw new BadRequestException("必须且只能选择一个主收款渠道");
          }
          const existingBankAccount =
            payment.paymentMethod === "bank_transfer"
              ? optionalText(payment.payeeBankAccountSnapshot)
              : null;
          const channels = input.channels.map((channel) =>
            this.normalizeRealFormChannel(
              channel.channelType === "bank_transfer" &&
                !optionalText(channel.accountNumber) &&
                existingBankAccount
                ? { ...channel, accountNumber: existingBankAccount }
                : channel
            )
          );
          const primary = channels.find((channel) => channel.isPrimary);
          if (!primary || !input.paymentMethods.includes(primary.channelType)) {
            throw new BadRequestException("主收款渠道必须属于已选择的拟付款方式");
          }
          const attachments = await this.validateRealFormAttachments(
            tx,
            input.attachments ?? [],
            actorUserId
          );
          const nextActualLines =
            input.actualLines !== undefined
              ? normalizeDirectActualLines(input.actualLines)
              : undefined;
          let payerPatch: Record<string, unknown> = {};
          if (input.payerAccountKind !== undefined) {
            if (input.payerAccountKind === "company") {
              const companyId = requiredText(input.payerCompanyEntityId, "请选择付款主体公司");
              const company = await tx.companyEntity.findFirst({
                where: { id: companyId, isActive: true },
                select: { id: true, name: true, unifiedSocialCreditCode: true }
              });
              if (!company) throw new BadRequestException("所选付款主体公司不存在或已停用");
              payerPatch = {
                payerAccountKind: "company",
                payerCompanyEntityId: company.id,
                payerCompanyNameSnapshot: company.name,
                payerUnifiedSocialCreditCodeSnapshot: company.unifiedSocialCreditCode ?? null
              };
            } else {
              payerPatch = {
                payerAccountKind: input.payerAccountKind,
                payerCompanyEntityId: null,
                payerCompanyNameSnapshot: input.payerAccountKind === "public_cash" ? "公共现金" : "待付款时确定",
                payerUnifiedSocialCreditCodeSnapshot: null
              };
            }
          }
          if (payment.primaryPaymentChannelId) {
            await tx.spotProcurementPayment.update({
              where: { id: payment.id },
              data: { primaryPaymentChannelId: null }
            });
          }
          await tx.spotProcurementPaymentChannel.deleteMany({ where: { paymentId: payment.id } });
          await tx.spotProcurementPaymentMethodOption.deleteMany({ where: { paymentId: payment.id } });
          if (input.attachments !== undefined) {
            await tx.spotProcurementPaymentAttachment.deleteMany({ where: { paymentId: payment.id } });
            if (attachments.length) {
              await tx.spotProcurementPaymentAttachment.createMany({
                data: attachments.map((attachment) => ({
                  paymentId: payment.id,
                  fileId: attachment.fileId,
                  category: attachment.category,
                  uploadedByUserId: actorUserId
                }))
              });
            }
          }
          const createdChannels = await Promise.all(
            channels.map((channel, index) =>
              tx.spotProcurementPaymentChannel.create({
                data: {
                  paymentId: payment.id,
                  sortOrder: index + 1,
                  channelType: channel.channelType,
                  accountNameSnapshot: channel.accountName,
                  accountNumberSnapshot: channel.accountNumber,
                  bankNameSnapshot: channel.bankName,
                  channelNote: channel.note,
                  isPrimary: channel.isPrimary
                }
              })
            )
          );
          await tx.spotProcurementPaymentMethodOption.createMany({
            data: input.paymentMethods.map((paymentMethod, index) => ({
              paymentId: payment.id,
              paymentMethod,
              sortOrder: index + 1
            }))
          });
          const primaryRow = createdChannels.find((channel) => channel.isPrimary);
          const updated = await tx.spotProcurementPayment.update({
            where: { id: payment.id },
            data: {
              settlementAmountCents: approvalAmountCents,
              supplierBalanceAmountCents: 0n,
              companyPaymentAmountCents: approvalAmountCents,
              approvalAmountCents,
              paymentPath:
                paymentType === "company_direct"
                  ? "supplier_direct"
                  : "handler_reimbursement",
              paymentMethod: primaryRow?.channelType ?? null,
              paymentType,
              merchantNameSnapshot: merchantName,
              merchantPayeeMismatchNote,
              payeePartyId: null,
              payeeUserId: paymentType === "handler_reimbursement" ? actorUserId : null,
              payeeNameSnapshot: payeeName,
              payeeAccountNameSnapshot: primaryRow?.accountNameSnapshot ?? null,
              payeeBankNameSnapshot: primaryRow?.bankNameSnapshot ?? null,
              payeeBankAccountSnapshot: primaryRow?.accountNumberSnapshot ?? null,
              primaryPaymentChannelId: primaryRow?.id ?? null,
              ...(input.paymentNote !== undefined ? { paymentNote: optionalText(input.paymentNote) } : {}),
              ...(nextActualLines !== undefined ? { actualLines: nextActualLines as Prisma.InputJsonValue } : {}),
              ...payerPatch
            }
          });
          await this.audit.record(tx, {
            actorUserId,
            action: "spot_procurement.payment.real_form_draft.update",
            businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
            businessId: payment.id,
            metadata: {
              procurementId: payment.procurementId,
              procurementVersionId: payment.procurementVersionId,
              draftOrigin: payment.draftOrigin ?? "direct_v2",
              merchantName,
              paymentType,
              payeeName,
              approvalAmountCents: approvalAmountCents.toString(),
              channelCount: createdChannels.length
            }
          });
          return this.paymentReadModel(updated);
        }
        const prepared = await this.prepareRealFormPayment(
          tx,
          payment,
          procurementLines,
          actorUserId,
          input
        );
        await tx.spotProcurementPaymentLine.deleteMany({
          where: { paymentId: payment.id }
        });
        if (payment.primaryPaymentChannelId) {
          await tx.spotProcurementPayment.update({
            where: { id: payment.id },
            data: { primaryPaymentChannelId: null }
          });
        }
        await tx.spotProcurementPaymentChannel.deleteMany({
          where: { paymentId: payment.id }
        });
        await tx.spotProcurementPaymentMethodOption.deleteMany({
          where: { paymentId: payment.id }
        });
        await tx.spotProcurementPaymentAttachment.deleteMany({
          where: { paymentId: payment.id }
        });
        await tx.spotProcurementPaymentLine.createMany({
          data: prepared.lines.map((line, index) => ({
            paymentId: payment.id,
            procurementVersionId: payment.procurementVersionId,
            procurementLineId: line.procurementLineId,
            sortOrder: index + 1,
            approvedQuantitySnapshot: line.approvedQuantity,
            paymentQuantity: line.paymentQuantity,
            unitPrice: line.unitPrice,
            amountCents: line.amountCents,
            expectedInvoiceCondition: line.expectedInvoiceCondition,
            vatRateOptionId: line.vatRateOptionId,
            vatRateValueSnapshot: line.vatRateValueSnapshot,
            vatRateLabelSnapshot: line.vatRateLabelSnapshot
          }))
        });
        const channels = await Promise.all(
          prepared.channels.map((channel, index) =>
            tx.spotProcurementPaymentChannel.create({
              data: {
                paymentId: payment.id,
                sortOrder: index + 1,
                channelType: channel.channelType,
                accountNameSnapshot: channel.accountName,
                accountNumberSnapshot: channel.accountNumber,
                bankNameSnapshot: channel.bankName,
                channelNote: channel.note,
                isPrimary: channel.isPrimary
              }
            })
          )
        );
        await tx.spotProcurementPaymentMethodOption.createMany({
          data: prepared.paymentMethods.map((paymentMethod, index) => ({
            paymentId: payment.id,
            paymentMethod,
            sortOrder: index + 1
          }))
        });
        if (prepared.attachments.length) {
          await tx.spotProcurementPaymentAttachment.createMany({
            data: prepared.attachments.map((attachment) => ({
              paymentId: payment.id,
              fileId: attachment.fileId,
              category: attachment.category,
              uploadedByUserId: actorUserId
            }))
          });
        }
        const primaryChannel = channels.find((channel) => channel.isPrimary);
        const updated = await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: {
            settlementAmountCents: prepared.approvalAmountCents,
            supplierBalanceAmountCents: 0n,
            companyPaymentAmountCents: prepared.approvalAmountCents,
            paymentPath:
              prepared.paymentType === "company_direct"
                ? "supplier_direct"
                : "handler_reimbursement",
            paymentMethod: primaryChannel?.channelType ?? null,
            paymentType: prepared.paymentType,
            merchantNameSnapshot: prepared.merchantName,
            merchantPayeeMismatchNote: prepared.merchantPayeeMismatchNote,
            payeePartyId: null,
            payeeUserId:
              prepared.paymentType === "handler_reimbursement"
                ? actorUserId
                : null,
            payeeNameSnapshot: prepared.payeeName,
            payeeAccountNameSnapshot:
              primaryChannel?.accountNameSnapshot ?? null,
            payeeBankNameSnapshot: primaryChannel?.bankNameSnapshot ?? null,
            payeeBankAccountSnapshot:
              primaryChannel?.accountNumberSnapshot ?? null,
            approvalAmountCents: prepared.approvalAmountCents,
            primaryPaymentChannelId: primaryChannel?.id ?? null,
            paymentNote: null,
            supportingAttachmentFileId: null,
            merchantPaymentProofFileId: null,
            balanceOverrideReason: null
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.real_form_draft.update",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            procurementId: payment.procurementId,
            procurementVersionId: payment.procurementVersionId,
            merchantName: prepared.merchantName,
            paymentType: prepared.paymentType,
            payeeName: prepared.payeeName,
            approvalAmountCents: prepared.approvalAmountCents.toString(),
            lineCount: prepared.lines.length,
            channelCount: prepared.channels.length,
            attachmentCount: prepared.attachments.length
          }
        });
        return this.paymentReadModel(updated);
      })
    );
  }

  private submitRealForm(paymentId: string, actorUserId: string) {
    return this.runWrite(async () => {
      const result = await this.runSerializable(async (tx) => {
        const version = await this.requireLockedVersionForPayment(tx, paymentId);
        this.pilot.assertEnabled(version.projectId);
        if (version.rootStatus !== "approved_in_progress") {
          throw new ConflictException("付款申请关联的采购单已完成，不能再提交付款审批");
        }
        const payment = await tx.spotProcurementPayment.findUnique({
          where: { id: paymentId }
        });
        if (!payment) throw new NotFoundException("零星材料付款申请不存在");
        if (payment.status !== "draft") {
          throw new ConflictException("当前付款申请不是可提交草稿");
        }
        const directV2 = payment.draftOrigin === "direct_v2";
        const flexibleV2 = directV2;
        const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, payment.projectId);
        if (payment.handlerUserId !== actorUserId) {
          if (!flexibleV2 || (!actorRoles.includes("material_director") && !actorRoles.includes("material_staff"))) {
            const ownerProcurement = directV2
              ? await tx.spotProcurement.findUnique({
                  where: { id: payment.procurementId },
                  select: { applicantUserId: true, handlerUserId: true }
                })
              : null;
            const isProcurementOwner =
              ownerProcurement?.applicantUserId === actorUserId ||
              ownerProcurement?.handlerUserId === actorUserId;
            if (!isProcurementOwner) {
              throw new ForbiddenException("只有采购经办人可以提交付款申请");
            }
          }
        }
        const [lines, procurementLines, channels, methods, siblingPayments] = await Promise.all([
          tx.spotProcurementPaymentLine.findMany({
            where: { paymentId: payment.id },
            orderBy: { sortOrder: "asc" }
          }),
          tx.spotProcurementLine.findMany({
            where: { versionId: payment.procurementVersionId },
            orderBy: { sortOrder: "asc" },
            select: { id: true, quantity: true }
          }),
          tx.spotProcurementPaymentChannel.findMany({
            where: { paymentId: payment.id },
            orderBy: { sortOrder: "asc" }
          }),
          tx.spotProcurementPaymentMethodOption.findMany({
            where: { paymentId: payment.id },
            orderBy: { sortOrder: "asc" }
          }),
          tx.spotProcurementPayment.findMany({
            where: {
              procurementVersionId: payment.procurementVersionId,
              id: { not: payment.id },
              status: { in: [...ACTIVE_CAPACITY_STATUSES] }
            },
            select: { id: true }
          })
        ]);
        if (
          !payment.paymentType ||
          !payment.merchantNameSnapshot ||
          !payment.payeeNameSnapshot ||
          (!flexibleV2 && !lines.length) ||
          !channels.length ||
          !methods.length ||
          channels.filter((channel) => channel.isPrimary).length !== 1
        ) {
          throw new BadRequestException("请完整填写付款商户、明细、收款对象、收款渠道和拟付款方式后再提交");
        }
        if (flexibleV2) {
          if (payment.approvalAmountCents <= 0n) {
            throw new ConflictException("付款申请金额必须大于 0，请刷新后重试");
          }
        } else {
          if (siblingPayments.length) {
            throw new ConflictException("同一材料申请已有活动付款，不能拆分或重复提交");
          }
          this.assertCompleteRealFormMaterialScope(procurementLines, lines);
          const total = lines.reduce((sum, line) => sum + line.amountCents, 0n);
          if (total <= 0n || total !== payment.approvalAmountCents) {
            throw new ConflictException("付款申请金额与付款明细不一致，请刷新后重试");
          }
        }
        const approvalNodes = flexibleV2 ? batchPaymentApprovalNodes() : paymentApprovalNodes();
        await assertProjectApprovalNodesConfigured(tx, payment.projectId, approvalNodes, payment.handlerUserId);
        const now = new Date();
        const approval = await tx.approvalInstance.create({
          data: {
            flowType: "spot_procurement.payment.approve",
            businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
            businessId: payment.id,
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: approvalNodes as unknown as Prisma.InputJsonValue,
            applicantUserId: payment.handlerUserId
          }
        });
        const updated = await tx.spotProcurementPayment.update({
          where: { id: payment.id },
          data: {
            status: "approval_pending",
            submittedAt: now,
            submittedVersionNo: version.versionNo,
            factsFrozenAt: now
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.approval.submit",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            approvalInstanceId: approval.id,
            procurementId: payment.procurementId,
            procurementVersionId: payment.procurementVersionId,
            approvalAmountCents: payment.approvalAmountCents.toString(),
            payerCompanyEntityId:
              payment.payerCompanyEntityId
          }
        });
        return this.paymentReadModel(updated);
      });
      await this.approvalForms.tryRefreshLatestForBusiness(
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        paymentId,
        actorUserId,
        "approval.submit"
      );
      return result;
    });
  }

  private async prepareRealFormPayment(
    tx: Prisma.TransactionClient,
    payment: { handlerUserId: string },
    procurementLines: Array<{
      id: string;
      quantity: Prisma.Decimal | null;
    }>,
    actorUserId: string,
    input: UpdateSpotProcurementPaymentDraftDto
  ) {
    if (
      !input.paymentType ||
      !input.merchantName ||
      !input.paymentLines ||
      !input.channels ||
      !input.paymentMethods
    ) {
      throw new BadRequestException("请完整填写付款商户、明细、收款对象、收款渠道和拟付款方式");
    }
    const merchantName = requiredText(input.merchantName, "请填写实际商户名称");
    const handler = await tx.user.findUnique({
      where: { id: payment.handlerUserId },
      select: { id: true, name: true, isActive: true }
    });
    if (!handler?.isActive) throw new ConflictException("采购经办人不存在或已停用");
    const payeeName =
      input.paymentType === "handler_reimbursement"
        ? handler.name
        : requiredText(input.payeeName, "请填写收款对象");
    const merchantPayeeMismatchNote =
      input.paymentType === "handler_reimbursement"
        ? "经办人垫付后报回"
        : merchantName === payeeName
          ? null
          : requiredText(
              input.merchantPayeeMismatchNote,
              "实际商户与收款对象不一致时必须填写说明"
            );
    const lineById = new Map(procurementLines.map((line) => [line.id, line]));
    if (new Set(input.paymentLines.map((line) => line.procurementLineId)).size !== input.paymentLines.length) {
      throw new BadRequestException("同一付款申请不能重复引用采购材料明细");
    }
    const lines = input.paymentLines.map((line) => {
      const source = lineById.get(line.procurementLineId);
      if (!source) throw new BadRequestException("付款材料明细必须引用当前采购批准材料");
      const calculated = calculateSpotProcurementLine({
        quantity: line.paymentQuantity,
        unitPrice: line.unitPrice
      });
      const paymentQuantity = new Prisma.Decimal(line.paymentQuantity);
      if (source.quantity === null) throw new ConflictException("申请数量待确定，请先按实际采购流程办理");
      if (paymentQuantity.greaterThan(source.quantity)) {
        throw new BadRequestException("付款材料数量不能超过采购批准数量");
      }
      const vatRate =
        line.expectedInvoiceCondition === "no_invoice"
          ? null
          : normalizeVatRatePercent(line.vatRatePercent);
      return {
        procurementLineId: source.id,
        approvedQuantity: source.quantity,
        paymentQuantity,
        unitPrice: new Prisma.Decimal(line.unitPrice),
        amountCents: calculated.amountCents,
        expectedInvoiceCondition: line.expectedInvoiceCondition,
        vatRateOptionId: null,
        vatRateValueSnapshot: vatRate?.value ?? null,
        vatRateLabelSnapshot: vatRate?.label ?? null
      };
    });
    this.assertCompleteRealFormMaterialScope(procurementLines, lines);
    const approvalAmountCents = lines.reduce((sum, line) => sum + line.amountCents, 0n);
    if (approvalAmountCents <= 0n) throw new BadRequestException("付款申请金额必须大于 0");
    if (new Set(input.paymentMethods).size !== input.paymentMethods.length) {
      throw new BadRequestException("拟付款方式不能重复");
    }
    if (input.channels.filter((channel) => channel.isPrimary).length !== 1) {
      throw new BadRequestException("必须且只能选择一个主收款渠道");
    }
    const channels = input.channels.map((channel) => this.normalizeRealFormChannel(channel));
    const primary = channels.find((channel) => channel.isPrimary);
    if (!primary || !input.paymentMethods.includes(primary.channelType)) {
      throw new BadRequestException("主收款渠道必须属于已选择的拟付款方式");
    }
    const attachments = await this.validateRealFormAttachments(
      tx,
      input.attachments ?? [],
      actorUserId
    );
    return {
      paymentType: input.paymentType,
      merchantName,
      payeeName,
      merchantPayeeMismatchNote,
      lines,
      channels,
      paymentMethods: input.paymentMethods,
      attachments,
      approvalAmountCents
    };
  }

  private assertCompleteRealFormMaterialScope(
    procurementLines: Array<{ id: string; quantity: Prisma.Decimal | null }>,
    paymentLines: Array<{
      procurementLineId: string;
      paymentQuantity: Prisma.Decimal;
    }>
  ) {
    if (procurementLines.length !== paymentLines.length) {
      throw new BadRequestException(
        "零星材料付款必须完整覆盖本申请全部批准材料和数量"
      );
    }
    const paymentLineBySource = new Map(
      paymentLines.map((line) => [line.procurementLineId, line])
    );
    if (
      procurementLines.some((source) => {
        const paymentLine = paymentLineBySource.get(source.id);
        return !paymentLine || source.quantity === null || !paymentLine.paymentQuantity.equals(source.quantity);
      })
    ) {
      throw new BadRequestException(
        "零星材料付款必须完整覆盖本申请全部批准材料和数量"
      );
    }
  }

  private normalizeRealFormChannel(channel: SpotProcurementPaymentChannelDto) {
    const accountName = optionalText(channel.accountName);
    const accountNumber = optionalText(channel.accountNumber);
    const bankName = optionalText(channel.bankName);
    if (channel.channelType === "bank_transfer" && (!accountName || !accountNumber || !bankName)) {
      throw new BadRequestException("银行收款渠道必须填写账户名称、账号和开户银行");
    }
    return {
      channelType: channel.channelType,
      accountName,
      accountNumber,
      bankName,
      note: optionalText(channel.note),
      isPrimary: channel.isPrimary
    };
  }

  private async validateRealFormAttachments(
    tx: Prisma.TransactionClient,
    attachments: SpotProcurementPaymentAttachmentDto[],
    actorUserId: string
  ) {
    const fileIds = attachments.map((attachment) => attachment.fileId);
    if (new Set(fileIds).size !== fileIds.length) {
      throw new BadRequestException("同一付款申请不能重复引用同一付款依据");
    }
    if (!fileIds.length) return [];
    const files = await tx.fileObject.findMany({
      where: { id: { in: fileIds } },
      select: { id: true, storageStatus: true, uploadedByUserId: true }
    });
    if (files.length !== fileIds.length || files.some((file) => file.storageStatus !== "active")) {
      throw new BadRequestException("付款依据不存在或已失效，请重新上传");
    }
    if (files.some((file) => file.uploadedByUserId !== actorUserId)) {
      throw new ForbiddenException("付款依据必须由采购经办人本人上传");
    }
    return attachments.map((attachment) => ({
      fileId: attachment.fileId,
      category: attachment.category
    }));
  }

  private paymentReadModel(
    payment: {
      id: string;
      code: string;
      status: string;
      projectId: string;
      procurementId: string;
      procurementVersionId: string;
      settlementAmountCents: bigint;
      supplierBalanceAmountCents: bigint;
      companyPaymentAmountCents: bigint;
      paidAmountCents?: bigint;
      executedSupplierBalanceAmountCents?: bigint;
      handlerUserId: string;
      paymentPath?: string | null;
      payeePartyId?: string | null;
      payeeUserId?: string | null;
      payeeNameSnapshot?: string | null;
      balanceOverrideReason?: string | null;
      invalidatedAt?: Date | null;
      invalidatedByUserId?: string | null;
      invalidatedReason?: string | null;
      updatedAt?: Date;
    },
    suggestion?: {
      availableBalanceAmountCents: string;
      suggestedBalanceAmountCents: string;
    },
    extra: Record<string, string> = {}
  ) {
    return {
      id: payment.id,
      code: payment.code,
      status: payment.status,
      projectId: payment.projectId,
      procurementId: payment.procurementId,
      procurementVersionId: payment.procurementVersionId,
      settlementAmountCents:
        payment.settlementAmountCents.toString(),
      supplierBalanceAmountCents:
        payment.supplierBalanceAmountCents.toString(),
      companyPaymentAmountCents:
        payment.companyPaymentAmountCents.toString(),
      paidAmountCents: (payment.paidAmountCents ?? 0n).toString(),
      executedSupplierBalanceAmountCents: (
        payment.executedSupplierBalanceAmountCents ?? 0n
      ).toString(),
      handlerUserId: payment.handlerUserId,
      paymentPath: payment.paymentPath ?? null,
      payeePartyId: payment.payeePartyId ?? null,
      payeeUserId: payment.payeeUserId ?? null,
      payeeNameSnapshot: payment.payeeNameSnapshot ?? "",
      balanceOverrideReason:
        payment.balanceOverrideReason ?? null,
      invalidatedAt: payment.invalidatedAt?.toISOString() ?? null,
      invalidatedByUserId: payment.invalidatedByUserId ?? null,
      invalidatedReason: payment.invalidatedReason ?? null,
      updatedAt: payment.updatedAt?.toISOString() ?? null,
      ...(suggestion ?? {}),
      ...extra
    };
  }

  private async loadActorRoleKeys(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<RoleKey[]> {
    const scopes = await this.loadActorRoleScopes(
      tx,
      actorUserId,
      projectId
    );
    if (scopes.isSuperAdmin) {
      throw new ForbiddenException("技术管理员不能办理零星采购付款业务");
    }
    return scopes.effectiveRoleKeys;
  }

  private async loadActorRoleScopes(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<{
    globalRoleKeys: RoleKey[];
    effectiveRoleKeys: RoleKey[];
    projectRoleKeys: RoleKey[];
    isSuperAdmin: boolean;
  }> {
    const [globalPositions, projectPositions, memberPositions] =
      await Promise.all([
        tx.userPosition.findMany({
          where: { userId: actorUserId, projectId: null },
          select: { positionId: true }
        }),
        tx.userPosition.findMany({
          where: { userId: actorUserId, projectId },
          select: { positionId: true }
        }),
        tx.projectMember.findMany({
          where: { userId: actorUserId, projectId },
          select: { positionKey: true }
        })
      ]);
    const safeGlobalPositions = Array.isArray(globalPositions) ? globalPositions : [];
    const safeProjectPositions = Array.isArray(projectPositions) ? projectPositions : [];
    const safeMemberPositions = Array.isArray(memberPositions) ? memberPositions : [];
    const positionIds = [
      ...new Set(
        [...safeGlobalPositions, ...safeProjectPositions].map(
          (position) => position.positionId
        )
      )
    ];
    const rawPositions = positionIds.length
      ? await tx.position.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true }
        })
      : [];
    const positions = Array.isArray(rawPositions) ? rawPositions : [];
    const roleKeyByPositionId = new Map(
      positions.map((position) => [
        position.id,
        position.key as RoleKey
      ])
    );
    const globalRoleKeys = safeGlobalPositions.flatMap((position) => {
      const roleKey = roleKeyByPositionId.get(position.positionId);
      return roleKey ? [roleKey] : [];
    });
    const projectRoleKeys = [
      ...safeProjectPositions.flatMap((position) => {
        const roleKey = roleKeyByPositionId.get(position.positionId);
        return roleKey ? [roleKey] : [];
      }),
      ...safeMemberPositions.map(
        (position) => position.positionKey as RoleKey
      )
    ];
    const isSuperAdmin =
      globalRoleKeys.includes("super_admin") ||
      projectRoleKeys.includes("super_admin");
    return {
      globalRoleKeys: isSuperAdmin ? [] : globalRoleKeys,
      effectiveRoleKeys: isSuperAdmin
        ? []
        : resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys),
      projectRoleKeys: isSuperAdmin ? [] : [...new Set(projectRoleKeys)],
      isSuperAdmin
    };
  }

  private async requireActiveUser(
    tx: Prisma.TransactionClient,
    userId: string,
    message: string
  ) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, isActive: true }
    });
    if (!user?.isActive) {
      throw new BadRequestException(message);
    }
  }

  private requireAnyRole(
    roles: readonly RoleKey[],
    allowed: ReadonlySet<RoleKey>,
    message: string
  ) {
    if (!roles.some((role) => allowed.has(role))) {
      throw new ForbiddenException(message);
    }
  }

  private runSerializable<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>
  ) {
    return this.prisma.$transaction(operation, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  private async runWrite<T>(
    operation: () => Promise<T>
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = prismaErrorCode(error);
      if (code === "P2034" || isPostgresSerializationFailure(error)) {
        throw new ConflictException(
          "付款或供应商余额已变化，请刷新后重试"
        );
      }
      if (
        code === "P2002" ||
        code === "P2003" ||
        code === "P2025"
      ) {
        throw new ConflictException(
          "零星采购付款数据已变化，请刷新后重试"
        );
      }
      throw error;
    }
  }

  private async runPayerWriteWithRetry<T>(
    operation: () => Promise<T>
  ): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof HttpException) throw error;
        const code = prismaErrorCode(error);
        if (isPostgresSerializationFailure(error)) {
          throw new ConflictException(PAYER_TASK_COMPLETED_ERROR);
        }
        if (code === "P2034") {
          if (attempt === 0) continue;
          throw new ConflictException(PAYER_TASK_COMPLETED_ERROR);
        }
        if (
          code === "P2002" ||
          code === "P2003" ||
          code === "P2025"
        ) {
          throw new ConflictException(
            "零星采购付款数据已变化，请刷新后重试"
          );
        }
        throw error;
      }
    }
    throw new ConflictException(PAYER_TASK_COMPLETED_ERROR);
  }
}

function parseMoney(input: string | undefined, fallback: bigint) {
  if (input === undefined) return fallback;
  if (!/^(0|[1-9]\d*)$/u.test(input)) {
    throw new BadRequestException("付款金额格式不正确");
  }
  const value = BigInt(input);
  if (!isWithinPostgresBigIntRange(value)) {
    throw new BadRequestException("付款金额超出系统可保存范围");
  }
  return value;
}

function mergedText(
  input: string | null | undefined,
  fallback: string | null
) {
  if (input === undefined) return fallback;
  if (input === null) return null;
  const value = input.trim();
  return value || null;
}

function optionalText(value: string | null | undefined) {
  const text = value?.trim();
  return text || null;
}

function normalizeVatRatePercent(value: string | null | undefined) {
  const normalized = requiredText(value, "有票明细必须填写税率");
  if (!VAT_RATE_PERCENT.test(normalized)) {
    throw new BadRequestException("税率必须是 0 到 100、最多 2 位小数的数字");
  }
  const decimal = new Prisma.Decimal(normalized);
  return { value: decimal, label: `${decimal.toString()}%` };
}

function requiredText(value: string | null | undefined, message: string) {
  const text = value?.trim() ?? "";
  if (!text) throw new BadRequestException(message);
  return text;
}

function isRealPaymentForm(
  payment: Pick<PaymentLockRow, "paymentType" | "status">,
  version?: { totalAmountCents: bigint | null }
) {
  if (payment.paymentType) return true;

  return (
    payment.status === "draft" &&
    version !== undefined &&
    version.totalAmountCents === null
  );
}

function hasRealFormPaymentFacts(input: UpdateSpotProcurementPaymentDraftDto) {
  return (
    input.paymentType !== undefined ||
    input.merchantName !== undefined ||
    input.payeeName !== undefined ||
    input.paymentLines !== undefined ||
    input.actualLines !== undefined ||
    input.requestedAmountCents !== undefined ||
    input.payerAccountKind !== undefined ||
    input.channels !== undefined ||
    input.paymentMethods !== undefined ||
    input.attachments !== undefined
  );
}

function normalizeDirectActualLines(
  lines?: Array<{
    materialName: string;
    specification?: string | null;
    unit?: string | null;
    quantity?: string | null;
    unitPrice?: string | null;
    amountCents?: string | null;
    note?: string | null;
  }>
) {
  if (!lines?.length) return [];
  return lines
    .map((line, index) => ({
      sortOrder: index + 1,
      materialName: requiredText(line.materialName, `第 ${index + 1} 行采购材料名称不能为空`),
      specification: optionalText(line.specification),
      unit: optionalText(line.unit),
      quantity: optionalText(line.quantity),
      unitPrice: optionalText(line.unitPrice),
      amountCents: optionalText(line.amountCents),
      note: optionalText(line.note)
    }));
}

function resetPaymentApprovalToComprehensive(frozenNodes: Prisma.JsonValue) {
  if (!Array.isArray(frozenNodes) || frozenNodes.length < 3) {
    throw new ConflictException("付款审批节点快照损坏，不能重新发起审批");
  }
  const legacyParallelRound = isLegacySerialCutoverRound(frozenNodes);
  return frozenNodes.map((node, index) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      throw new ConflictException("付款审批节点快照损坏，不能重新发起审批");
    }
    const copy = { ...(node as Record<string, Prisma.JsonValue>) };
    if (legacyParallelRound || index <= 2) delete copy.approvedRoleKeys;
    return copy;
  });
}

function parsePositiveExecutionAmount(value: string) {
  if (!/^(0|[1-9]\d*)$/u.test(value)) {
    throw new BadRequestException("实付金额格式不正确");
  }
  const amount = BigInt(value);
  if (!isWithinPostgresBigIntRange(amount)) {
    throw new BadRequestException("实付金额超出系统可保存范围");
  }
  if (amount <= 0n) {
    throw new BadRequestException("实付金额必须大于 0");
  }
  return amount;
}

function requiredExecutionText(
  value: string,
  emptyMessage: string,
  max: number,
  longMessage: string
) {
  const normalized = value?.trim();
  if (!normalized) {
    throw new BadRequestException(emptyMessage);
  }
  if ([...normalized].length > max) {
    throw new BadRequestException(longMessage);
  }
  return normalized;
}

function optionalExecutionText(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized || null;
}

function requiredExecutionVoucherFileIds(input: RecordSpotProcurementPaymentDto) {
  const source = input.voucherFileIds ?? (input.voucherFileId ? [input.voucherFileId] : []);
  if (!source.length) {
    throw new BadRequestException("付款凭证不能为空");
  }
  const ids = source.map((value) =>
    requiredExecutionText(value, "付款凭证不能为空", 128, "付款凭证编号不能超过 128 个字符")
  );
  if (new Set(ids).size !== ids.length) {
    throw new BadRequestException("同一笔实际付款不能重复上传同一凭证");
  }
  return ids;
}

function auditBankAccountFacts(value: string | null) {
  const normalized = value?.replace(/\s+/gu, "") ?? "";
  return {
    bankAccountProvided: normalized.length > 0,
    bankAccountLast4:
      normalized.length > 0 ? normalized.slice(-4) : null
  };
}

function nonnegative(value: bigint) {
  return value > 0n ? value : 0n;
}

function prismaErrorCode(error: unknown) {
  const sqlState = postgresSqlState(error);
  if (sqlState) return sqlState;
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}
