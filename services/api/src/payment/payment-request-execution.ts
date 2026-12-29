import {
  acquireContributorLock,
  normalizeOutboundLoanOffsetInput,
  persistOutboundLoanOffsetInTx,
  prepareOutboundLoanOffsetInTx,
  type PersistedOutboundLoanOffsetReceipt,
  type PreparedOutboundLoanOffset
} from "./payment-outbound-loan-offset";
import { parseOptionalAttachedBankFeeCents } from "../fund-account/bank-fee-attached-helpers";
import { assertContractAdvanceCapacityForExistingPayment } from "./contract-advance-capacity";
import { PAYMENT_TEXT_AGREEMENT_BASIS } from "./payment-text-agreement";
import { currentPublicCashCustodian } from "../fund-account/public-cash-custodian";
import {
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability,
  type PaymentExecutionAuthorityResult
} from "./payment-execution-authority";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects
} from "./payment-remaining-void.helper";
import { registeredPaymentInstalled } from "../database/registered-payment-catalog";
import {
  confirmRegisteredContractHistory,
  lockRegisteredContractHistoryRevision,
  registeredContractHistoryBasis
} from "./registered-payment-contract-history";
import { currentRegisteredPaymentApproval } from "./registered-payment-approval";
import {
  registeredOriginalPaymentResults,
  resolveRegisteredExistingSource
} from "./registered-payment-existing-source";
import { readRegisteredCompanyOwnedSources } from "../fund-account/registered-company-owned-fund-source";
import {
  appendRegisteredFunding,
  appendRegisteredIntercompany,
  assertRegisteredPaymentActor,
  enforceRegisteredPaymentAdvanceConstraints,
  prepareRegisteredFunding
} from "./registered-payment-funding";
import { RecordRegisteredPaymentExecutionDto } from "./dto/record-registered-payment-execution.dto";
import { chinaDateOnly, requiredPastChinaDate } from "@jiangkong/shared-domain";
import { requireContractBankEvent, claimContractBankEvent } from "../contract-ledger/contract-bank-event";
import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canCreatePaymentFromSettlementStatus, SettlementStatus } from "@jiangkong/shared-domain";
import {
  assertContractNotUpward,
  isUpwardContractVersion,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";
import { currentRegisteredPaymentDomain } from "./registered-payment-domain";
import { isPostgresSerializationFailure } from "../project/project-operating-constraint";
import { PAYMENT_EXECUTION_SOURCE_TYPE } from "./payment-operating-source.adapter";
import { mapBigIntMoneyFieldsToApi, moneyCentsToApi } from "../money/decimal-money";
import type { RecordPaymentExecutionDto } from "./dto/record-payment-execution.dto";
import { assertCurrentProjectFinanceStaff, loadActorRoleKeys } from "./payment-request-access";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import {
  assertHistoricalTakeoverPaymentReady,
  assertSignedSettlementPaymentExecutionCapacity,
  assertTextAgreementCapacity,
  lockContractAdvancePaymentRows,
  lockContractPaymentCapacityRows,
  sumContractDueAllocatedCentsForSettlement,
  sumProjectProxyPaymentCents
} from "./payment-request-capacity";
import {
  formatYuan,
  lockPaymentRequestForUpdate,
  paymentPostResponseToApi,
  type PaymentRequestDependencies,
  positiveMoneyCents
} from "./payment-request-common";
import { createContractDuePaymentExecutionAllocations } from "./payment-request-execution-allocation";
import {
  assertPaymentExecutionReceiptReplay,
  lockPaymentExecutionReceipt,
  matchesRegisteredPaymentExecution,
  type NormalizedWagePayableBinding,
  type PaymentExecutionFactRow,
  paymentPrismaErrorCode,
  readCommittedRegisteredPayment,
  readRegisteredPaymentReceiptStatus,
  registeredPaymentResultUnconfirmed,
  resolveConcurrentPaymentExecution
} from "./payment-request-execution-receipt";
import {
  assertGlobalFinanceDirectorUser,
  assertInactiveDirectoryContinuation,
  assertInactiveOriginalCompanyReference,
  normalizePayerAttestation,
  persistPayerAttestation
} from "./payment-request-payer-attestation";

type PaymentRequestExecutionDependencies = Pick<
  PaymentRequestDependencies,
  "audit" |
  "auth" |
  "bankFees" |
  "files" |
  "operatingSources" |
  "prisma" |
  "projectFunding" |
  "sharedAllocations" |
  "takeoverBalances"
>;

type WagePaymentExecutionResponse = Readonly<{
  id?: never;
  amountCents: string;
  paidAt: Date;
  paymentSubjectType: string;
}>;

function wagePaymentExecutionResponseToApi(
  value: PaymentExecutionFactRow
): WagePaymentExecutionResponse {
  const response = mapBigIntMoneyFieldsToApi(value, ["amountCents"]) as Record<
    string,
    unknown
  >;
  return {
    amountCents: String(response.amountCents),
    paidAt: response.paidAt as Date,
    paymentSubjectType: String(response.paymentSubjectType)
  };
}

function normalizeWagePayableBindings(
  bindings: RecordPaymentExecutionDto["wagePayableBindings"] | undefined
): readonly NormalizedWagePayableBinding[] {
  if (!bindings?.length) return [];
  const seen = new Set<string>();
  return bindings.map((binding) => {
    const payableRef = binding.payableRef?.trim();
    if (!payableRef || seen.has(payableRef)) {
      throw new BadRequestException("工资债权关联必须引用不重复的应付引用");
    }
    seen.add(payableRef);
    return {
      payableRef,
      amountCents: positiveMoneyCents(
        binding.amountCents,
        "工资债权关联金额必须大于 0"
      )
    };
  });
}

async function lockSettlementForPaymentExecution(
  tx: Prisma.TransactionClient,
  settlementId: string
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Settlement"
      WHERE "id" = ${settlementId}
      FOR UPDATE
    `);
}

export async function registeredExecutionOptions(deps: Pick<PaymentRequestDependencies, "prisma">, paymentId: string, actorUserId: string, includeProjectAdvance = false) {
  if (!deps.prisma) throw new ConflictException("付款登记服务暂不可用");
  return deps.prisma.$transaction(async tx => {
    const roles = await assertRegisteredPaymentActor(tx,actorUserId);
    const payment = await tx.paymentRequest.findUnique({where:{id:paymentId}});
    if (!payment || payment.paymentSubjectType !== "our_company" || !["approved_pending_payment","partially_paid"].includes(payment.status)) throw new ConflictException("当前申请暂不能登记实际付款，请刷新共同待办");
    if (payment.remainingWithdrawnCents != null) throw new ConflictException("原付款申请的未付金额已撤回");
    if (!(await currentRegisteredPaymentDomain(tx,payment.id)).supportedDomain) throw new ConflictException("当前付款不属于统一实付办理范围，请经原业务权限入口核验");
    if (!(await registeredPaymentInstalled(tx))) throw new ConflictException("统一实付尚未启用，请通过原付款入口办理");
    const round = await currentRegisteredPaymentApproval(tx,payment.id);
    if (!round || round.status !== "approved") throw new ConflictException("当前付款审批尚未通过，请刷新共同待办");
    if (!payment.contractId || !payment.contractVersionId) {
      throw new ConflictException("付款申请的合同与冻结主体依据不完整");
    }
    const version = await tx.contractVersion.findUnique({where:{id:payment.contractVersionId}});
    const contract = await tx.contract.findUnique({where:{id:payment.contractId}});
    const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, payment.contractId);
    if (
      !version ||
      !contract ||
      version.contractId !== contract.id ||
      contract.projectId !== payment.projectId ||
      version.signingSubjectType !== "our_company" ||
      isUpwardContractVersion(version, takeoverRootDraftData)
    ) {
      throw new ConflictException("付款申请的合同与冻结主体依据不完整");
    }
    const ownershipReadsEnabled = includeProjectAdvance &&
      (await tx.$queryRaw<Array<{ usable: boolean }>>`SELECT
          coalesce(has_function_privilege(to_regprocedure('public.jg_registered_fund_source_ownership(text[])'), 'EXECUTE'), false)
          AND coalesce(has_table_privilege(to_regclass('public."RegisteredFundCompanyOwnedReceipt"'), 'SELECT'), false)
          AND coalesce(has_table_privilege(to_regclass('public."RegisteredPaymentProjectAdvance"'), 'INSERT'), false) AS usable`)[0]?.usable === true;
    const companyCapability = resolveCompanyExecutionCapability(roles);
    const hasComprehensiveDirector = roles.includes("comprehensive_director");
    const accounts = [];
    for (const account of await tx.registeredFundAccount.findMany({
      orderBy: { scopeKey: "asc" },
      select: { id: true, scopeKey: true, kind: true, companyEntityId: true }
    })) {
      const registration = await tx.fundAccountBalanceRegistration.findFirst({where:{accountId:account.id,status:"confirmed"},orderBy:{version:"desc"}});
      const company = account.companyEntityId ? await tx.companyEntity.findUnique({where:{id:account.companyEntityId}}) : null;
      let reason = registration ? null : "账户尚未登记有效核对余额";
      let accountExecutionMode: "cashier" | "public_cash_custodian" | "director_proxy" | null = null;
      let requiresDirectorProxyReason = false;
      if (account.kind === "public_cash") {
        const custodian = await currentPublicCashCustodian(tx, account.id);
        if (!hasComprehensiveDirector) {
          reason = "公共现金账户仅限现任公共现金保管人（综合部主管）办理实付，财务人员不可操作公共现金";
        } else if (!custodian || custodian !== actorUserId) {
          reason = "当前公共现金操作由具名保管人办理";
        } else {
          accountExecutionMode = "public_cash_custodian";
        }
      } else {
        if (!companyCapability.canExecute) {
          reason = "公司对公账户仅限出纳办理或财务主管填写代办原因后代办";
        } else {
          accountExecutionMode = companyCapability.executionMode;
          requiresDirectorProxyReason = companyCapability.requiresDirectorProxyReason;
        }
        if (!company) reason = "账户公司档案不可用，请核对原资料";
      }
      if (company?.isActive === false) {
        if (company.id !== version.companyEntityIdSnapshot) reason = "停用公司不能新选为代付主体";
        else {
          try {
            await assertInactiveOriginalCompanyReference(tx,{
              status:payment.status,projectId:payment.projectId,contractProjectId:contract.projectId,contractVersionStatus:version.status,
              companyEntityVersionId:version.companyEntityVersionId,companyEntityIdSnapshot:version.companyEntityIdSnapshot,
              companyEntityNameSnapshot:version.companyEntityNameSnapshot,companyEntityCreditCodeSnapshot:version.companyEntityCreditCodeSnapshot
            });
          } catch (error) {
            if (!(error instanceof ConflictException)) throw error;
            reason = error.message;
          }
        }
      }
      let projectAdvanceSourceBatchIds: string[] | undefined;
      if (ownershipReadsEnabled && !reason && registration && company?.isActive && company.id === version.companyEntityIdSnapshot) {
        const eligible = await tx.fundAccountSourceBatch.findMany({
          where: { registrationId: registration.id, projectStatus: "pending" }, select: { id: true }
        });
        const ownership = await readRegisteredCompanyOwnedSources(tx, eligible.map(row => row.id));
        projectAdvanceSourceBatchIds = eligible.filter(row => ownership.get(row.id) === company.id).map(row => row.id);
      }
      accounts.push({
        scopeKey:account.scopeKey,
        name:account.kind === "public_cash" ? "公共现金" : company?.id === version.companyEntityIdSnapshot ? version.companyEntityNameSnapshot ?? "原付款公司" : company?.name ?? "公司资料待核对",
        eligible:reason === null,
        reason,
        currentRegistrationId:registration?.id ?? null,
        executionMode: reason === null ? accountExecutionMode : null,
        requiresDirectorProxyReason: reason === null ? requiresDirectorProxyReason : false,
        ...(projectAdvanceSourceBatchIds ? { projectAdvanceSourceBatchIds } : {})
      });
    }
    const contractHistoryBasis = await registeredContractHistoryBasis(tx,payment.contractId);
    const originalResults = await registeredOriginalPaymentResults(tx,payment.id);
    const remainingAmountCents = (payment.approvedAmountCents??payment.requestedAmountCents)-payment.paidAmountCents;
    const anyEligibleAccount = accounts.some(account => account.eligible);
    return {
      paymentId:payment.id,
      code:payment.code,
      projectId:payment.projectId,
      expectedPaymentUpdatedAt:payment.updatedAt.toISOString(),
      paidAmountCents:payment.paidAmountCents.toString(),
      remainingAmountCents:remainingAmountCents.toString(),
      canRegisterPayment:remainingAmountCents>0n && anyEligibleAccount,
      executionMode: companyCapability.executionMode ?? (hasComprehensiveDirector ? "public_cash_custodian" : null),
      requiresDirectorProxyReason: companyCapability.requiresDirectorProxyReason,
      accounts,
      originalResults,
      contractHistoryBasis
    };
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}

export async function executePayment(
  deps: PaymentRequestExecutionDependencies,
  paymentId: string,
  actorUserId: string,
  input: RecordPaymentExecutionDto,
  registered?: RecordRegisteredPaymentExecutionDto
) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款实付登记服务暂不可用，请稍后重试或联系管理员");
  }
  if (!registered && (!deps.files || !deps.projectFunding)) {
    throw new ServiceUnavailableException("付款实付登记依赖服务暂不可用，请稍后重试或联系管理员");
  }

  const amountCents = positiveMoneyCents(input.amountCents, "实付金额必须大于 0");
  const normalizedOffset = normalizeOutboundLoanOffsetInput(
    registered?.outboundLoanOffset ?? input.outboundLoanOffset,
    amountCents
  );
  const cashPaidCents = normalizedOffset ? normalizedOffset.cashPaidCents : amountCents;
  const isZeroCashFullOffset = normalizedOffset !== null && cashPaidCents === 0n;
  const wagePayableBindings = normalizeWagePayableBindings(input.wagePayableBindings);
  const payerAttestation = normalizePayerAttestation(input.payerAttestation);
  const observationSelectionRef = input.observationSelectionRef?.trim() || null;
  if (observationSelectionRef && !payerAttestation) {
    throw new BadRequestException(
      "认领银行流水的付款执行必须提交服务端付款账户核验引用"
    );
  }
  if (observationSelectionRef && !deps.sharedAllocations) {
    throw new ServiceUnavailableException("付款执行共享分配服务暂不可用，请稍后重试");
  }
  const wageBindingTotalCents = wagePayableBindings.reduce(
    (total, binding) => total + binding.amountCents,
    0n
  );
  if (wagePayableBindings.length > 0 && wageBindingTotalCents !== amountCents) {
    throw new BadRequestException("工资债权关联金额必须完整等于本次实付金额");
  }
  if (registered && isZeroCashFullOffset) {
    const bankFeeCents = parseOptionalAttachedBankFeeCents(registered.bankFeeCents);
    if (bankFeeCents > 0n) {
      throw new BadRequestException("全额抵扣实打 0 元不涉及银行打款，不能登记随单银行手续费");
    }
    if (registered.sourceAllocations && registered.sourceAllocations.length > 0) {
      throw new BadRequestException("全额抵扣实打 0 元不扣减资金账户余额，不能填写资金来源分摊");
    }
    if (registered.confirmedProjectAdvance) {
      throw new BadRequestException("全额抵扣实打 0 元不涉及项目垫资，请勿提交项目垫资确认");
    }
  }
  const idempotencyKey = input.idempotencyKey?.trim().toLowerCase();
  if (
    !idempotencyKey ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      idempotencyKey
    )
  ) {
    throw new BadRequestException("付款实付登记幂等键必须是 UUID");
  }
  const expectedPaymentUpdatedAt = new Date(input.expectedPaymentUpdatedAt);
  if (Number.isNaN(expectedPaymentUpdatedAt.getTime())) {
    throw new BadRequestException("预期付款申请版本格式不正确");
  }

  const rawVoucherFileId = input.voucherFileId?.trim() ?? "";
  const voucherFileId: string | null = registered
    ? null
    : rawVoucherFileId || null;
  if (!registered && cashPaidCents > 0n && !voucherFileId) {
    throw new BadRequestException("登记实付必须上传付款凭证");
  }

  if (!input.confirmationPassword?.trim()) {
    throw new BadRequestException("登记实付需要当前登录密码确认");
  }

  const voidRemainingAfterPayment =
    input.voidRemainingAfterPayment === true ||
    registered?.voidRemainingAfterPayment === true;
  const voidRemainingReason = (
    input.voidRemainingReason ??
    registered?.voidRemainingReason ??
    ""
  ).trim();
  if (
    voidRemainingAfterPayment &&
    (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)
  ) {
    throw new BadRequestException("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
  }

  let paidAt: Date;
  try { paidAt = requiredPastChinaDate(input.paidAt, "实付日期"); }
  catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "实付日期格式不正确，请核对实际日期"); }

  if (!deps.auth) {
    throw new ServiceUnavailableException("登记实付确认服务暂不可用，请稍后重试或联系管理员");
  }

  const files = deps.files;
  const projectFunding = deps.projectFunding;
  const registeredCoordinates = { idempotencyKey, paymentId, actorUserId, amountCents, paidAt };

  const hasPreCheckPrisma =
    typeof (deps.prisma as unknown as { paymentExecution?: { findUnique?: unknown } })?.paymentExecution?.findUnique === "function" &&
    typeof (deps.prisma as unknown as { paymentRequest?: { findFirst?: unknown } })?.paymentRequest?.findFirst === "function";
  let skipPasswordForReplay = false;
  if (hasPreCheckPrisma) {
    if (
      registered &&
      typeof (deps.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
    ) {
      await assertRegisteredPaymentActor(deps.prisma as unknown as Prisma.TransactionClient, actorUserId);
    }
    if (registered?.existingSource && registered.confirmedProjectAdvance) {
      throw new BadRequestException("复核原实付时不能同时确认新的项目垫资");
    }
    const existingExecution = registered
      ? null
      : await deps.prisma.paymentExecution.findUnique({ where: { idempotencyKey } });
    if (existingExecution) {
      skipPasswordForReplay = true;
    } else if (!registered?.existingSource) {
      const prePayment = await deps.prisma.paymentRequest.findFirst({
        where: { OR: [{ id: paymentId }, { code: paymentId }] },
        select: {
          id: true,
          projectId: true,
          paymentSubjectType: true,
          contractId: true,
          contractVersionId: true,
          updatedAt: true,
          remainingWithdrawnCents: true,
          status: true
        }
      });
      if (prePayment === null) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }
      if (prePayment) {
        const preCheckDirectorProxyReason =
          input.directorProxyReason?.trim() ||
          (isZeroCashFullOffset
            ? `全额抵扣办理：${normalizedOffset!.offsetNote}`.slice(0, 500)
            : normalizedOffset?.crossPartyBasis
              ? `跨名抵扣办理：${normalizedOffset.crossPartyBasis}`.slice(0, 500)
              : undefined);
        if (
          !registered &&
          prePayment.projectId &&
          typeof (deps.prisma as unknown as { projectMember?: { findMany?: unknown } })?.projectMember?.findMany === "function" &&
          typeof (deps.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
        ) {
          await assertCurrentProjectFinanceStaff(
            deps.prisma as unknown as Prisma.TransactionClient,
            actorUserId,
            prePayment.projectId,
            preCheckDirectorProxyReason
          );
        }
        if (
          voidRemainingAfterPayment &&
          prePayment.projectId &&
          typeof (deps.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
        ) {
          const preVoidProjectRoles =
            typeof (deps.prisma as unknown as { projectMember?: { findMany?: unknown } })?.projectMember?.findMany === "function"
              ? await loadActorRoleKeys(
                  deps.prisma as unknown as Prisma.TransactionClient,
                  actorUserId,
                  prePayment.projectId
                )
              : [];
          await assertVoidRemainingAuthority(
            deps.prisma as unknown as Prisma.TransactionClient,
            {
              actorUserId,
              channel: "company",
              projectRoles: preVoidProjectRoles
            }
          );
        }
        if (wagePayableBindings.length > 0) {
          throw new GoneException("付款登记已停止新增工资应付关联，可查询历史记录");
        }
        if (observationSelectionRef) {
          throw new BadRequestException("只有完整关联已确认工资应付的付款执行才能认领银行流水");
        }
        if (prePayment.paymentSubjectType === "affiliate") {
          throw new BadRequestException("施工企业付款申请不得登记我方实际付款，请登记施工企业外部付款事实");
        }
        if (
          typeof prePayment.paymentSubjectType === "string" &&
          prePayment.paymentSubjectType !== "our_company"
        ) {
          throw new BadRequestException("付款申请或合同版本不是我方付款主体，不能登记实际付款");
        }
        if (typeof prePayment.status === "string" && (!prePayment.contractId || !prePayment.contractVersionId)) {
          throw new ConflictException("付款申请缺少关联合同或版本信息，不能登记实际付款");
        }
        if (!registered && prePayment.updatedAt instanceof Date && prePayment.updatedAt.getTime() !== expectedPaymentUpdatedAt.getTime()) {
          throw new ConflictException("付款申请已变化，请刷新后重试");
        }
        if (prePayment.remainingWithdrawnCents != null) {
          throw new ConflictException("原付款申请的未付金额已撤回");
        }
        if (
          typeof prePayment.status === "string" &&
          !(registered ? ["approved_pending_payment", "partially_paid", "paid"] : ["approved_pending_payment", "partially_paid"]).includes(prePayment.status)
        ) {
          throw new ConflictException(paymentExecutionBlockedMessage(prePayment.status));
        }
      }
    }
  }

  // Run off-thread bcrypt OUTSIDE the Serializable DB transaction (avoiding both CPU-in-tx
  // and the missing-`tx` pool self-deadlock on line 330), while deferring errors until the exact
  // post-replay check point inside `tx` where `passwordHash` is re-verified atomically.
  const assertPasswordInTx = skipPasswordForReplay
    ? null
    : await prepareDeferredOutOfTxPasswordCheck(
        deps.auth,
        actorUserId,
        input.confirmationPassword,
        { passTxToLegacyMock: Boolean(registered) }
      );
  const assertOffsetPasswordInTx =
    skipPasswordForReplay ||
    !normalizedOffset?.confirmationPassword ||
    normalizedOffset.confirmationPassword === input.confirmationPassword
      ? null
      : await prepareDeferredOutOfTxPasswordCheck(
          deps.auth,
          actorUserId,
          normalizedOffset.confirmationPassword,
          { passTxToLegacyMock: Boolean(registered) }
        );

  let persistedOffsetReceipt: PersistedOutboundLoanOffsetReceipt | null = null;

  try {
    const execution = await deps.prisma.$transaction(async (tx) => {
      await lockPaymentExecutionReceipt(tx, idempotencyKey);
      const paymentExecutionClient = tx.paymentExecution as unknown as {
        findUnique(args: {
          where: { idempotencyKey: string };
        }): Promise<PaymentExecutionFactRow | null>;
        create(args: {
          data: Record<string, unknown>;
        }): Promise<PaymentExecutionFactRow>;
      };
      const existingExecution = await paymentExecutionClient.findUnique({
        where: { idempotencyKey }
      });
      const registeredRoles = registered ? await assertRegisteredPaymentActor(tx, actorUserId) : null;
      if (registered?.existingSource && registered.confirmedProjectAdvance) {
        throw new BadRequestException("复核原实付时不能同时确认新的项目垫资");
      }
      if (registered?.existingSource) {
        const proof = await resolveRegisteredExistingSource(tx,paymentId,registered.existingSource.type,registered.existingSource.id);
        if (proof.source.version !== registered.existingSource.expectedVersion || proof.source.fingerprint !== registered.existingSource.expectedFingerprint) throw new ConflictException("历史来源版本已变化，请重新核验原结果");
        if (!proof.samePaymentRequest) throw new ConflictException("已计历史但未建立同一申请关联，请核对原历史记录，不能重复登记付款");
        if (!("originalResultKey" in proof) || proof.originalResultKey !== idempotencyKey || proof.amountCents !== amountCents.toString() || proof.paidAt !== chinaDateOnly(paidAt) || !existingExecution || existingExecution.id !== proof.originalExecutionId || existingExecution.paymentRequestId !== paymentId) throw new ConflictException("历史实付只可使用原请求查看原结果，不能换键或变更金额日期重复登记");
        return existingExecution;
      }
      if (existingExecution && registered) {
        const receiptStatus = await readRegisteredPaymentReceiptStatus(tx, existingExecution, registeredCoordinates, registered);
        if (receiptStatus === "missing") throw registeredPaymentResultUnconfirmed(idempotencyKey);
        if (receiptStatus === "mismatch") {
          throw new ConflictException("原请求已绑定不同的实付登记内容，请查询原结果");
        }
        return existingExecution;
      }
      if (existingExecution) {
        await assertPaymentExecutionReceiptReplay(deps, tx, existingExecution, {
          paymentId,
          actorUserId,
          idempotencyKey,
          amountCents,
          paidAt,
          voucherFileId,
          wagePayableBindings,
          payerAttestation,
          observationSelectionRef,
          bankReceiptReference: input.bankReceiptReference,
          outboundLoanOffset: normalizedOffset,
          voidRemainingAfterPayment,
          voidRemainingReason
        });
        return existingExecution;
      }

      if (assertPasswordInTx) {
        await assertPasswordInTx(tx);
      } else {
        await deps.auth!.confirmPassword(actorUserId, input.confirmationPassword, tx);
      }
      if (assertOffsetPasswordInTx) {
        await assertOffsetPasswordInTx(tx);
      }

      // Strict Batch-2 lock order:
      // 1. RegisteredPrincipalContributorLock(counterpartyKey)
      // 2. PaymentRequest / Settlement / OutboundLoan
      // 3. RegisteredFundAccount (ORDER BY id ASC FOR UPDATE)
      if (normalizedOffset) {
        await acquireContributorLock(tx, normalizedOffset.counterpartyKey);
      }

      const fundingScope = await tx.paymentRequest.findFirst({
        where: {
          OR: [{ id: paymentId }, { code: paymentId }]
        },
        select: {
          id: true,
          projectId: true
        }
      });
      if (!fundingScope) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }
      if (!registered && cashPaidCents > 0n) {
        await projectFunding!.lockFundingContext(tx, fundingScope.projectId);
      }

      const payment = await lockPaymentRequestForUpdate(tx, paymentId);

      if (!payment) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }
      if (
        fundingScope.id !== payment.id ||
        fundingScope.projectId !== payment.projectId
      ) {
        throw new ConflictException("付款申请的项目资金范围已变化，请刷新后重试");
      }
      if (registered && isZeroCashFullOffset) {
        const canZeroCashOffset =
          registeredRoles!.includes("finance_staff") ||
          registeredRoles!.includes("finance_director");
        if (!canZeroCashOffset) {
          throw new ForbiddenException("全额抵扣对外出借仅限财务人员（出纳/财务主管）办理");
        }
      }
      let nonRegisteredAuthority: PaymentExecutionAuthorityResult | null = null;
      if (!registered) {
        const effectiveProxyReason =
          input.directorProxyReason?.trim() ||
          (isZeroCashFullOffset
            ? `全额抵扣办理：${normalizedOffset!.offsetNote}`.slice(0, 500)
            : normalizedOffset?.crossPartyBasis
              ? `跨名抵扣办理：${normalizedOffset.crossPartyBasis}`.slice(0, 500)
              : undefined);
        nonRegisteredAuthority = await assertCurrentProjectFinanceStaff(
          tx,
          actorUserId,
          payment.projectId,
          effectiveProxyReason
        );
      }
      if (voidRemainingAfterPayment) {
        const voidProjectRoles =
          typeof (tx as unknown as { projectMember?: { findMany?: unknown } }).projectMember?.findMany === "function" &&
          typeof (tx as unknown as { userPosition?: { findMany?: unknown } }).userPosition?.findMany === "function"
            ? await loadActorRoleKeys(tx, actorUserId, payment.projectId)
            : [];
        await assertVoidRemainingAuthority(tx, {
          actorUserId,
          channel: "company",
          ...(registeredRoles ? { globalRoles: registeredRoles } : {}),
          projectRoles: voidProjectRoles
        });
      }
      if (wagePayableBindings.length > 0) {
        throw new GoneException("付款登记已停止新增工资应付关联，可查询历史记录");
      }
      if (observationSelectionRef) {
        // Short-lived bank references remain valid only for matching historical wage receipts.
        throw new BadRequestException("只有完整关联已确认工资应付的付款执行才能认领银行流水");
      }
      let versionDraftData = payment.contractVersionDraftData;
      if (
        versionDraftData === undefined &&
        payment.contractVersionId &&
        typeof tx.contractVersion?.findUnique === "function"
      ) {
        const versionRow = await tx.contractVersion.findUnique({
          where: { id: payment.contractVersionId },
          select: { draftData: true }
        });
        versionDraftData = versionRow?.draftData;
      }
      const takeoverRootDraftData = payment.contractId
        ? await loadTakeoverRootDraftDataForContract(tx, payment.contractId)
        : undefined;
      assertContractNotUpward(
        {
          signingSubjectType: payment.signingSubjectType,
          draftData: versionDraftData
        },
        takeoverRootDraftData
      );
      if (
        registered &&
        !(
          await currentRegisteredPaymentDomain(
            tx,
            payment.id,
            payment.contractId ? (takeoverRootDraftData ?? null) : undefined
          )
        ).supportedDomain
      ) {
        throw new ConflictException("当前付款不属于统一实付办理范围，请经原业务权限入口核验");
      }
      if (
        payment.paymentSubjectType === "affiliate" ||
        payment.signingSubjectType === "affiliate"
      ) {
        throw new BadRequestException(
          "施工企业付款申请不得登记我方实际付款，请登记施工企业外部付款事实"
        );
      }
      if (
        payment.paymentSubjectType !== "our_company" ||
        payment.signingSubjectType !== "our_company"
      ) {
        throw new BadRequestException(
          "付款申请或合同版本不是我方付款主体，不能登记实际付款"
        );
      }
      if (!payment.contractId || !payment.contractVersionId) {
        throw new ConflictException("付款申请缺少关联合同或版本信息，不能登记实际付款");
      }
      const boundPayment = {
        ...payment,
        contractId: payment.contractId,
        contractVersionId: payment.contractVersionId
      };
      const companyEntityIdSnapshot = payment.companyEntityIdSnapshot?.trim();
      const companyEntityNameSnapshot = payment.companyEntityNameSnapshot?.trim();
      const companyEntityCreditCodeSnapshot =
        payment.companyEntityCreditCodeSnapshot?.trim();
      if (
        !companyEntityIdSnapshot ||
        !companyEntityNameSnapshot ||
        !companyEntityCreditCodeSnapshot
      ) {
        throw new ConflictException(
          "付款合同缺少完整的我方付款主体快照，请先补齐合同主体后重试"
        );
      }

      if (payment.updatedAt.getTime() !== expectedPaymentUpdatedAt.getTime()) {
        throw new ConflictException("付款申请已变化，请刷新后重试");
      }

      if (payment.remainingWithdrawnCents != null) {
        throw new ConflictException("原付款申请的未付金额已撤回");
      }
      if (!["approved_pending_payment", "partially_paid"].includes(payment.status)) {
        throw new ConflictException(paymentExecutionBlockedMessage(payment.status));
      }
      const textAgreementPayment = payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS;
      if ((registered || textAgreementPayment) && !(await currentRegisteredPaymentApproval(tx, payment.id))) {
        throw new ConflictException("当前付款审批尚未通过或已变化，不能沿旧申请状态登记实付，请刷新共同待办");
      }
      if (textAgreementPayment && payment.approvedAmountCents === null) {
        throw new ConflictException("付款申请缺少明确的批准金额");
      }
      const registeredHistoryRevision=registered?await lockRegisteredContractHistoryRevision(tx,boundPayment.contractId):null;

      if (boundPayment.sourceType === "contract_due" && !boundPayment.settlementId) {
        await lockContractPaymentCapacityRows(tx, boundPayment.contractId);
        await assertHistoricalTakeoverPaymentReady(deps, tx, {
          contractId: boundPayment.contractId,
          contractVersionId: boundPayment.contractVersionId,
          sourceType: "contract_due",
          actorUserId,
          actionLabel: "登记实付"
        });
      } else if (boundPayment.sourceType === "contract_advance") {
        await lockContractAdvancePaymentRows(tx, boundPayment.contractId);
        await assertHistoricalTakeoverPaymentReady(deps, tx, {
          contractId: boundPayment.contractId,
          contractVersionId: boundPayment.contractVersionId,
          sourceType: "contract_advance",
          actorUserId,
          actionLabel: "登记实付"
        });
      }

      const approvedAmountCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
      const remainingAmountCents = approvedAmountCents - payment.paidAmountCents;
      if (amountCents > remainingAmountCents) {
        const message = `实付金额超过付款申请剩余可实付金额，当前最多可实付 ${formatYuan(remainingAmountCents > 0n ? remainingAmountCents : 0n)} 元`;
        throw new BadRequestException(message);
      }
      if (voidRemainingAfterPayment && payment.approvedAmountCents === null) {
        throw new ConflictException("付款申请缺少明确的批准金额，不能作废剩余未付金额");
      }
      if (voidRemainingAfterPayment && amountCents === remainingAmountCents) {
        throw new BadRequestException("本次实付已全额结清，无剩余未付金额可作废");
      }

      if (payment.sourceType === "signed_settlement") {
        await assertSignedSettlementPaymentExecutionCapacity(
          deps,
          tx,
          payment,
          amountCents,
          actorUserId
        );
      }

      const newPaymentPaidAmountCents = boundPayment.paidAmountCents + amountCents;
      if (textAgreementPayment) await assertTextAgreementCapacity(tx, boundPayment, newPaymentPaidAmountCents);
      if (boundPayment.sourceType === "contract_advance") {
        await assertContractAdvanceCapacityForExistingPayment(tx, boundPayment, newPaymentPaidAmountCents, {
          lock: false,
          errorPrefix: "合同预付款实付后超过有效合同总额",
          actionVerb: "实付"
        });
      }
      const newPaymentStatus =
        newPaymentPaidAmountCents >= approvedAmountCents ? "paid" : "partially_paid";
      let settlement:
        | {
            id: string;
            contractId: string;
            contractVersionId: string;
            status: string;
            payableAmountCents: bigint;
            paidAmountCents: bigint;
          }
        | null = null;
      let newSettlementPaidAmountCents: bigint | null = null;
      let newSettlementStatus: "paid" | "partially_paid" | null = null;

      if (payment.settlementId) {
        await lockSettlementForPaymentExecution(tx, payment.settlementId);
        settlement = await tx.settlement.findUnique({
          where: { id: payment.settlementId }
        });

        if (!settlement) {
          throw new NotFoundException("未找到关联结算，请先核对结算归档记录");
        }
        if (!canCreatePaymentFromSettlementStatus(settlement.status as SettlementStatus)) {
          throw new ConflictException(
            "当前结算不是已归档可付款状态，不能登记实付；请先核对结算归档或更正记录"
          );
        }
        await assertHistoricalTakeoverPaymentReady(deps, tx, {
          contractId: settlement.contractId,
          contractVersionId: settlement.contractVersionId,
          sourceType: "settlement",
          actorUserId,
          actionLabel: "登记实付"
        });

        const proxyPaidCents = await sumProjectProxyPaymentCents(tx, settlement.id);
        const contractDueAllocatedCents =
          await sumContractDueAllocatedCentsForSettlement(tx, settlement.id);
        const settlementExecutionRemainingCents =
          settlement.payableAmountCents -
          settlement.paidAmountCents -
          proxyPaidCents -
          contractDueAllocatedCents;
        if (amountCents > settlementExecutionRemainingCents) {
          throw new BadRequestException(
            `实付金额超过结算剩余可付金额，当前最多可实付 ${formatYuan(
              settlementExecutionRemainingCents > 0n
                ? settlementExecutionRemainingCents
                : 0n
            )} 元`
          );
        }

        newSettlementPaidAmountCents = settlement.paidAmountCents + amountCents;
        newSettlementStatus =
          newSettlementPaidAmountCents >= settlement.payableAmountCents
            ? "paid"
            : "partially_paid";
      }

      // Keep the shared FileObject advisory lock last in the business-lock
      // order. Other payment writers lock contract/settlement rows before
      // their file-binding trigger runs, so taking the file lock earlier can
      // deadlock with those workflows.
      if (!registered && voucherFileId) {
        const lockedVoucher = await files!.assertFileHasNoBusinessBinding(tx, voucherFileId);
        if (lockedVoucher.uploadedByUserId !== actorUserId) throw new ForbiddenException("付款凭证必须由当前登记人上传");
      }
      let preparedOffset: PreparedOutboundLoanOffset | null = null;
      if (normalizedOffset) {
        preparedOffset = await prepareOutboundLoanOffsetInTx(tx, {
          payment: {
            id: boundPayment.id,
            code: boundPayment.code,
            projectId: boundPayment.projectId,
            contractId: boundPayment.contractId,
            contractVersionId: boundPayment.contractVersionId
          },
          debtorCompanyEntityId: companyEntityIdSnapshot,
          actorUserId,
          idempotencyKey,
          totalAmountCents: amountCents,
          normalized: normalizedOffset,
          voidRemainingAfterPayment,
          voidRemainingReason
        });
      }
      if (registered && payment.companyDirectoryIsActive === false) await assertInactiveOriginalCompanyReference(tx,payment);
      const contractHistoryConfirmation =
        registered && !isZeroCashFullOffset
          ? await confirmRegisteredContractHistory(tx, boundPayment.contractId, registered, registeredHistoryRevision!)
          : registered && registered.contractHistoryConfirmation
            ? await confirmRegisteredContractHistory(tx, boundPayment.contractId, registered, registeredHistoryRevision!)
            : null;
      const registeredFunding =
        registered && cashPaidCents > 0n
          ? await prepareRegisteredFunding(tx, actorUserId, payment, registered, registeredHistoryRevision!, {
              cashPaidCents,
              fallbackDirectorProxyReason: preparedOffset?.isCrossParty
                ? `跨名抵扣办理：${preparedOffset.normalized.crossPartyBasis ?? ""}`.slice(0, 500)
                : null
            })
          : null;

      // The original obligation and the actual bank holder are independent authorities.
      if (!registered && payment.companyDirectoryIsActive === false) {
        await assertInactiveOriginalCompanyReference(tx, payment);
      }
      const bankEvent =
        registered || cashPaidCents === 0n
          ? null
          : await requireContractBankEvent(tx, {
              projectId: payment.projectId,
              reference: input.bankReceiptReference,
              companyId: payerAttestation
                ? (
                    await tx.paymentExecutionPayerVerification.findUniqueOrThrow({
                      where: { reference: payerAttestation.bankAccountReference }
                    })
                  ).holderCompanyEntityId
                : companyEntityIdSnapshot!,
              amountCents: cashPaidCents,
              occurredAt: paidAt,
              direction: "outflow"
            });
      if (!registered && cashPaidCents > 0n && payment.companyDirectoryIsActive === false && !payerAttestation) {
        if (!bankEvent?.payerVerificationId) {
          throw new ConflictException("停用公司原单缺少可核实的当前银行账户依据");
        }
        const authority = await tx.paymentExecutionPayerVerification.findUnique({ where: { id: bankEvent.payerVerificationId } });
        if (!authority || authority.status !== "verified" || authority.sourceType !== "bank_account_legal_holder" || !authority.sourceRecordId?.trim() || authority.verifiedAt.getTime() > Date.now()) {
          throw new ConflictException("原单银行账户核验已失效或来源不明确");
        }
        if (authority.verifiedByUserId === actorUserId) throw new ConflictException("银行账户核验人与付款执行登记人必须职责分离");
        await assertInactiveDirectoryContinuation(tx, payment, authority);
        await assertGlobalFinanceDirectorUser(tx, authority.verifiedByUserId, "银行账户核验人必须是有效的全系统财务负责人");
        const evidence = await tx.fileObject.findUnique({ where: { id: authority.verificationEvidenceFileId } });
        if (!evidence || evidence.storageStatus !== "active" || evidence.uploadedByUserId !== authority.verifiedByUserId || evidence.contentSha256 !== authority.verificationEvidenceContentSha256) {
          throw new ConflictException("原单银行账户核验证据已失效或身份不一致");
        }
      }
      const executionId = randomUUID();
      const execution = await paymentExecutionClient.create({
        data: {
          ...(payerAttestation ? { id: executionId } : {}),
          idempotencyKey,
          paymentRequestId: payment.id,
          settlementId: payment.settlementId,
          paymentSubjectType: "our_company",
          companyEntityIdSnapshot,
          companyEntityNameSnapshot,
          companyEntityCreditCodeSnapshot,
          amountCents,
          paidAt,
          executedByUserId: actorUserId,
          voucherFileId: registered || cashPaidCents === 0n ? null : voucherFileId,
          ...(payerAttestation
            ? { payerAttestationFingerprint: payerAttestation.fingerprint }
            : {})
        }
      });
      if (preparedOffset) {
        persistedOffsetReceipt = await persistOutboundLoanOffsetInTx(tx, {
          execution: {
            id: execution.id,
            paidAt,
            companyEntityIdSnapshot,
            companyEntityNameSnapshot,
            companyEntityCreditCodeSnapshot
          },
          payment: {
            id: boundPayment.id,
            code: boundPayment.code,
            projectId: boundPayment.projectId,
            contractId: boundPayment.contractId,
            contractVersionId: boundPayment.contractVersionId
          },
          actorUserId,
          idempotencyKey,
          prepared: preparedOffset
        });
      }
      let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
      if (registered && registeredFunding) {
        await appendRegisteredFunding(tx,execution.id,registeredFunding,registered,actorUserId,contractHistoryConfirmation);
        await appendRegisteredIntercompany(tx,execution.id,actorUserId,boundPayment,registeredFunding,cashPaidCents);
        if (registeredFunding.bankFeeCents > 0n) {
          if (!deps.bankFees) {
            throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
          }
          const feeRecord = await deps.bankFees.recordAttachedInTransaction(tx, {
            actorId: actorUserId,
            accountId: registeredFunding.account.id,
            expectedRegistrationId:
              registered.openingTreatment === "not_included"
                ? registeredFunding.current.id
                : null,
            sourceBusinessType: "contract_payment_execution",
            sourceBusinessId: execution.id,
            sourceBusinessCodeSnapshot: payment.code,
            bankFeeCents: registeredFunding.bankFeeCents,
            openingTreatment:
              registered.openingTreatment === "included"
                ? "included_in_opening"
                : "post_opening_deduct",
            occurredOn: chinaDateOnly(paidAt),
            feeSourceAllocations: registered.feeSourceAllocations,
            preferredSourceBatchIds: registeredFunding.allocations.map(
              (line) => line.sourceBatchId
            ),
            idempotencyKey: `contract-payment-bank-fee:${idempotencyKey}`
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
      }
      if (payerAttestation) {
        await persistPayerAttestation(
          tx,
          execution.id ?? executionId,
          boundPayment.id,
          boundPayment.contractVersionId,
          actorUserId,
          payerAttestation,
          boundPayment
        );
      }
      if(bankEvent)await claimContractBankEvent(tx,bankEvent.id,"payment_execution",execution.id,actorUserId);
      const fundingAllocation =
        registered || cashPaidCents === 0n
          ? null
          : await projectFunding!.allocateExecution(tx, {
              projectId: payment.projectId,
              executionType: "payment_execution",
              executionId: execution.id,
              businessType: "payment_request",
              businessId: payment.id,
              amountCents: cashPaidCents,
              occurredAt: paidAt,
              actorUserId
            });

      if (payment.sourceType === "contract_due" && !payment.settlementId) {
        try {
          await createContractDuePaymentExecutionAllocations(
            tx,
            payment,
            execution.id,
            amountCents,
            paidAt,
            actorUserId
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (
            message === "未找到可分摊的有效结算来源，请先核对合同结算和历史期初结算" ||
            message.startsWith("登记实付金额超过当前可分摊的到期应付款")
          ) {
            throw new BadRequestException(message);
          }
          throw error;
        }
      }

      await tx.paymentRequest.update({
        where: { id: payment.id },
        data: {
          paidAmountCents: newPaymentPaidAmountCents,
          status: newPaymentStatus
        }
      });

      const remainingAfterThisCents = approvedAmountCents - newPaymentPaidAmountCents;
      const didVoidRemaining =
        voidRemainingAfterPayment &&
        payment.approvedAmountCents !== null &&
        remainingAfterThisCents > 0n &&
        payment.remainingWithdrawnCents == null;
      if (didVoidRemaining) {
        const voidedNow = new Date();
        await tx.paymentRequest.update({
          where: { id: payment.id },
          data: {
            remainingWithdrawnCents: remainingAfterThisCents,
            remainingVoidedAt: voidedNow,
            remainingVoidedByUserId: actorUserId,
            remainingVoidReason: voidRemainingReason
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
          originalApprovedCents: approvedAmountCents,
          paidCents: newPaymentPaidAmountCents,
          voidedRemainingCents: remainingAfterThisCents,
          reason: voidRemainingReason,
          applicantUserId: round?.applicantUserId ?? null,
          outboxBusinessId: round?.id ?? null,
          extraMetadata: {
            triggeredByExecutionId: execution.id,
            sourceType: payment.sourceType,
            paymentSubjectType: payment.paymentSubjectType,
            mode: "short_close_on_payment"
          }
        });
      }

      if (settlement && newSettlementPaidAmountCents !== null && newSettlementStatus) {
        await tx.settlement.update({
          where: { id: settlement.id },
          data: {
            paidAmountCents: newSettlementPaidAmountCents,
            status: newSettlementStatus
          }
        });
      }

      await appendOperatingPaymentExecution(
        deps,
        tx,
        payment.projectId,
        execution.id,
        actorUserId
      );

      await deps.audit.record(tx, {
        actorUserId,
        action: "payment.execution.record",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          projectId: payment.projectId,
          executionId: execution.id,
          amountCents: moneyCentsToApi(amountCents),
          paidAt: paidAt.toISOString(),
          voucherFileId: registered || cashPaidCents === 0n ? null : voucherFileId,
          ...(registeredFunding ? { voucherPending: true, actualPayer: registeredFunding.actualPayer } : {}),
          ...(registeredFunding?.projectAdvance ? { projectAdvanceAmountCents: registeredFunding.projectAdvance.amount.toString() } : {}),
          ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {}),
          ...(persistedOffsetReceipt
            ? {
                outboundLoanOffset: {
                  offsetId: persistedOffsetReceipt.id,
                  code: persistedOffsetReceipt.code,
                  counterpartyKey: persistedOffsetReceipt.counterpartyKey,
                  borrowerKind: persistedOffsetReceipt.borrowerKind,
                  borrowerNameSnapshot: persistedOffsetReceipt.borrowerNameSnapshot,
                  isCrossParty: persistedOffsetReceipt.isCrossParty,
                  cashPaidCents: persistedOffsetReceipt.cashPaidCents,
                  offsetAmountCents: persistedOffsetReceipt.offsetAmountCents,
                  offsetAmountYuan: persistedOffsetReceipt.offsetAmountYuan,
                  offsetNote: persistedOffsetReceipt.offsetNote,
                  crossPartyBasis: persistedOffsetReceipt.crossPartyBasis,
                  crossPartyEvidenceFileId: persistedOffsetReceipt.crossPartyEvidenceFileId,
                  sliceCount: persistedOffsetReceipt.sliceCount,
                  interEntityEntryIds: persistedOffsetReceipt.interEntityEntryIds
                }
              }
            : {}),
          ...paymentExecutionAuditMetadata(registeredFunding?.authority ?? nonRegisteredAuthority),
          idempotencyKey,
          payer: {
            paymentSubjectType: "our_company",
            companyEntityIdSnapshot,
            companyEntityNameSnapshot,
            companyEntityCreditCodeSnapshot
          },
          funding: fundingAllocation
            ? {
                kind: fundingAllocation.kind,
                projectCashAmountCents: moneyCentsToApi(
                  fundingAllocation.projectCashAmountCents
                ),
                financingQuotaAmountCents: moneyCentsToApi(
                  fundingAllocation.financingQuotaAmountCents
                ),
                allocations: fundingAllocation.allocations.map(
                  (allocation) => ({
                    sourceType: allocation.sourceType,
                    sourceId: allocation.sourceId,
                    amountCents: moneyCentsToApi(allocation.amountCents)
                  })
                )
              }
            : registeredFunding
              ? { kind: "registered_fund_account", accountId: registeredFunding.account.id, balanceRegistrationId: registeredFunding.current.id, openingTreatment: registered!.openingTreatment }
              : { kind: "outbound_loan_full_offset", cashPaidCents: "0", offsetAmountCents: moneyCentsToApi(amountCents) },
          fromStatus: payment.status,
          toStatus: newPaymentStatus
        }
      });

      if (registeredFunding) await enforceRegisteredPaymentAdvanceConstraints(tx, registeredFunding);
      return execution;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });

    const confirmedExecution = registered && !registered.existingSource
      ? await readCommittedRegisteredPayment(deps, {
          executionId: execution.id, ...registeredCoordinates, input: registered
        })
      : execution;
    if (wagePayableBindings.length > 0) {
      return wagePaymentExecutionResponseToApi(confirmedExecution);
    }
    if (voidRemainingAfterPayment) {
      afterVoidRemainingCommitted();
    }
    const baseResponse = paymentPostResponseToApi(confirmedExecution);
    return persistedOffsetReceipt
      ? { ...baseResponse, outboundLoanOffset: persistedOffsetReceipt }
      : baseResponse;
  } catch (error) {
    if (error instanceof HttpException) throw error;
    const code = paymentPrismaErrorCode(error);
    const serializationConflict =
      code === "P2034" || isPostgresSerializationFailure(error);
    if (code === "P2002" || serializationConflict) {
      if (registered) {
        const prior = await deps.prisma.$transaction(async tx => {
          await assertRegisteredPaymentActor(tx, actorUserId);
          const fact = await tx.paymentExecution.findUnique({ where: { idempotencyKey } });
          if (!fact) return null;
          if (registered.existingSource) {
            const source = registered.existingSource;
            const proof = await resolveRegisteredExistingSource(tx,paymentId,source.type,source.id);
            if (proof.source.version !== source.expectedVersion || proof.source.fingerprint !== source.expectedFingerprint || !proof.samePaymentRequest || !("originalResultKey" in proof) || proof.originalResultKey !== idempotencyKey || proof.originalExecutionId !== fact.id || fact.paymentRequestId !== paymentId || proof.amountCents !== amountCents.toString() || proof.paidAt !== chinaDateOnly(paidAt)) throw new ConflictException("历史来源或原实付身份已变化，请先查询原结果并重新核验");
            return fact;
          }
          const receiptStatus = await readRegisteredPaymentReceiptStatus(tx, fact, registeredCoordinates, registered);
          if (receiptStatus === "missing") throw registeredPaymentResultUnconfirmed(idempotencyKey);
          if (receiptStatus === "mismatch") {
            throw new ConflictException("原请求已绑定不同实付内容，请查询原结果");
          }
          return matchesRegisteredPaymentExecution(fact, registeredCoordinates) ? fact : null;
        },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}).catch(recoveryError => {
          if (recoveryError instanceof HttpException) throw recoveryError;
          throw registeredPaymentResultUnconfirmed(idempotencyKey);
        });
        if (prior) return paymentPostResponseToApi(prior);
        throw registeredPaymentResultUnconfirmed(idempotencyKey);
      }
      const concurrentExecution = await resolveConcurrentPaymentExecution(deps, {
        paymentId,
        actorUserId,
        idempotencyKey,
        amountCents,
        paidAt,
        voucherFileId,
        wagePayableBindings,
        payerAttestation,
        observationSelectionRef,
        bankReceiptReference: input.bankReceiptReference,
        outboundLoanOffset: normalizedOffset,
        voidRemainingAfterPayment,
        voidRemainingReason
      });
      if (concurrentExecution) {
        return wagePayableBindings.length > 0
          ? wagePaymentExecutionResponseToApi(concurrentExecution)
          : paymentPostResponseToApi(concurrentExecution);
      }
      throw new ConflictException(
        serializationConflict
          ? "实际付款并发冲突，请刷新后重试"
          : "实际付款唯一事实已变化，请刷新后重试"
      );
    }
    throw error;
  }
}

async function appendOperatingPaymentExecution(
  deps: Pick<PaymentRequestDependencies, "operatingSources">,
  tx: Prisma.TransactionClient,
  projectId: string,
  paymentExecutionId: string,
  actorUserId: string
): Promise<void> {
  await deps.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
    tx,
    {
      projectId,
      sourceType: PAYMENT_EXECUTION_SOURCE_TYPE,
      sourceBusinessId: paymentExecutionId
    },
    actorUserId
  );
}

function paymentExecutionBlockedMessage(status: string) {
  if (status === "approval_pending") {
    return "当前付款申请还未批准，不能登记实付；请先完成付款审批";
  }
  if (status === "paid") {
    return "当前付款申请已全部实付，不能重复登记实付";
  }
  return "当前付款申请不能登记实付，请刷新付款台账后重试";
}
