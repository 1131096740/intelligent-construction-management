import {
  assertContractAdvanceTotalCapacity
} from "./contract-advance-capacity";
import {
  assertAffiliateDirectPaymentCapacity,
  assertAffiliateSettlementPaymentCapacity,
  loadAffiliateContractPaymentCapacity,
  lockAffiliateContractPaymentCapacityRows
} from "./affiliate-contract-payment-capacity";
import {
  isConfirmedTextAgreementContract,
  PAYMENT_TEXT_AGREEMENT_BASIS,
  readDirectPaymentContractLimit,
  readTextPaymentAgreement
} from "./payment-text-agreement";
import { currentRegisteredPaymentApproval } from "./registered-payment-approval";
import { type WithdrawPaymentRemainderDto } from "./dto/withdraw-payment-remainder.dto";
import { assertProjectApprovalNodesConfigured } from "../approval/project-approval-configuration";
import {
  PAYMENT_REQUEST_ENTRY_DEFINITION,
  paymentRequestEntryValues
} from "./payment-request-business-entry-definition";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma, type PaymentRequest } from "@prisma/client";
import {
  canPerform,
  directPaymentAmountNature,
  isContractSettlementMode,
  isDirectPaymentContract,
  isSettlementRequiredContract,
  SettlementStatus
} from "@jiangkong/shared-domain";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsYuan,
  moneyCentsToApi,
  parseMoneyCentsInput
} from "../money/decimal-money";
import type { CreatePaymentRequestDto } from "./dto/create-payment-request.dto";
import type {
  RevisePaymentRequestDto,
  SavePaymentRequestDraftDto
} from "./dto/revise-payment-request.dto";
import { hasPaymentRevisionBasis, paymentRevisionAction } from "./payment-revision-basis";
import { ordinaryPaymentSerialNodes } from "./ordinary-payment-parallel";
import { PaymentCapacity } from "./payment-amount.service";
import {
  loadSignedSettlementPaymentBasis,
  SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND
} from "./signed-settlement-payment-capacity";
import {
  calculateContractAdvancePaymentCapacityBigInt,
  calculateSettlementPaymentCapacityBigInt,
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES
} from "./settlement-payment-capacity";
import { loadActorRoleKeys } from "./payment-request-access";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import type { VoidRemainingPaymentDto } from "./payment-remaining-void.dto";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "./payment-remaining-void.helper";
import { type PaymentApprovalNode } from "./payment-request-approval";
import {
  assertContractDuePaymentCapacity,
  assertDirectPaymentApplicationCapacity,
  assertGenericContractPaymentStage,
  assertHistoricalTakeoverPaymentReady,
  type AuditWriteClient,
  confirmedHistoricalBalanceForContract,
  lockContractAdvancePaymentRows,
  lockContractPaymentCapacityRows,
  recordPaymentCapacityBlocked,
  sumContractDueAllocatedCentsForSettlement,
  sumProjectProxyPaymentCents
} from "./payment-request-capacity";
import {
  lockPaymentRequestForUpdate,
  optionalTrimmedText,
  paymentPostResponseToApi,
  type PaymentRequestDependencies,
  paymentSubjectForSigningSubject,
  positiveMoneyCents,
  SETTLEMENT_PAYMENT_CONTRACT_TYPES,
  supportsRemainderWithdrawal
} from "./payment-request-common";
import {
  isUpwardContractVersion,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";

type SubmissionDependencies = Pick<
  PaymentRequestDependencies,
  "amount" |
  "approvalNotifications" |
  "assertSettlementEffective" |
  "audit" |
  "businessEntry" |
  "prisma" |
  "takeoverBalances"
>;

type ContractSubmissionDependencies = Pick<
  PaymentRequestDependencies,
  "approvalNotifications" |
  "audit" |
  "businessEntry" |
  "prisma" |
  "takeoverBalances"
>;

type NormalizedCreatePaymentRequest = Omit<CreatePaymentRequestDto, "requestedAmountCents"> & {
  requestedAmountCents: bigint;
};

type PaymentRevision = {
  draft: PaymentRequest;
  previousRoundId: string | null;
  mode: "submit" | "save_draft";
  basisChanged: boolean;
  expectedProjectId?: string;
  actorUserId: string;
};

const MATERIAL_MECHANICAL_PAYMENT_CONTRACT_TYPES = new Set([
  "material_purchase",
  "equipment_rental"
]);

const MATERIAL_MECHANICAL_PAYMENT_APPROVAL_NODES = [
  {
    name: "项目经理",
    mode: "any",
    roleKeys: ["project_manager"]
  },
  {
    name: "物资部主管",
    mode: "any",
    roleKeys: ["material_director"]
  },
  {
    name: "合同部主管",
    mode: "any",
    roleKeys: ["contract_director"]
  },
  {
    name: "财务主管",
    mode: "any",
    roleKeys: ["finance_director"]
  },
  {
    name: "副总经理",
    mode: "any",
    roleKeys: ["deputy_general_manager"]
  },
  {
    name: "董事长/总经理",
    mode: "any",
    roleKeys: ["chairman", "general_manager"]
  }
] satisfies PaymentApprovalNode[];

const GENERAL_PAYMENT_APPROVAL_NODES = [
  {
    name: "项目经理",
    mode: "any",
    roleKeys: ["project_manager"]
  },
  {
    name: "综合部主管",
    mode: "any",
    roleKeys: ["comprehensive_director"]
  },
  {
    name: "合同部主管",
    mode: "any",
    roleKeys: ["contract_director"]
  },
  {
    name: "财务主管",
    mode: "any",
    roleKeys: ["finance_director"]
  },
  {
    name: "副总经理",
    mode: "any",
    roleKeys: ["deputy_general_manager"]
  },
  {
    name: "董事长/总经理",
    mode: "any",
    roleKeys: ["chairman", "general_manager"]
  }
] satisfies PaymentApprovalNode[];

export function paymentApprovalNodesForContract(
  contractTypeKey?: string | null
) {
  return MATERIAL_MECHANICAL_PAYMENT_CONTRACT_TYPES.has(contractTypeKey ?? "")
    ? MATERIAL_MECHANICAL_PAYMENT_APPROVAL_NODES
    : GENERAL_PAYMENT_APPROVAL_NODES;
}

const PROJECT_CASH_POOL_PAYMENT_STATUSES = [
  "approval_pending",
  "in_approval",
  "approved_pending_payment",
  "partially_paid",
  "paid"
] as const;

async function recordPaymentRequestCreated(
  deps: Pick<PaymentRequestDependencies, "audit">,
  tx: Prisma.TransactionClient,
  payment: {
    id: string;
    code: string;
    projectId: string;
    settlementId: string | null;
    sourceType?: string | null;
    contractId: string | null;
    contractVersionId?: string | null;
    paymentTermsVersionId?: string | null;
    affiliateContractFactId?: string | null;
    affiliateContractLedgerId?: string | null;
    affiliateSettlementFactId?: string | null;
    requestedAmountCents: bigint;
  },
  actorUserId?: string,
  extraMetadata?: Record<string, unknown>
) {
  if (!actorUserId) {
    return;
  }
  const auditClient = tx as unknown as AuditWriteClient;
  if (!auditClient.auditLog) {
    return;
  }

  await deps.audit.record(auditClient, {
    actorUserId,
    action: "payment.request.create",
    businessType: "payment_request",
    businessId: payment.id,
    metadata: {
      projectId: payment.projectId,
      settlementId: payment.settlementId,
      sourceType: payment.sourceType ?? "settlement",
      contractId: payment.contractId,
      contractVersionId: payment.contractVersionId ?? null,
      paymentTermsVersionId: payment.paymentTermsVersionId ?? null,
      ...(payment.affiliateContractFactId ? { affiliateContractFactId: payment.affiliateContractFactId } : {}),
      ...(payment.affiliateContractLedgerId ? { affiliateContractLedgerId: payment.affiliateContractLedgerId } : {}),
      ...(payment.affiliateSettlementFactId ? { affiliateSettlementFactId: payment.affiliateSettlementFactId } : {}),
      code: payment.code,
      requestedAmountCents: moneyCentsToApi(payment.requestedAmountCents),
      ...(extraMetadata ?? {})
    }
  });
}

export async function createPaymentRequest(
  deps: SubmissionDependencies,
  input: CreatePaymentRequestDto,
  applicantUserId?: string
) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款申请创建服务暂不可用，请稍后重试或联系管理员");
  }

  const normalizedInput: NormalizedCreatePaymentRequest = {
    ...input,
    requestedAmountCents: positiveMoneyCents(input.requestedAmountCents, "付款申请金额必须为大于 0 的整数分")
  };

  const payment = await deps.prisma.$transaction(tx =>
    submitPaymentRequest(deps, tx, normalizedInput, applicantUserId));
  await deps.approvalNotifications?.afterCommit(payment.id);
  return paymentPostResponseToApi(payment);
}

const EDITABLE_PAYMENT_DRAFT_STATUSES = new Set([
  "draft",
  "approval_rejected",
  "withdrawn"
]);

function normalizeOptionalIdField(
  incoming: string | null | undefined,
  fallback: string | null | undefined
): string | undefined {
  if (incoming === undefined) return fallback ?? undefined;
  const trimmed = incoming?.trim() ?? "";
  return trimmed || undefined;
}

async function executePaymentDraftMutation(
  deps: SubmissionDependencies,
  paymentId: string,
  actorUserId: string,
  input: RevisePaymentRequestDto | SavePaymentRequestDraftDto,
  mode: "submit" | "save_draft"
) {
  if (!deps.prisma) {
    throw new BadRequestException(
      mode === "save_draft" ? "付款申请草稿保存服务暂不可用" : "付款申请重提服务暂不可用"
    );
  }
  const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
  if (Number.isNaN(expectedUpdatedAt.getTime())) {
    throw new BadRequestException("付款申请更新时间不正确，请刷新后重试");
  }
  const requestedAmountCents = positiveMoneyCents(
    input.requestedAmountCents,
    "付款申请金额必须大于 0，请核对后重新填写"
  );

  const payment = await deps.prisma.$transaction(async (tx) => {
    // Match review and execution: lock the payment before the contract capacity path.
    const matches = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "PaymentRequest" WHERE id = ${paymentId} OR code = ${paymentId} ORDER BY id FOR UPDATE
      `;
    if (matches.length !== 1) throw new ConflictException("未找到唯一的退回待修改付款申请");
    const draft = await tx.paymentRequest.findUnique({ where: { id: matches[0].id } });
    if (draft?.paymentPlanId) {
      throw new ConflictException("该付款申请属于项目资金计划表统一编报，请在对应项目资金计划表内修改重提");
    }
    if (
      !draft ||
      !EDITABLE_PAYMENT_DRAFT_STATUSES.has(draft.status) ||
      draft.approvedAmountCents !== null ||
      draft.paidAmountCents !== 0n ||
      draft.updatedAt.getTime() !== expectedUpdatedAt.getTime() ||
      !hasPaymentRevisionBasis(draft)
    ) {
      throw new ConflictException("付款申请状态、版本或原付款依据已变化，请刷新后重试");
    }
    await tx.$queryRaw`SELECT id FROM "ApprovalInstance" WHERE "businessType" = 'payment_request'
        AND "businessId" = ${draft.id} AND "flowType" = 'payment.approve' FOR UPDATE`;
    const previous = await tx.approvalInstance.findFirst({
      where: { businessType: "payment_request", businessId: draft.id, flowType: "payment.approve" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    const inProgressCount = await tx.approvalInstance.count({
      where: {
        businessType: "payment_request",
        businessId: draft.id,
        flowType: "payment.approve",
        status: "in_progress"
      }
    });
    if (inProgressCount !== 0) {
      throw new ConflictException("付款申请当前仍在审批中，请先撤回或等待退回后再修改");
    }
    if (!previous) {
      throw new ConflictException("付款申请缺少退回或撤回待修改记录，请刷新后重试");
    }
    if (draft.status === "draft") {
      const revisionAction = paymentRevisionAction(previous);
      if (
        !revisionAction ||
        !(await tx.approvalActionLog.findFirst({
          where: {
            approvalInstanceId: previous.id,
            action: revisionAction,
            ...(revisionAction === "withdraw" ? { actorUserId: previous.applicantUserId } : {})
          },
          select: { id: true }
        }))
      ) {
        throw new ConflictException("付款申请缺少退回或撤回待修改记录，请刷新后重试");
      }
    } else if (draft.status === "approval_rejected" && previous.status !== "rejected" && previous.status !== "returned_to_applicant") {
      throw new ConflictException("付款申请缺少退回或驳回记录，请刷新后重试");
    } else if (draft.status === "withdrawn" && previous.status !== "withdrawn") {
      throw new ConflictException("付款申请缺少撤回记录，请刷新后重试");
    }
    if (previous.applicantUserId !== actorUserId) {
      throw new ForbiddenException(
        mode === "save_draft" ? "只有原申请人可以编辑付款申请草稿" : "只有原申请人可以修改并重提付款申请"
      );
    }
    if (
      typeof tx.userPosition?.findMany === "function" &&
      typeof tx.projectMember?.findMany === "function" &&
      typeof tx.position?.findMany === "function"
    ) {
      const sourceRoles = await loadActorRoleKeys(tx, actorUserId, draft.projectId);
      if (!canPerform("payment.create", sourceRoles)) {
        throw new ForbiddenException(
          mode === "save_draft"
            ? "当前账号没有编辑本项目付款申请草稿的权限"
            : "当前账号没有修改重提本项目付款申请的权限"
        );
      }
    }
    if (await tx.paymentExecution.findFirst({ where: { paymentRequestId: draft.id }, select: { id: true } })) {
      throw new ConflictException("付款申请已有实付记录，不能作为草稿修改或重提");
    }

    const nextSourceType = (input.sourceType ?? draft.sourceType) as CreatePaymentRequestDto["sourceType"];
    const sameSourceType = nextSourceType === draft.sourceType;
    const nextContractVersionId = sameSourceType
      ? normalizeOptionalIdField(input.contractVersionId, draft.contractVersionId)
      : normalizeOptionalIdField(input.contractVersionId, null);
    const contractVersionChanged = (nextContractVersionId ?? null) !== draft.contractVersionId;

    const nextSettlementId =
      nextSourceType === "settlement"
        ? normalizeOptionalIdField(input.settlementId, sameSourceType ? draft.settlementId : null)
        : undefined;
    const nextSignedSettlementId =
      nextSourceType === "signed_settlement"
        ? normalizeOptionalIdField(input.signedSettlementId, sameSourceType ? draft.signedSettlementId : null)
        : undefined;
    const nextPaymentTermsVersionId =
      nextSourceType === "contract_due" || nextSourceType === "contract_advance"
        ? normalizeOptionalIdField(
            input.paymentTermsVersionId,
            sameSourceType && !contractVersionChanged ? draft.paymentTermsVersionId : null
          )
        : undefined;
    const nextPaymentTermsStageId =
      nextSourceType === "contract_due"
        ? normalizeOptionalIdField(
            input.paymentTermsStageId,
            sameSourceType && !contractVersionChanged ? draft.paymentTermsStageId : null
          )
        : undefined;
    const nextAffiliateContractFactId =
      nextSourceType === "affiliate_settlement_fact" || nextSourceType === "affiliate_direct_payment"
        ? normalizeOptionalIdField(
            input.affiliateContractFactId,
            sameSourceType ? draft.affiliateContractFactId : null
          )
        : undefined;
    const nextAffiliateSettlementFactId =
      nextSourceType === "affiliate_settlement_fact"
        ? normalizeOptionalIdField(
            input.affiliateSettlementFactId,
            sameSourceType ? draft.affiliateSettlementFactId : null
          )
        : undefined;
    const nextPaymentSubjectType = (
      input.paymentSubjectType !== undefined
        ? input.paymentSubjectType
        : sameSourceType && !contractVersionChanged
          ? draft.paymentSubjectType
          : undefined
    ) as CreatePaymentRequestDto["paymentSubjectType"];

    const basisChanged =
      !sameSourceType ||
      contractVersionChanged ||
      (input.projectId !== undefined && input.projectId.trim() !== draft.projectId) ||
      (input.paymentSubjectType !== undefined && input.paymentSubjectType !== draft.paymentSubjectType) ||
      (nextSettlementId ?? null) !== draft.settlementId ||
      (nextSignedSettlementId ?? null) !== draft.signedSettlementId ||
      (nextPaymentTermsVersionId ?? null) !== draft.paymentTermsVersionId ||
      (nextPaymentTermsStageId ?? null) !== draft.paymentTermsStageId ||
      (nextAffiliateContractFactId ?? null) !== draft.affiliateContractFactId ||
      (nextAffiliateSettlementFactId ?? null) !== draft.affiliateSettlementFactId ||
      (input.contractDueBasis !== undefined && (input.contractDueBasis ?? null) !== (draft.contractDueBasis ?? null));

    const expectedProjectId = input.projectId?.trim() || undefined;

    return submitPaymentRequest(
      deps,
      tx,
      {
        sourceType: nextSourceType,
        code: draft.code,
        requestedAmountCents,
        paymentSubjectType: nextPaymentSubjectType,
        settlementId: nextSettlementId,
        signedSettlementId: nextSignedSettlementId,
        affiliateContractFactId: nextAffiliateContractFactId,
        affiliateSettlementFactId: nextAffiliateSettlementFactId,
        contractVersionId: nextContractVersionId,
        paymentTermsVersionId: nextPaymentTermsVersionId,
        paymentTermsStageId: nextPaymentTermsStageId,
        expectedAgreementFingerprint: input.expectedAgreementFingerprint,
        paymentMatter: input.paymentMatter ?? draft.paymentMatter ?? undefined,
        amountCalculationExplanation:
          input.amountCalculationExplanation ?? draft.amountCalculationExplanation ?? undefined
      },
      actorUserId,
      {
        draft,
        previousRoundId: previous.id,
        mode,
        basisChanged,
        expectedProjectId,
        actorUserId
      }
    );
  });

  if (mode === "submit") {
    await deps.approvalNotifications?.afterCommit(payment.id);
  }
  return paymentPostResponseToApi(payment);
}

export async function savePaymentRequestDraft(
  deps: SubmissionDependencies,
  paymentId: string,
  actorUserId: string,
  input: SavePaymentRequestDraftDto
) {
  return executePaymentDraftMutation(deps, paymentId, actorUserId, input, "save_draft");
}

export async function reviseAndSubmit(
  deps: SubmissionDependencies,
  paymentId: string,
  actorUserId: string,
  input: RevisePaymentRequestDto
) {
  return executePaymentDraftMutation(deps, paymentId, actorUserId, input, "submit");
}

export async function withdrawRemainder(deps: SubmissionDependencies, paymentId: string, actorUserId: string, input: WithdrawPaymentRemainderDto) {
  if (!deps.prisma) throw new ConflictException("付款余款调整服务暂不可用");
  const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
  const requestedAmountCents = parseMoneyCentsInput(input.requestedAmountCents, "调整后的待付金额", "调整后的待付金额格式不正确");
  const reason = input.reason.trim();
  const code = input.code?.trim();
  if (Number.isNaN(expectedUpdatedAt.getTime()) || requestedAmountCents < 0n || !reason || (requestedAmountCents > 0n && !code)) {
    throw new BadRequestException("请填写有效的申请版本、调整原因和新付款单号");
  }
  const result = await deps.prisma.$transaction(async tx => {
    const payment = await lockPaymentRequestForUpdate(tx, paymentId);
    if (!payment || !supportsRemainderWithdrawal(payment) ||
        payment.remainingWithdrawnCents != null || payment.updatedAt.getTime() !== expectedUpdatedAt.getTime() ||
        !["approved_pending_payment", "partially_paid"].includes(payment.status) || payment.approvedAmountCents === null) {
      throw new ConflictException("当前付款申请的状态或版本已变化，请刷新后重试");
    }
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!actor?.isActive || !(await loadActorRoleKeys(tx, actorUserId, payment.projectId)).includes("comprehensive_director")) {
      throw new ForbiddenException("只有本项目有权的综合部主管可以调整付款余款");
    }
    const round = await currentRegisteredPaymentApproval(tx, payment.id);
    if (!round) throw new ConflictException("付款申请缺少有效的原批准轮次，请先核对");
    if (payment.paymentSubjectType === "affiliate" && typeof tx.projectAffiliatePaymentFact?.findFirst === "function") {
      const pendingFact = await tx.projectAffiliatePaymentFact.findFirst({
        where: {
          projectId: payment.projectId,
          paymentRequestId: payment.id,
          status: "pending_confirm"
        },
        select: { id: true }
      });
      if (pendingFact) {
        throw new ConflictException("该施工企业付款申请存在待确认的实付记录，请先处理后再撤回未付余款");
      }
    }
    const withdrawnCents = payment.approvedAmountCents - payment.paidAmountCents;
    if (withdrawnCents <= 0n || requestedAmountCents >= withdrawnCents) {
      throw new BadRequestException("调整后的待付金额必须少于原剩余待付金额");
    }
    const origin = await tx.paymentRequest.update({
      where: { id: payment.id },
      data: { remainingWithdrawnCents: withdrawnCents }
    });
    const revised = await createReducedRemainderRequest(deps, tx, origin, actorUserId, requestedAmountCents, code);
    await deps.audit.record(tx, {
      actorUserId,
      action: "payment.request.withdraw_remainder",
      businessType: "payment_request",
      businessId: origin.id,
      metadata: {
        previousApprovalInstanceId: round.id,
        sourceType: origin.sourceType,
        paymentSubjectType: origin.paymentSubjectType,
        approvedCents: moneyCentsToApi(payment.approvedAmountCents),
        paidCents: moneyCentsToApi(payment.paidAmountCents),
        withdrawnCents: moneyCentsToApi(withdrawnCents),
        revisedPaymentId: revised?.id ?? null,
        requestedAmountCents: moneyCentsToApi(requestedAmountCents),
        reason
      }
    });
    return { origin, revised };
  });
  if (result.revised) await deps.approvalNotifications?.afterCommit(result.revised.id);
  return { origin: paymentPostResponseToApi(result.origin), revised: result.revised ? paymentPostResponseToApi(result.revised) : null };
}

export async function voidPaymentRemaining(
  deps: Pick<PaymentRequestDependencies, "audit" | "auth" | "prisma">,
  paymentId: string,
  actorUserId: string,
  input: VoidRemainingPaymentDto
) {
  if (!deps.prisma) throw new ServiceUnavailableException("付款作废服务暂不可用");
  if (!deps.auth) throw new ServiceUnavailableException("密码确认服务暂不可用");
  const { reason, confirmationPassword } = validateVoidRemainingInputs(input);

  const prePayment = await deps.prisma.paymentRequest.findFirst({
    where: { OR: [{ id: paymentId }, { code: paymentId }] },
    select: {
      id: true,
      code: true,
      projectId: true,
      status: true,
      paymentSubjectType: true,
      approvedAmountCents: true,
      paidAmountCents: true,
      remainingWithdrawnCents: true
    }
  });
  if (!prePayment) {
    throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
  }
  if (
    !["approved_pending_payment", "partially_paid"].includes(prePayment.status) ||
    prePayment.approvedAmountCents === null
  ) {
    throw new ConflictException("仅已审批待付或部分支付中的付款申请可以作废未付余额");
  }
  if (prePayment.remainingWithdrawnCents != null) {
    throw new ConflictException("该付款申请的未付余额已作废或撤回，无需重复操作");
  }
  if (prePayment.approvedAmountCents <= prePayment.paidAmountCents) {
    throw new ConflictException("该付款申请已全部支付完成，无剩余额度可作废");
  }

  const preProjectRoles = await loadActorRoleKeys(
    deps.prisma as unknown as Prisma.TransactionClient,
    actorUserId,
    prePayment.projectId
  );
  await assertVoidRemainingAuthority(deps.prisma as unknown as Prisma.TransactionClient, {
    actorUserId,
    channel: "company",
    projectRoles: preProjectRoles
  });

  const assertPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
    deps.auth,
    actorUserId,
    confirmationPassword,
    { passTxToLegacyMock: true }
  );

  const updated = await deps.prisma.$transaction(async (tx) => {
    await assertPasswordInTx(tx);
    const payment = await lockPaymentRequestForUpdate(tx, prePayment.id);
    if (
      !payment ||
      !["approved_pending_payment", "partially_paid"].includes(payment.status) ||
      payment.approvedAmountCents === null
    ) {
      throw new ConflictException("当前付款申请状态已变化，请刷新后重试");
    }
    if (payment.remainingWithdrawnCents != null) {
      throw new ConflictException("该付款申请的未付余额已作废或撤回，无需重复操作");
    }
    const projectRoles = await loadActorRoleKeys(tx, actorUserId, payment.projectId);
    await assertVoidRemainingAuthority(tx, {
      actorUserId,
      channel: "company",
      projectRoles
    });
    if (
      payment.paymentSubjectType === "affiliate" &&
      typeof tx.projectAffiliatePaymentFact?.findFirst === "function"
    ) {
      const pendingFact = await tx.projectAffiliatePaymentFact.findFirst({
        where: {
          projectId: payment.projectId,
          paymentRequestId: payment.id,
          status: "pending_confirm"
        },
        select: { id: true }
      });
      if (pendingFact) {
        throw new ConflictException("该施工企业付款申请存在待确认的实付记录，请先处理后再作废未付余款");
      }
    }

    const voidedCents = payment.approvedAmountCents - payment.paidAmountCents;
    if (voidedCents <= 0n) {
      throw new ConflictException("该付款申请已全部支付完成，无剩余额度可作废");
    }

    const now = new Date();
    const row = await tx.paymentRequest.update({
      where: { id: payment.id },
      data: {
        remainingWithdrawnCents: voidedCents,
        remainingVoidedAt: now,
        remainingVoidedByUserId: actorUserId,
        remainingVoidReason: reason
      }
    });

    const round = await currentRegisteredPaymentApproval(tx, payment.id);
    await finalizeVoidRemainingSideEffects(tx, {
      audit: deps.audit as never,
      actorUserId,
      domainAction: "payment.request.remaining_voided",
      businessType: "payment_request",
      businessId: payment.id,
      code: payment.code,
      projectId: payment.projectId,
      originalApprovedCents: payment.approvedAmountCents,
      paidCents: payment.paidAmountCents,
      voidedRemainingCents: voidedCents,
      reason,
      applicantUserId: round?.applicantUserId ?? null,
      outboxBusinessId: round?.id ?? null,
      extraMetadata: {
        sourceType: payment.sourceType,
        paymentSubjectType: payment.paymentSubjectType,
        mode: payment.paidAmountCents === 0n ? "full_unpaid_void" : "short_close_standalone"
      }
    });

    return row;
  });

  afterVoidRemainingCommitted();
  return paymentPostResponseToApi(updated);
}

async function createReducedRemainderRequest(
  deps: SubmissionDependencies,
  tx: Prisma.TransactionClient,
  origin: PaymentRequest,
  actorUserId: string,
  requestedAmountCents: bigint,
  code?: string
) {
  if (requestedAmountCents === 0n) return null;
  if (origin.sourceType === "contract_advance") {
    return submitPaymentRequest(deps, tx, {
      sourceType: "contract_advance",
      contractVersionId: origin.contractVersionId ?? undefined,
      ...(origin.paymentTermsStageId ? { paymentTermsStageId: origin.paymentTermsStageId } : {}),
      code: code!,
      requestedAmountCents,
      paymentSubjectType: origin.paymentSubjectType as CreatePaymentRequestDto["paymentSubjectType"],
      paymentMatter: origin.paymentMatter ?? undefined,
      amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
    }, actorUserId);
  }
  if (origin.sourceType === "contract_due") {
    if (!origin.contractId || !origin.contractVersionId || !origin.paymentTermsVersionId) {
      throw new BadRequestException("该付款申请不支持缩减重提");
    }
    if (origin.paymentTermsStageId) {
      return submitPaymentRequest(deps, tx, {
        sourceType: "contract_due",
        contractVersionId: origin.contractVersionId,
        paymentTermsVersionId: origin.paymentTermsVersionId,
        paymentTermsStageId: origin.paymentTermsStageId,
        code: code!,
        requestedAmountCents,
        paymentSubjectType: origin.paymentSubjectType as CreatePaymentRequestDto["paymentSubjectType"],
        paymentMatter: origin.paymentMatter ?? undefined,
        amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
      }, actorUserId);
    }
    if (origin.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS) {
      const agreement = await readTextPaymentAgreement(tx, {
        contractVersionId: origin.contractVersionId,
        paymentTermsVersionId: origin.paymentTermsVersionId,
        contractId: origin.contractId,
        projectId: origin.projectId
      });
      if (!agreement) {
        throw new ConflictException("合同付款约定已变化，请先撤回全部余款后重新发起申请");
      }
      return submitPaymentRequest(deps, tx, {
        sourceType: "contract_due",
        contractVersionId: origin.contractVersionId,
        paymentTermsVersionId: origin.paymentTermsVersionId,
        expectedAgreementFingerprint: agreement.fingerprint,
        code: code!,
        requestedAmountCents,
        paymentSubjectType: origin.paymentSubjectType as CreatePaymentRequestDto["paymentSubjectType"],
        paymentMatter: origin.paymentMatter ?? undefined,
        amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
      }, actorUserId);
    }
    throw new BadRequestException("该付款申请不支持缩减重提");
  }
  if (origin.sourceType === "affiliate_settlement_fact") {
    if (!origin.affiliateContractFactId || !origin.affiliateSettlementFactId) {
      throw new BadRequestException("该付款申请不支持缩减重提");
    }
    return submitPaymentRequest(deps, tx, {
      sourceType: "affiliate_settlement_fact",
      affiliateContractFactId: origin.affiliateContractFactId,
      affiliateSettlementFactId: origin.affiliateSettlementFactId,
      code: code!,
      requestedAmountCents,
      paymentSubjectType: "affiliate",
      paymentMatter: origin.paymentMatter ?? undefined,
      amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
    }, actorUserId);
  }
  if (origin.sourceType === "affiliate_direct_payment") {
    if (!origin.affiliateContractFactId) {
      throw new BadRequestException("该付款申请不支持缩减重提");
    }
    return submitPaymentRequest(deps, tx, {
      sourceType: "affiliate_direct_payment",
      affiliateContractFactId: origin.affiliateContractFactId,
      code: code!,
      requestedAmountCents,
      paymentSubjectType: "affiliate",
      paymentMatter: origin.paymentMatter ?? undefined,
      amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
    }, actorUserId);
  }
  if (origin.sourceType === "signed_settlement" && origin.paymentSubjectType === "affiliate" && origin.affiliateContractLedgerId && !origin.contractId) {
    await lockAffiliateContractPaymentCapacityRows(tx, origin.projectId, origin.affiliateContractLedgerId);
    const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
      projectId: origin.projectId,
      affiliateContractLedgerId: origin.affiliateContractLedgerId
    });
    if (!snapshot.latestConfirmedSignedSettlement) {
      throw new ConflictException("该表外合同缺少已确认的已签结算，请先撤回全部余款");
    }
    return submitPaymentRequest(deps, tx, {
      sourceType: "signed_settlement",
      signedSettlementId: snapshot.latestConfirmedSignedSettlement.id,
      code: code!,
      requestedAmountCents,
      paymentSubjectType: "affiliate",
      paymentMatter: origin.paymentMatter ?? undefined,
      amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
    }, actorUserId);
  }
  if (!origin.contractId) {
    throw new BadRequestException("该付款申请不支持缩减重提");
  }
  await lockContractPaymentCapacityRows(tx, origin.contractId);
  const basis = await loadSignedSettlementPaymentBasis(tx, origin.contractId, { lock: true });
  return submitPaymentRequest(deps, tx, {
    sourceType: "signed_settlement",
    signedSettlementId: basis.latestConfirmed.id,
    code: code!,
    requestedAmountCents,
    paymentSubjectType: origin.paymentSubjectType as CreatePaymentRequestDto["paymentSubjectType"],
    paymentMatter: origin.paymentMatter ?? undefined,
    amountCalculationExplanation: origin.amountCalculationExplanation ?? undefined
  }, actorUserId);
}

async function persistPaymentSubmission(
  tx: Prisma.TransactionClient,
  data: Prisma.PaymentRequestUncheckedCreateInput,
  revision?: PaymentRevision
) {
  if (!revision) return tx.paymentRequest.create({ data });
  const { draft, mode, expectedProjectId, actorUserId } = revision;
  if (expectedProjectId && data.projectId !== expectedProjectId) {
    throw new BadRequestException("所选业务单据与目标项目归属不一致，请重新选择");
  }
  if (data.projectId !== draft.projectId) {
    const targetRoles = await loadActorRoleKeys(tx, actorUserId, data.projectId);
    if (!canPerform("payment.create", targetRoles)) {
      throw new ForbiddenException("当前账号没有在目标项目发起付款申请的权限");
    }
  }
  return tx.paymentRequest.update({
    where: { id: draft.id },
    data: {
      status: mode === "save_draft" ? "draft" : "approval_pending",
      projectId: data.projectId,
      sourceType: data.sourceType,
      paymentSubjectType: data.paymentSubjectType,
      contractId: data.contractId ?? null,
      contractVersionId: data.contractVersionId ?? null,
      paymentTermsVersionId: data.paymentTermsVersionId ?? null,
      paymentTermsStageId: data.paymentTermsStageId ?? null,
      settlementId: data.settlementId ?? null,
      signedSettlementId: data.signedSettlementId ?? null,
      signedSettlementConfirmationNo: data.signedSettlementConfirmationNo ?? null,
      signedSettlementConfirmedYuan: data.signedSettlementConfirmedYuan ?? null,
      signedSettlementContractConfirmedYuan: data.signedSettlementContractConfirmedYuan ?? null,
      signedSettlementOccupiedCents: data.signedSettlementOccupiedCents ?? null,
      signedSettlementBasisAt: data.signedSettlementBasisAt ?? null,
      affiliateContractFactId: data.affiliateContractFactId ?? null,
      affiliateContractLedgerId: data.affiliateContractLedgerId ?? null,
      affiliateSettlementFactId: data.affiliateSettlementFactId ?? null,
      contractDueBasis: data.contractDueBasis ?? null,
      requestedAmountCents: data.requestedAmountCents,
      approvedAmountCents: null,
      paymentMatter: data.paymentMatter ?? null,
      amountCalculationExplanation: data.amountCalculationExplanation ?? null
    }
  });
}

async function assertOperatingLedgerCounterpartySnapshot(
  tx: Prisma.TransactionClient,
  projectId: string,
  contractVersionId: string | null | undefined
) {
  if (
    !contractVersionId ||
    typeof tx.project?.findUnique !== "function" ||
    typeof tx.contractPartySnapshot?.findFirst !== "function"
  ) {
    return;
  }
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { operatingLedgerEffectiveDate: true }
  });
  if (!project?.operatingLedgerEffectiveDate) return;
  const partyB = await tx.contractPartySnapshot.findFirst({
    where: { contractVersionId, roleKey: "party_b" },
    select: { id: true, businessPartyVersionId: true, snapshot: true },
    orderBy: { displayOrder: "asc" }
  });
  if (partyB === undefined) return;
  const snapshotRecord =
    partyB?.snapshot && typeof partyB.snapshot === "object" && !Array.isArray(partyB.snapshot)
      ? (partyB.snapshot as Record<string, unknown>)
      : {};
  const snapshotName = typeof snapshotRecord.name === "string" ? snapshotRecord.name.trim() : "";
  const hasSnapshot =
    Boolean(partyB?.businessPartyVersionId?.trim()) ||
    Boolean(partyB?.id?.trim() && snapshotName);
  if (!hasSnapshot) {
    throw new BadRequestException(
      "当前项目已启用经营账，该合同缺少有效的下游相对方快照，请先关联或完善客商档案后再发起付款"
    );
  }
}

async function finishPaymentSubmission(
  deps: Pick<PaymentRequestDependencies, "approvalNotifications" | "audit" | "businessEntry">,
  tx: Prisma.TransactionClient,
  payment: PaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision,
  extraAuditMetadata?: Record<string, unknown>
) {
  if (!applicantUserId) return payment;
  await assertOperatingLedgerCounterpartySnapshot(tx, payment.projectId, payment.contractVersionId);
  if (revision?.mode === "save_draft") {
    await deps.audit.record(tx, {
      actorUserId: applicantUserId,
      action: "payment.request.save_draft",
      businessType: "payment_request",
      businessId: payment.id,
      metadata: {
        previousProjectId: revision.draft.projectId,
        projectId: payment.projectId,
        previousSourceType: revision.draft.sourceType,
        sourceType: payment.sourceType,
        previousContractId: revision.draft.contractId,
        contractId: payment.contractId,
        previousRequestedAmountCents: revision.draft.requestedAmountCents.toString(),
        requestedAmountCents: payment.requestedAmountCents.toString(),
        basisChanged: revision.basisChanged,
        ...(extraAuditMetadata ?? {})
      }
    });
    return payment;
  }
  let contractTypeKey: string | null | undefined;
  if (payment.contractId && typeof tx.contract?.findUnique === "function") {
    const contract = await tx.contract.findUnique({
      where: { id: payment.contractId },
      select: { contractTypeKey: true }
    });
    contractTypeKey = contract?.contractTypeKey;
  } else if (
    payment.affiliateContractFactId &&
    typeof tx.projectAffiliateContractFact?.findUnique === "function"
  ) {
    const affiliateFact = await tx.projectAffiliateContractFact.findUnique({
      where: { id: payment.affiliateContractFactId },
      select: { contractType: true }
    });
    contractTypeKey = affiliateFact?.contractType;
  }
  const approvalNodes = paymentApprovalNodesForContract(contractTypeKey);
  await assertProjectApprovalNodesConfigured(tx, payment.projectId, approvalNodes, applicantUserId);
  const round = await tx.approvalInstance.create({
    data: {
      flowType: "payment.approve",
      businessType: "payment_request",
      businessId: payment.id,
      status: "in_progress",
      currentNodeIndex: 0,
      frozenNodes: ordinaryPaymentSerialNodes(
        approvalNodes.map((node) => ({ ...node }))
      ) as unknown as Prisma.InputJsonValue,
      applicantUserId
    }
  });
  await deps.approvalNotifications?.queue(tx, payment, round, null);
  if (revision) {
    await deps.audit.record(tx, {
      actorUserId: applicantUserId, action: "payment.request.revise_and_submit", businessType: "payment_request", businessId: payment.id,
      metadata: {
        previousApprovalInstanceId: revision.previousRoundId, approvalInstanceId: round.id,
        previousRequestedAmountCents: revision.draft.requestedAmountCents.toString(),
        requestedAmountCents: payment.requestedAmountCents.toString(),
        previousPaymentMatter: revision.draft.paymentMatter,
        previousAmountCalculationExplanation: revision.draft.amountCalculationExplanation,
        ...(extraAuditMetadata ?? {})
      }
    });
  } else {
    await recordPaymentRequestCreated(deps, tx, payment, applicantUserId, extraAuditMetadata);
  }
  if (!deps.businessEntry || !["settlement", "signed_settlement"].includes(payment.sourceType) || !payment.contractId) return payment;
  const target = { projectId: payment.projectId, entityType: "payment_request", entityId: payment.id };
  const snapshot = revision ? await tx.businessEntrySubmissionSnapshot.findFirst({
    where: { ...target, sceneKey: PAYMENT_REQUEST_ENTRY_DEFINITION.key },
    orderBy: { revision: "desc" },
    select: { revision: true }
  }) : null;
  const businessEntrySnapshot = await deps.businessEntry.freezeSubmissionSnapshotInTransaction(tx, applicantUserId, {
    sceneKey: PAYMENT_REQUEST_ENTRY_DEFINITION.key,
    definitionVersion: PAYMENT_REQUEST_ENTRY_DEFINITION.version,
    target, expectedRevision: snapshot?.revision ?? 0, values: paymentRequestEntryValues(payment)
  });
  return { ...payment, businessEntrySnapshot };
}

async function assertSettlementEffectiveOrRejectUpwardContract(
  deps: Pick<SubmissionDependencies, "assertSettlementEffective">,
  tx: Prisma.TransactionClient,
  settlement: {
    status: string;
    contractId?: string | null;
    contractVersionId?: string | null;
  }
): Promise<void> {
  try {
    deps.assertSettlementEffective(settlement.status as SettlementStatus);
  } catch (error) {
    const contractVersion =
      typeof settlement.contractVersionId === "string" &&
      settlement.contractVersionId.length > 0 &&
      typeof tx.contractVersion?.findUnique === "function"
        ? await tx.contractVersion.findUnique({
            where: { id: settlement.contractVersionId },
            select: { signingSubjectType: true, draftData: true }
          })
        : null;
    const takeoverRootDraftData =
      typeof settlement.contractId === "string" && settlement.contractId.length > 0
        ? await loadTakeoverRootDraftDataForContract(tx, settlement.contractId)
        : undefined;
    if (isUpwardContractVersion(contractVersion, takeoverRootDraftData)) {
      throw new BadRequestException("对上合同不产生对外付款申请，严禁发起对外付款");
    }
    throw error;
  }
}

async function submitPaymentRequest(
  deps: SubmissionDependencies,
  tx: Prisma.TransactionClient,
  normalizedInput: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  const sourceType = normalizedInput.sourceType ?? "settlement";
  if (sourceType === "contract_advance") {
    return createContractAdvancePaymentRequest(deps, tx, normalizedInput, applicantUserId, revision);
  }

  if (sourceType === "contract_due") {
    return createContractDuePaymentRequest(deps, tx, normalizedInput, applicantUserId, revision);
  }

  if (sourceType === "signed_settlement") {
    return createSignedSettlementPaymentRequest(deps, tx, normalizedInput, applicantUserId, revision);
  }

  if (sourceType === "affiliate_settlement_fact") {
    return createAffiliateSettlementFactPaymentRequest(deps, tx, normalizedInput, applicantUserId, revision);
  }

  if (sourceType === "affiliate_direct_payment") {
    return createAffiliateDirectPaymentRequest(deps, tx, normalizedInput, applicantUserId, revision);
  }

  if (sourceType !== "settlement") {
    throw new BadRequestException("不支持的付款申请来源，请从结算或合同付款入口发起");
  }

  if (normalizedInput.signedSettlementId) {
    throw new BadRequestException("已签结算依据只能用于已签结算付款来源");
  }

  if (!normalizedInput.settlementId) {
    throw new BadRequestException("请选择已归档生效的结算后再发起付款申请");
  }

  let settlement = await tx.settlement.findUnique({
    where: { id: normalizedInput.settlementId }
  });

  if (!settlement) {
    throw new NotFoundException("未找到结算记录，请刷新结算台账后重试");
  }

  await assertSettlementEffectiveOrRejectUpwardContract(deps, tx, settlement);
  await lockContractPaymentCapacityRows(tx, settlement.contractId);
  settlement = await tx.settlement.findUnique({
    where: { id: settlement.id }
  });
  if (!settlement) {
    throw new NotFoundException("未找到结算记录，请刷新结算台账后重试");
  }
  await assertSettlementEffectiveOrRejectUpwardContract(deps, tx, settlement);
  const settlementContract = await tx.contract.findUnique({
    where: { id: settlement.contractId },
    select: { contractTypeKey: true, voidedAt: true }
  });
  if (!settlementContract) {
    throw new NotFoundException("未找到关联合同，请刷新合同台账后重试");
  }
  if (settlementContract.voidedAt) {
    throw new BadRequestException("关联合同已作废，不能发起付款申请");
  }
  const settlementContractVersion = await tx.contractVersion.findUnique({
    where: { id: settlement.contractVersionId },
    select: { signingSubjectType: true, settlementMode: true, draftData: true }
  });
  const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, settlement.contractId);
  if (isUpwardContractVersion(settlementContractVersion, takeoverRootDraftData)) {
    throw new BadRequestException("对上合同不产生对外付款申请，严禁发起对外付款");
  }
  if (
    !isSettlementRequiredContract(
      settlementContract.contractTypeKey,
      settlementContractVersion?.settlementMode
    ) &&
    !SETTLEMENT_PAYMENT_CONTRACT_TYPES.has(settlementContract.contractTypeKey ?? "")
  ) {
    throw new BadRequestException("该合同类型应从合同已冻结的付款阶段发起付款");
  }
  if (settlementContractVersion?.settlementMode === "direct_payment") {
    throw new BadRequestException("直接付款合同应按合同约定直接发起付款，不能从结算发起");
  }
  const paymentSubjectType = paymentSubjectForSigningSubject(
    normalizedInput.paymentSubjectType,
    settlementContractVersion?.signingSubjectType,
    settlementContractVersion?.draftData,
    takeoverRootDraftData
  );
  await assertHistoricalTakeoverPaymentReady(deps, tx, {
    contractId: settlement.contractId,
    contractVersionId: settlement.contractVersionId,
    sourceType: "settlement",
    actorUserId: applicantUserId
  });

  const existingApprovedOrPending = await tx.paymentRequest.findMany({
    where: {
      settlementId: settlement.id,
      status: {
        in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES]
      }
    }
  });
  const proxyPaidCents = await sumProjectProxyPaymentCents(tx, settlement.id);
  const contractDueAllocatedCents = await sumContractDueAllocatedCentsForSettlement(
    tx,
    settlement.id
  );
  const capacityView = calculateSettlementPaymentCapacityBigInt({
    payableAmountCents: settlement.payableAmountCents,
    actualPaidAmountCents: settlement.paidAmountCents,
    proxyPaidAmountCents:
      dbMoneyToBigInt(proxyPaidCents, "项目代付金额") +
      dbMoneyToBigInt(contractDueAllocatedCents, "合同到期付款分摊金额"),
    paymentRequests: existingApprovedOrPending
  });
  const capacity: PaymentCapacity = {
    payableAmountCents: settlement.payableAmountCents,
    approvedPendingPaymentCents: capacityView.outstandingPaymentCents,
    paidAmountCents:
      dbMoneyToBigInt(settlement.paidAmountCents, "结算已付金额") +
      dbMoneyToBigInt(proxyPaidCents, "项目代付金额") +
      dbMoneyToBigInt(contractDueAllocatedCents, "合同到期付款分摊金额")
  };

  deps.amount.assertCanRequest(capacity, normalizedInput.requestedAmountCents);
  await assertContractDuePaymentCapacity(tx, settlement, normalizedInput.requestedAmountCents);
  const payment = await persistPaymentSubmission(tx, {
    projectId: settlement.projectId,
    settlementId: settlement.id,
    sourceType: "settlement",
    paymentSubjectType,
    contractId: settlement.contractId,
    contractVersionId: settlement.contractVersionId,
    paymentTermsVersionId: settlement.paymentTermsVersionId,
    code: normalizedInput.code,
    status: "approval_pending",
    requestedAmountCents: normalizedInput.requestedAmountCents,
    approvedAmountCents: null,
    paidAmountCents: 0n,
    ...(optionalTrimmedText(normalizedInput.paymentMatter) ? { paymentMatter: optionalTrimmedText(normalizedInput.paymentMatter) } : {}),
    ...(optionalTrimmedText(normalizedInput.amountCalculationExplanation) ? { amountCalculationExplanation: optionalTrimmedText(normalizedInput.amountCalculationExplanation) } : {})
  }, revision);
  return finishPaymentSubmission(deps, tx, payment, applicantUserId, revision);
}

/**
 * 已签结算付款：只锁定“最近确认的一期”，金额上限按合同累计结算
 * （含负数、旧结算与历史起点）扣减全部已占用额度后计算。依据选择、
 * 合同/条款版本和金额校验全部在本事务内完成。
 */
async function createSignedSettlementPaymentRequest(
  deps: ContractSubmissionDependencies,
  tx: Prisma.TransactionClient,
  input: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  if (input.settlementId) {
    throw new BadRequestException("已签结算付款不能同时选择旧结算单");
  }
  if (!input.signedSettlementId) {
    throw new BadRequestException("请选择最近确认的已签结算后再发起付款申请");
  }

  const signedSettlement = await tx.signedContractSettlement.findUnique({
    where: { id: input.signedSettlementId }
  });
  if (!signedSettlement) {
    throw new NotFoundException("未找到已签结算记录，请刷新结算台账后重试");
  }
  if (signedSettlement.state !== "confirmed") {
    throw new ConflictException("当前已签结算尚未复核确认，不能发起付款申请");
  }
  if (signedSettlement.contractKind === "outside_fact") {
    return createOutsideFactSignedSettlementPaymentRequest(
      deps,
      tx,
      signedSettlement,
      input,
      applicantUserId,
      revision
    );
  }
  if (signedSettlement.contractKind !== SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND) {
    throw new BadRequestException("对上结算不产生对外付款申请，请从对上往来台账办理");
  }

  const contract = await tx.contract.findUnique({
    where: { id: signedSettlement.contractId },
    select: { projectId: true, contractTypeKey: true, voidedAt: true }
  });
  if (!contract) {
    throw new NotFoundException("未找到关联合同，请刷新合同台账后重试");
  }
  if (contract.projectId !== signedSettlement.projectId) {
    throw new BadRequestException("已签结算与关联合同的项目归属不一致，请先核对结算登记");
  }
  if (contract.voidedAt) {
    throw new BadRequestException("关联合同已作废，不能发起付款申请");
  }
  const contractVersion = await tx.contractVersion.findFirst({
    where: { contractId: signedSettlement.contractId, status: "effective" },
    orderBy: { versionNo: "desc" },
    select: { id: true, signingSubjectType: true, settlementMode: true, draftData: true }
  });
  if (!contractVersion) {
    throw new ConflictException("合同尚未归档生效，不能发起付款申请");
  }
  if (
    isDirectPaymentContract(contract.contractTypeKey, contractVersion.settlementMode) ||
    (!isSettlementRequiredContract(contract.contractTypeKey, contractVersion.settlementMode) &&
      !SETTLEMENT_PAYMENT_CONTRACT_TYPES.has(contract.contractTypeKey ?? ""))
  ) {
    throw new BadRequestException("该合同类型应按合同约定直接发起付款");
  }
  const paymentTermsVersion = await tx.paymentTermsVersion.findFirst({
    where: { contractId: signedSettlement.contractId, contractVersionId: contractVersion.id, status: "effective" },
    orderBy: { versionNo: "desc" },
    select: { id: true }
  });
  if (!paymentTermsVersion) {
    throw new BadRequestException("未找到已生效的付款条款，请先补齐合同付款条款");
  }
  const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, signedSettlement.contractId);
  const paymentSubjectType = paymentSubjectForSigningSubject(
    input.paymentSubjectType,
    contractVersion.signingSubjectType,
    contractVersion.draftData,
    takeoverRootDraftData
  );
  await assertHistoricalTakeoverPaymentReady(deps, tx, {
    contractId: signedSettlement.contractId,
    contractVersionId: contractVersion.id,
    sourceType: "signed_settlement",
    actorUserId: applicantUserId
  });

  await lockContractPaymentCapacityRows(tx, signedSettlement.contractId);
  const basis = await loadSignedSettlementPaymentBasis(tx, signedSettlement.contractId, {
    lock: true
  });
  if (basis.latestConfirmed.id !== signedSettlement.id) {
    throw new ConflictException(
      "付款只可选择最近确认的一期已签结算，请刷新结算依据后重新选择"
    );
  }
  if (input.requestedAmountCents > basis.remainingCents) {
    await recordPaymentCapacityBlocked(deps, tx, {
      actorUserId: applicantUserId,
      businessType: "contract",
      businessId: signedSettlement.contractId,
      reason: "signed_settlement_cumulative_exceeded",
      contractId: signedSettlement.contractId,
      signedSettlementId: signedSettlement.id,
      requestedAmountCents: input.requestedAmountCents,
      basis
    });
    throw new BadRequestException(
      `合同已签结算累计可付金额不足，当前最多可申请 ${formatMoneyCentsAsYuan(
        basis.remainingCents
      )} 元`
    );
  }

  const paymentMatter = optionalTrimmedText(input.paymentMatter);
  const amountCalculationExplanation = optionalTrimmedText(input.amountCalculationExplanation);
  if (paymentMatter !== null && amountCalculationExplanation === null) {
    throw new BadRequestException("本次付款事项和金额计算说明必须同时填写或同时留空");
  }

  const basisAt = new Date();
  const payment = await persistPaymentSubmission(tx, {
    projectId: signedSettlement.projectId,
    settlementId: null,
    signedSettlementId: signedSettlement.id,
    signedSettlementConfirmationNo: basis.latestConfirmed.confirmationNo,
    signedSettlementConfirmedYuan: basis.latestConfirmed.amountYuan,
    signedSettlementContractConfirmedYuan: basis.confirmedContractYuan,
    signedSettlementOccupiedCents: basis.occupiedCents,
    signedSettlementBasisAt: basisAt,
    sourceType: "signed_settlement",
    paymentSubjectType,
    contractId: signedSettlement.contractId,
    contractVersionId: contractVersion.id,
    paymentTermsVersionId: paymentTermsVersion.id,
    code: input.code,
    status: "approval_pending",
    requestedAmountCents: input.requestedAmountCents,
    approvedAmountCents: null,
    paidAmountCents: 0n,
    ...(paymentMatter ? { paymentMatter } : {}),
    ...(amountCalculationExplanation ? { amountCalculationExplanation } : {})
  }, revision);
  return finishPaymentSubmission(deps, tx, payment, applicantUserId, revision);
}

async function createContractDuePaymentRequest(
  deps: ContractSubmissionDependencies,
  tx: Prisma.TransactionClient,
  input: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  if (input.settlementId) {
    throw new BadRequestException("按合同应付款发起付款时不能选择结算，请从合同付款入口办理");
  }

  if (!input.contractVersionId) {
    throw new BadRequestException("请选择已归档生效的合同后再发起付款申请");
  }

  const contractVersion = await tx.contractVersion.findUnique({
    where: { id: input.contractVersionId },
    select: {
      id: true,
      contractId: true,
      status: true,
      amountCents: true,
      amountYuan: true,
      amountLimitType: true,
      effectiveAt: true,
      settlementMode: true,
      settlementModeConfirmedAt: true,
      settlementModeConfirmedByUserId: true,
      numericProtocolVersion: true,
      signingSubjectType: true,
      draftData: true
    }
  });
  if (!contractVersion) {
    throw new NotFoundException("未找到合同版本，请刷新合同台账后重试");
  }
  if (contractVersion.status !== "effective") {
    throw new ConflictException("当前合同尚未归档生效，不能发起付款申请");
  }
  const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, contractVersion.contractId);
  const paymentSubjectType = paymentSubjectForSigningSubject(
    input.paymentSubjectType,
    contractVersion.signingSubjectType,
    contractVersion.draftData,
    takeoverRootDraftData
  );
  const contract = await tx.contract.findUnique({
    where: { id: contractVersion.contractId },
    select: { projectId: true, contractTypeKey: true, voidedAt: true }
  });
  if (!contract) {
    throw new NotFoundException("未找到关联合同，请刷新合同台账后重试");
  }
  if (contract.voidedAt) {
    throw new BadRequestException("关联合同已作废，不能发起付款申请");
  }
  // `undefined` only exists in pre-migration test doubles. A persisted legacy
  // value is NULL and must be confirmed before ordinary contract-due payment.
  if (contractVersion.settlementMode !== undefined) {
    if (
      !isContractSettlementMode(contractVersion.settlementMode) ||
      !contractVersion.settlementModeConfirmedAt
    ) {
      throw new BadRequestException(
        "合同结算方式尚未由合同部主管确认，不能按合同发起应付款"
      );
    }
    if (contractVersion.settlementMode !== "direct_payment") {
      throw new BadRequestException("该合同已确认需要结算，应从生效结算发起付款");
    }
  } else if (
    contract.contractTypeKey !== "generic_contract" &&
    !isDirectPaymentContract(contract.contractTypeKey)
  ) {
    throw new BadRequestException("该合同类型应从生效结算发起付款");
  }
  const basisChanged = Boolean(revision?.basisChanged);
  const textAgreement = !input.paymentTermsStageId &&
    (revision && !basisChanged ? revision.draft.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS
      : isConfirmedTextAgreementContract(contract, contractVersion));
  if (!input.paymentTermsStageId && !textAgreement) {
    throw new BadRequestException("请选择合同已冻结的付款阶段");
  }
  if (textAgreement) await lockContractAdvancePaymentRows(tx, contractVersion.contractId);
  await assertHistoricalTakeoverPaymentReady(deps, tx, {
    contractId: contractVersion.contractId,
    contractVersionId: contractVersion.id,
    sourceType: "contract_due",
    actorUserId: applicantUserId
  });

  const paymentTermsVersion = await tx.paymentTermsVersion.findFirst({
    where: {
      ...((!textAgreement || (revision && !basisChanged)) && input.paymentTermsVersionId ? { id: input.paymentTermsVersionId } : {}),
      contractVersionId: contractVersion.id,
      status: "effective"
    },
    orderBy: { versionNo: "desc" }
  });
  if (!paymentTermsVersion) {
    throw new BadRequestException("未找到已生效的付款条款，请先补齐合同付款条款");
  }

  if (textAgreement && !revision && !input.paymentTermsVersionId) {
    throw new BadRequestException("请传入合同当前生效的付款条款版本编号，或刷新合同后重试");
  }

  if (textAgreement && input.paymentTermsVersionId && paymentTermsVersion.id !== input.paymentTermsVersionId) {
    throw new ConflictException("合同付款约定已变化，请重新核对后再申请");
  }
  if (textAgreement && (!revision || basisChanged)) {
    const actualStage = await tx.paymentTermsStage.findFirst({
      where: { paymentTermsVersionId: paymentTermsVersion.id }, select: { id: true }
    });
    if (actualStage) throw new BadRequestException("请选择合同已冻结的付款阶段");
    if (!paymentTermsVersion.originalText.trim()) throw new BadRequestException("合同缺少有效的付款约定");
    const agreement = await readTextPaymentAgreement(tx, {
      contractVersionId: contractVersion.id,
      paymentTermsVersionId: paymentTermsVersion.id,
      contractId: contractVersion.contractId,
      projectId: contract.projectId
    });
    if (
      !agreement ||
      ((!revision || input.expectedAgreementFingerprint) &&
        agreement.fingerprint !== input.expectedAgreementFingerprint)
    ) {
      throw new ConflictException("合同付款约定已变化，请重新核对后再申请");
    }
  }
  const paymentTermsStage = input.paymentTermsStageId ? await tx.paymentTermsStage.findUnique({
    where: { id: input.paymentTermsStageId },
    select: {
      id: true,
      paymentTermsVersionId: true,
      stageType: true,
      basis: true,
      ratioBps: true,
      fixedAmountCents: true,
      triggerAnchor: true,
      dueDays: true,
      allowsEarlyPayment: true,
      allowsInstallments: true
    }
  }) : null;
  if (!textAgreement) assertGenericContractPaymentStage(paymentTermsStage, paymentTermsVersion.id);
  const paymentMatter = optionalTrimmedText(input.paymentMatter);
  const amountCalculationExplanation = optionalTrimmedText(
    input.amountCalculationExplanation
  );
  const amountNature = directPaymentAmountNature(contractVersion);
  if (paymentMatter !== null && amountCalculationExplanation === null) {
    throw new BadRequestException(
      "本次付款事项和金额计算说明必须同时填写"
    );
  }
  if (
    (textAgreement || amountNature === "unlimited_total") &&
    (paymentMatter === null || amountCalculationExplanation === null)
  ) {
    throw new BadRequestException(
      textAgreement ? "按合同付款须填写本次付款事项和金额计算说明"
        : "无固定总价合同必须填写本次付款事项和金额计算说明"
    );
  }

  const effectiveContractLimit = await readDirectPaymentContractLimit(
    tx,
    contractVersion,
    contract.projectId
  );
  await assertDirectPaymentApplicationCapacity(
    tx,
    contractVersion,
    paymentTermsStage,
    input.requestedAmountCents,
    effectiveContractLimit
  );
  const payment = await persistPaymentSubmission(tx, {
    projectId: contract.projectId,
    settlementId: null,
    sourceType: "contract_due",
    paymentSubjectType,
    contractId: contractVersion.contractId,
    contractVersionId: contractVersion.id,
    paymentTermsVersionId: paymentTermsVersion.id,
    paymentTermsStageId: paymentTermsStage?.id ?? null,
    ...(textAgreement ? { contractDueBasis: PAYMENT_TEXT_AGREEMENT_BASIS } : {}),
    code: input.code,
    status: "approval_pending",
    requestedAmountCents: input.requestedAmountCents,
    approvedAmountCents: null,
    paidAmountCents: 0n,
    ...(paymentMatter ? { paymentMatter } : {}),
    ...(amountCalculationExplanation ? { amountCalculationExplanation } : {})
  }, revision);
  return finishPaymentSubmission(deps, tx, payment, applicantUserId, revision);
}

async function createContractAdvancePaymentRequest(
  deps: ContractSubmissionDependencies,
  tx: Prisma.TransactionClient,
  input: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  if (!input.contractVersionId) {
    throw new BadRequestException("请选择已归档生效的合同后再发起付款申请");
  }

  const contractVersion = await tx.contractVersion.findUnique({
    where: { id: input.contractVersionId },
    select: {
      id: true,
      contractId: true,
      status: true,
      amountCents: true,
      amountYuan: true,
      amountLimitType: true,
      numericProtocolVersion: true,
      draftData: true,
      effectiveAt: true,
      settlementMode: true,
      signingSubjectType: true
    }
  });
  if (!contractVersion) {
    throw new NotFoundException("未找到合同版本，请刷新合同台账后重试");
  }
  if (contractVersion.status !== "effective") {
    throw new ConflictException("当前合同尚未归档生效，不能发起付款申请");
  }
  if (!contractVersion.effectiveAt) {
    throw new ConflictException("合同生效日期缺失，不能发起预付款申请");
  }
  const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, contractVersion.contractId);
  const paymentSubjectType = paymentSubjectForSigningSubject(
    input.paymentSubjectType,
    contractVersion.signingSubjectType,
    contractVersion.draftData,
    takeoverRootDraftData
  );
  if (paymentSubjectType === "affiliate" && !revision) {
    throw new BadRequestException("施工企业合同预付款已停止新增申请");
  }
  await assertHistoricalTakeoverPaymentReady(deps, tx, {
    contractId: contractVersion.contractId,
    contractVersionId: contractVersion.id,
    sourceType: "contract_advance",
    actorUserId: applicantUserId
  });

  const contract = await tx.contract.findUnique({
    where: { id: contractVersion.contractId },
    select: { projectId: true, contractTypeKey: true, voidedAt: true }
  });
  if (!contract) {
    throw new NotFoundException("未找到关联合同，请刷新合同台账后重试");
  }
  if (contract.voidedAt) {
    throw new BadRequestException("关联合同已作废，不能发起付款申请");
  }
  if (
    contract.contractTypeKey !== "generic_contract" &&
    !isDirectPaymentContract(contract.contractTypeKey) &&
    !isSettlementRequiredContract(contract.contractTypeKey, contractVersion.settlementMode) &&
    !SETTLEMENT_PAYMENT_CONTRACT_TYPES.has(contract.contractTypeKey ?? "")
  ) {
    throw new BadRequestException("请先明确合同类型，再发起预付款申请");
  }

  await lockContractAdvancePaymentRows(tx, contractVersion.contractId);

  const paymentTermsVersion = await tx.paymentTermsVersion.findFirst({
    where: {
      ...(input.paymentTermsVersionId ? { id: input.paymentTermsVersionId } : {}),
      contractVersionId: contractVersion.id,
      status: "effective"
    },
    orderBy: { versionNo: "desc" }
  });
  if (!paymentTermsVersion) {
    throw new BadRequestException("未找到已生效的付款条款，请先补齐合同付款条款");
  }

  const paymentTermsStages = await tx.paymentTermsStage.findMany({
    where: {
      paymentTermsVersionId: paymentTermsVersion.id,
      stageType: "advance",
      basis: "contract_amount",
      triggerAnchor: "contract_effective"
    },
    select: {
      paymentTermsVersionId: true,
      stageType: true,
      basis: true,
      ratioBps: true,
      fixedAmountCents: true,
      triggerAnchor: true,
      dueDays: true
    }
  });

  const paymentMatter = optionalTrimmedText(input.paymentMatter);
  const amountCalculationExplanation = optionalTrimmedText(
    input.amountCalculationExplanation
  );
  if ((paymentMatter === null) !== (amountCalculationExplanation === null)) {
    throw new BadRequestException("本次付款事项和金额计算说明必须同时填写");
  }

  let extraAuditMetadata: Record<string, unknown> | undefined;
  if (paymentTermsStages.length > 0) {
    const existingAdvancePayments = await tx.paymentRequest.findMany({
      where: {
        contractId: contractVersion.contractId,
        ...(revision ? { id: { not: revision.draft.id } } : {}),
        sourceType: "contract_advance",
        status: { in: [...PROJECT_CASH_POOL_PAYMENT_STATUSES] }
      },
      select: {
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    });
    const historicalBalance = await confirmedHistoricalBalanceForContract(
      tx,
      contractVersion.contractId
    );
    const capacity = calculateContractAdvancePaymentCapacityBigInt({
      asOf: new Date(),
      contractAmountCents: dbMoneyToBigInt(contractVersion.amountCents, "合同金额"),
      contractEffectiveAt: contractVersion.effectiveAt,
      paymentTermsStages,
      paymentRequests: existingAdvancePayments,
      historicalBalance
    });

    if (input.requestedAmountCents > capacity.remainingCents) {
      throw new BadRequestException(
        `合同预付款当前可申请金额不足，当前最多可申请 ${formatMoneyCentsAsYuan(
          capacity.remainingCents > 0n ? capacity.remainingCents : 0n
        )} 元`
      );
    }

    const { warning } = await assertContractAdvanceTotalCapacity(tx, {
      contractId: contractVersion.contractId,
      projectId: contract.projectId,
      contractVersion,
      proposedAmountCents: input.requestedAmountCents,
      excludePaymentRequestId: revision?.draft.id
    });
    extraAuditMetadata = {
      advanceWarningExceeded: warning.exceedsThreshold,
      advanceCumulativeRatioBps: warning.cumulativeRatioBps,
      advanceContractAmountCents: warning.contractAmountCents
    };
  } else {
    // 第一期轻量版合同预付款（#559）：面向无结构化分期表的结算类合同，
    // 按有效合同总额（含已签补充协议）校验硬上限，并记录 30% 重点关注预警。
    if (
      isDirectPaymentContract(contract.contractTypeKey, contractVersion.settlementMode) ||
      (contract.contractTypeKey === "generic_contract" &&
        contractVersion.settlementMode !== "settlement_required")
    ) {
      throw new BadRequestException("按合同直接付款的合同请从「按合同付款约定直接付款」发起");
    }
    if (paymentMatter === null || amountCalculationExplanation === null) {
      throw new BadRequestException("合同预付款须填写本次付款事项和金额计算说明");
    }
    const { warning } = await assertContractAdvanceTotalCapacity(tx, {
      contractId: contractVersion.contractId,
      projectId: contract.projectId,
      contractVersion,
      proposedAmountCents: input.requestedAmountCents,
      excludePaymentRequestId: revision?.draft.id
    });
    extraAuditMetadata = {
      advanceWarningExceeded: warning.exceedsThreshold,
      advanceCumulativeRatioBps: warning.cumulativeRatioBps,
      advanceContractAmountCents: warning.contractAmountCents
    };
  }

  const payment = await persistPaymentSubmission(tx, {
    projectId: contract.projectId,
    settlementId: null,
    sourceType: "contract_advance",
    paymentSubjectType,
    contractId: contractVersion.contractId,
    contractVersionId: contractVersion.id,
    paymentTermsVersionId: paymentTermsVersion.id,
    code: input.code,
    status: "approval_pending",
    requestedAmountCents: input.requestedAmountCents,
    approvedAmountCents: null,
    paidAmountCents: 0n,
    ...(paymentMatter === null || amountCalculationExplanation === null
      ? {}
      : { paymentMatter, amountCalculationExplanation })
  }, revision);
  return finishPaymentSubmission(
    deps,
    tx,
    payment,
    applicantUserId,
    revision,
    extraAuditMetadata
  );
}

async function createOutsideFactSignedSettlementPaymentRequest(
  deps: ContractSubmissionDependencies,
  tx: Prisma.TransactionClient,
  signedSettlement: {
    id: string;
    projectId: string;
    contractId: string;
    confirmationNo: bigint | null;
    amountYuan: Prisma.Decimal | null;
  },
  input: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  if (input.paymentSubjectType && input.paymentSubjectType !== "affiliate") {
    throw new BadRequestException("表外合同付款需求必须由施工企业对外支付，不能选择我方出纳主体");
  }
  const affiliateContractLedgerId = signedSettlement.contractId;
  await lockAffiliateContractPaymentCapacityRows(
    tx,
    signedSettlement.projectId,
    affiliateContractLedgerId
  );
  const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
    projectId: signedSettlement.projectId,
    affiliateContractLedgerId,
    excludePaymentRequestId: revision?.draft.id
  });
  if (snapshot.latestConfirmedSignedSettlement?.id !== signedSettlement.id) {
    throw new ConflictException(
      "表外已签结算付款只可选择最近确认的一期已签结算，请刷新结算依据后重新选择"
    );
  }
  assertAffiliateSettlementPaymentCapacity(snapshot, input.requestedAmountCents, "申请");

  const paymentMatter = optionalTrimmedText(input.paymentMatter);
  const amountCalculationExplanation = optionalTrimmedText(input.amountCalculationExplanation);
  if (paymentMatter !== null && amountCalculationExplanation === null) {
    throw new BadRequestException("本次付款事项和金额计算说明必须同时填写或同时留空");
  }

  const basisAt = new Date();
  const payment = await persistPaymentSubmission(
    tx,
    {
      projectId: signedSettlement.projectId,
      settlementId: null,
      signedSettlementId: signedSettlement.id,
      signedSettlementConfirmationNo: snapshot.latestConfirmedSignedSettlement.confirmationNo,
      signedSettlementConfirmedYuan: snapshot.latestConfirmedSignedSettlement.amountYuan,
      signedSettlementContractConfirmedYuan: snapshot.confirmedSignedSettlementsYuan,
      signedSettlementOccupiedCents:
        snapshot.actualPaidCents +
        snapshot.proxyPaidCents +
        snapshot.outstandingPaymentRequestCents,
      signedSettlementBasisAt: basisAt,
      sourceType: "signed_settlement",
      paymentSubjectType: "affiliate",
      contractId: null,
      contractVersionId: null,
      paymentTermsVersionId: null,
      affiliateContractFactId: snapshot.originalFactId,
      affiliateContractLedgerId: snapshot.ledgerId,
      affiliateSettlementFactId: null,
      code: input.code,
      status: "approval_pending",
      requestedAmountCents: input.requestedAmountCents,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      ...(paymentMatter ? { paymentMatter } : {}),
      ...(amountCalculationExplanation ? { amountCalculationExplanation } : {})
    },
    revision
  );
  return finishPaymentSubmission(deps, tx, payment, applicantUserId, revision, {
    affiliateContractSourceMode: snapshot.sourceMode,
    affiliateExecutionKind: "construction_enterprise_direct_payment"
  });
}

async function createAffiliateSettlementFactPaymentRequest(
  deps: ContractSubmissionDependencies,
  tx: Prisma.TransactionClient,
  input: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  if (input.paymentSubjectType && input.paymentSubjectType !== "affiliate") {
    throw new BadRequestException("表外合同付款需求必须由施工企业对外支付，不能选择我方出纳主体");
  }
  if (!input.affiliateContractFactId || !input.affiliateSettlementFactId) {
    throw new BadRequestException("请选择已确认的表外合同与表外结算后再发起施工企业付款需求");
  }
  const [contractFact, settlementFact] = await Promise.all([
    tx.projectAffiliateContractFact.findUnique({
      where: { id: input.affiliateContractFactId }
    }),
    tx.projectAffiliateSettlementFact.findUnique({
      where: { id: input.affiliateSettlementFactId }
    })
  ]);
  if (!contractFact || contractFact.status !== "confirmed" || contractFact.entryKind !== "original") {
    throw new BadRequestException("所选表外合同尚未确认生效，不能发起施工企业付款需求");
  }
  if (
    !settlementFact ||
    settlementFact.status !== "confirmed" ||
    settlementFact.projectId !== contractFact.projectId ||
    settlementFact.contractLedgerId !== contractFact.ledgerId ||
    settlementFact.affiliateCompanyContractId !== null
  ) {
    throw new BadRequestException("所选表外结算未确认或与当前表外合同不匹配，不能发起付款需求");
  }

  await lockAffiliateContractPaymentCapacityRows(tx, contractFact.projectId, contractFact.ledgerId);
  const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
    projectId: contractFact.projectId,
    affiliateContractLedgerId: contractFact.ledgerId,
    excludePaymentRequestId: revision?.draft.id
  });
  assertAffiliateSettlementPaymentCapacity(snapshot, input.requestedAmountCents, "申请");

  const paymentMatter = optionalTrimmedText(input.paymentMatter);
  const amountCalculationExplanation = optionalTrimmedText(input.amountCalculationExplanation);
  if (paymentMatter !== null && amountCalculationExplanation === null) {
    throw new BadRequestException("本次付款事项和金额计算说明必须同时填写或同时留空");
  }

  const payment = await persistPaymentSubmission(
    tx,
    {
      projectId: contractFact.projectId,
      settlementId: null,
      signedSettlementId: null,
      sourceType: "affiliate_settlement_fact",
      paymentSubjectType: "affiliate",
      contractId: null,
      contractVersionId: null,
      paymentTermsVersionId: null,
      affiliateContractFactId: snapshot.originalFactId,
      affiliateContractLedgerId: snapshot.ledgerId,
      affiliateSettlementFactId: settlementFact.id,
      code: input.code,
      status: "approval_pending",
      requestedAmountCents: input.requestedAmountCents,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      ...(paymentMatter ? { paymentMatter } : {}),
      ...(amountCalculationExplanation ? { amountCalculationExplanation } : {})
    },
    revision
  );
  return finishPaymentSubmission(deps, tx, payment, applicantUserId, revision, {
    affiliateContractSourceMode: snapshot.sourceMode,
    affiliateExecutionKind: "construction_enterprise_direct_payment"
  });
}

async function createAffiliateDirectPaymentRequest(
  deps: ContractSubmissionDependencies,
  tx: Prisma.TransactionClient,
  input: NormalizedCreatePaymentRequest,
  applicantUserId?: string,
  revision?: PaymentRevision
) {
  if (input.paymentSubjectType && input.paymentSubjectType !== "affiliate") {
    throw new BadRequestException("表外合同付款需求必须由施工企业对外支付，不能选择我方出纳主体");
  }
  if (!input.affiliateContractFactId) {
    throw new BadRequestException("请选择已确认的直接付款表外合同后再发起申请");
  }
  const paymentMatter = optionalTrimmedText(input.paymentMatter);
  const amountCalculationExplanation = optionalTrimmedText(input.amountCalculationExplanation);
  if (!paymentMatter || !amountCalculationExplanation) {
    throw new BadRequestException("直接付款表外合同申请付款须填写本次付款事项和金额计算说明");
  }
  const contractFact = await tx.projectAffiliateContractFact.findUnique({
    where: { id: input.affiliateContractFactId }
  });
  if (!contractFact || contractFact.status !== "confirmed" || contractFact.entryKind !== "original") {
    throw new BadRequestException("所选表外合同尚未确认生效，不能发起施工企业付款需求");
  }

  await lockAffiliateContractPaymentCapacityRows(tx, contractFact.projectId, contractFact.ledgerId);
  const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
    projectId: contractFact.projectId,
    affiliateContractLedgerId: contractFact.ledgerId,
    excludePaymentRequestId: revision?.draft.id
  });
  assertAffiliateDirectPaymentCapacity(snapshot, input.requestedAmountCents, "申请");

  const payment = await persistPaymentSubmission(
    tx,
    {
      projectId: contractFact.projectId,
      settlementId: null,
      signedSettlementId: null,
      sourceType: "affiliate_direct_payment",
      paymentSubjectType: "affiliate",
      contractId: null,
      contractVersionId: null,
      paymentTermsVersionId: null,
      affiliateContractFactId: snapshot.originalFactId,
      affiliateContractLedgerId: snapshot.ledgerId,
      affiliateSettlementFactId: null,
      code: input.code,
      status: "approval_pending",
      requestedAmountCents: input.requestedAmountCents,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      paymentMatter,
      amountCalculationExplanation
    },
    revision
  );
  return finishPaymentSubmission(deps, tx, payment, applicantUserId, revision, {
    affiliateContractSourceMode: snapshot.sourceMode,
    affiliateExecutionKind: "construction_enterprise_direct_payment"
  });
}
