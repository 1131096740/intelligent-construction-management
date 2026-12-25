import { PaymentApprovalNotificationService } from "./payment-approval-notification.service";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { assertRegisteredPaymentActor } from "./registered-payment-funding";
import { RecordRegisteredPaymentExecutionDto } from "./dto/record-registered-payment-execution.dto";
import { type WithdrawPaymentRemainderDto } from "./dto/withdraw-payment-remainder.dto";
import {
  BusinessEntryTransactionService
} from "../business-entry-definition/business-entry-transaction.service";
import { PAYMENT_FINANCE_ENTRY_DEFINITION } from "./payment-business-entry-definition";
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
import { canCreatePaymentFromSettlementStatus, SettlementStatus } from "@jiangkong/shared-domain";
import { ApprovalDelegationService } from "../approval/approval-delegation.service";
import { ApprovalFormService } from "../approval/approval-form.service";
import { approvalDateTime } from "../approval/approval-date";
import { RegisteredPaymentNotificationService } from "./registered-payment-notification.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { assertCanBindPrivateFileInTransaction } from "../file/file-business-binding";
import {
  PaymentExecutionSharedAllocationService
} from "../fund-execution/payment-execution-shared-allocation.service";
import {
  ProjectFundingAvailabilityService
} from "../project-funding/project-funding-availability.service";
import { ContractTakeoverBalanceService } from "../contract-takeover/contract-takeover-balance.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { moneyCentsToApi, sumDbMoneyToBigInt } from "../money/decimal-money";
import { renderSimplePdf } from "../pdf/simple-pdf";
import type {
  AssignPaymentApprovalDto,
  DelegatePaymentApprovalDto
} from "./dto/assign-payment-approval.dto";
import type { AbandonPaymentRequestDto } from "./dto/abandon-payment-request.dto";
import type { CreatePaymentRequestDto } from "./dto/create-payment-request.dto";
import type { GeneratePaymentPdfArchiveDto } from "./dto/generate-payment-pdf-archive.dto";
import type { RecordFinanceRecordDto } from "./dto/record-finance-record.dto";
import type { RecordPaymentPdfArchiveDto } from "./dto/record-payment-pdf-archive.dto";
import type { RecordPaymentExecutionDto } from "./dto/record-payment-execution.dto";
import type { ReviewPaymentApprovalDto } from "./dto/review-payment-approval.dto";
import type {
  RevisePaymentRequestDto,
  SavePaymentRequestDraftDto
} from "./dto/revise-payment-request.dto";
import {
  OperationalWriteFreezeService
} from "../operational-write-freeze/operational-write-freeze.service";
import { PaymentAmountService, PaymentCapacity } from "./payment-amount.service";
import { loadActorRoleKeys } from "./payment-request-access";
import {
  abandonReturnedRequest,
  delegateApproval,
  migrateLegacyApprovalRound,
  remindApproval,
  reviewApproval,
  transferApproval,
  withdrawApproval
} from "./payment-request-approval";
import {
  formatYuan,
  lockPaymentRequestForUpdate,
  paymentPostResponseToApi,
  positiveMoneyCents,
  type PaymentRequestDependencies
} from "./payment-request-common";
import { executePayment, registeredExecutionOptions } from "./payment-request-execution";
import { getOutboundLoanOffsetOptions } from "./payment-outbound-loan-offset";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { BankFeeService } from "../fund-account/bank-fee.service";
import { paymentPrismaErrorCode } from "./payment-request-execution-receipt";
import {
  createPaymentRequest,
  reviseAndSubmit,
  savePaymentRequestDraft,
  withdrawRemainder
} from "./payment-request-submission";

@Injectable()
export class PaymentRequestService {
  @Inject(BusinessEntryTransactionService)
  private readonly businessEntry!: BusinessEntryTransactionService;
  constructor(
    private readonly amount: PaymentAmountService,
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly delegations?: ApprovalDelegationService,
    @Optional()
    private readonly approvalForms?: ApprovalFormService,
    private readonly projectFunding?: ProjectFundingAvailabilityService,
    @Optional()
    private readonly takeoverBalances?: ContractTakeoverBalanceService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService(),
    @Optional()
    private readonly sharedAllocations?: PaymentExecutionSharedAllocationService,
    @Optional()
    private readonly registeredNotifications?: RegisteredPaymentNotificationService,
    @Optional() private readonly approvalNotifications?: PaymentApprovalNotificationService,
    @Optional() private readonly writeFreeze: OperationalWriteFreezeService = new OperationalWriteFreezeService(),
    @Optional() private readonly bankFees?: BankFeeService
  ) {}

  private get dependencies(): PaymentRequestDependencies {
    return {
      amount: this.amount,
      approvalForms: this.approvalForms,
      approvalNotifications: this.approvalNotifications,
      assertSettlementEffective: (status) => this.assertSettlementEffective(status),
      audit: this.audit,
      auth: this.auth,
      bankFees: this.bankFees,
      businessEntry: this.businessEntry,
      delegations: this.delegations,
      files: this.files,
      operatingSources: this.operatingSources,
      prisma: this.prisma,
      projectFunding: this.projectFunding,
      registeredNotifications: this.registeredNotifications,
      sharedAllocations: this.sharedAllocations,
      takeoverBalances: this.takeoverBalances,
      writeFreeze: this.writeFreeze
    };
  }

  assertSettlementEffective(status: SettlementStatus): void {
    if (!canCreatePaymentFromSettlementStatus(status)) {
      throw new ConflictException("当前结算尚未归档生效，不能发起付款申请");
    }
  }

  assertRequestAllowed(
    status: SettlementStatus,
    capacity: PaymentCapacity,
    requestedAmountCents: bigint
  ): void {
    this.assertSettlementEffective(status);
    this.amount.assertCanRequest(capacity, requestedAmountCents);
  }

  async create(input: CreatePaymentRequestDto, applicantUserId?: string) {
    return createPaymentRequest(this.dependencies, input, applicantUserId);
  }

  async saveDraft(paymentId: string, actorUserId: string, input: SavePaymentRequestDraftDto) {
    return savePaymentRequestDraft(this.dependencies, paymentId, actorUserId, input);
  }

  async reviseAndSubmit(paymentId: string, actorUserId: string, input: RevisePaymentRequestDto) {
    return reviseAndSubmit(this.dependencies, paymentId, actorUserId, input);
  }

  async withdrawRemainder(paymentId: string, actorUserId: string, input: WithdrawPaymentRemainderDto) {
    return withdrawRemainder(this.dependencies, paymentId, actorUserId, input);
  }

  async withdrawApproval(
    paymentId: string,
    actorUserId: string,
    expectedApprovalInstanceId?: string,
    reason?: string
  ) {
    return withdrawApproval(
      { audit: this.audit, prisma: this.prisma },
      paymentId,
      actorUserId,
      expectedApprovalInstanceId,
      reason
    );
  }

  async abandonReturnedRequest(
    paymentId: string,
    actorUserId: string,
    input: AbandonPaymentRequestDto
  ) {
    return abandonReturnedRequest({ audit: this.audit, prisma: this.prisma }, paymentId, actorUserId, input);
  }

  async remindApproval(paymentId: string, actorUserId: string, now: Date = new Date()) {
    return remindApproval({ audit: this.audit, prisma: this.prisma }, paymentId, actorUserId, now);
  }

  migrateLegacyApprovalRound(paymentId: string, actorUserId: string, expected: {
    approvalInstanceId: string;
    paymentUpdatedAt: Date;
    approvalUpdatedAt: Date;
  }) {
    return migrateLegacyApprovalRound(this.dependencies, paymentId, actorUserId, expected);
  }

  async reviewApproval(
    paymentId: string,
    actorUserId: string,
    input: ReviewPaymentApprovalDto
  ) {
    return reviewApproval(this.dependencies, paymentId, actorUserId, input);
  }

  transferApproval(paymentId: string, actorUserId: string, input: AssignPaymentApprovalDto) {
    return transferApproval(this.dependencies, paymentId, actorUserId, input);
  }

  delegateApproval(paymentId: string, actorUserId: string, input: DelegatePaymentApprovalDto) {
    return delegateApproval(this.dependencies, paymentId, actorUserId, input);
  }

  async uploadRegisteredVoucherFile(
    executionId: string,
    actorUserId: string,
    input: {
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      buffer?: Buffer;
      tempFilePath?: string;
      idempotencyKey?: string;
    }
  ) {
    if (!this.prisma || !this.files) throw new BadRequestException("私有凭证服务暂不可用，请保留文件后重试");
    await this.prisma.$transaction(async tx=>{
      await assertRegisteredPaymentActor(tx,actorUserId);
      const funding = await tx.registeredPaymentFunding.findUnique({where:{executionId}});
      const execution = funding ? await tx.paymentExecution.findUnique({where:{id:executionId}}) : null;
      if (!execution || execution.voucherFileId !== null) throw new ConflictException("当前实付不属于可后补凭证的登记付款，请查询原记录");
    });
    if (input.tempFilePath) {
      return this.files.uploadPrivateFileFromTempFile({
        originalName: input.originalName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        tempFilePath: input.tempFilePath,
        uploadedByUserId: actorUserId,
        ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey })
      });
    }
    return this.files.uploadPrivateFile({
      originalName: input.originalName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      buffer: input.buffer ?? Buffer.alloc(0),
      uploadedByUserId: actorUserId,
      ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey })
    });
  }

  async registeredVoucherTicket(executionId: string, actorUserId: string) {
    if (!this.prisma || !this.files) throw new BadRequestException("私有凭证服务暂不可用，请稍后重试");
    const prisma = this.prisma;
    const fileId = await prisma.$transaction(async tx => {
      const execution = await tx.paymentExecution.findUnique({ where: { id: executionId } });
      const payment = execution ? await tx.paymentRequest.findUnique({ where: { id: execution.paymentRequestId } }) : null;
      if (
        !execution ||
        !payment ||
        !(await new ProjectVisibilityService(prisma).visibleProjectIdsInTransaction(tx, actorUserId)).includes(payment.projectId) ||
        !(await sensitiveBusinessReadAllowed(
          tx,
          "payment_request",
          payment.id,
          actorUserId,
          await loadActorRoleKeys(tx, actorUserId, payment.projectId)
        ))
      ) {
        throw new ForbiddenException("当前账号无权读取该付款凭证");
      }
      const voucher = await tx.registeredPaymentVoucher.findUnique({ where: { executionId } });
      const voucherFileId = voucher?.fileId ?? execution.voucherFileId ?? null;
      if (!voucherFileId) throw new BadRequestException("该笔实付凭证尚待补充");
      return voucherFileId;
    });
    return this.files.createDownloadTicket(fileId, { actorUserId, downloadReason: "实际付款凭证下载" });
  }

  async attachRegisteredVoucher(executionId: string, actorUserId: string, fileId: string) {
    if (!this.prisma || !this.files) throw new BadRequestException("凭证服务暂不可用，请保留文件后重试");
    const run = async (tx: Prisma.TransactionClient) => {
      await assertRegisteredPaymentActor(tx, actorUserId);
      const funding = await tx.registeredPaymentFunding.findUnique({where:{executionId}});
      const execution = funding ? await tx.paymentExecution.findUnique({where:{id:executionId}}) : null;
      if (!execution) throw new BadRequestException("未找到该笔正式资金登记，请刷新付款记录");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecution" WHERE "id" = ${executionId} FOR UPDATE`);
      const prior = await tx.registeredPaymentVoucher.findUnique({where:{executionId}});
      if (prior) {
        if (prior.fileId !== fileId) throw new ConflictException("原实付已补充凭证，不能覆盖已冻结证据");
        return {executionId,voucherPending:false};
      }
      const locked = await this.files!.assertFileHasNoBusinessBinding(tx,fileId,{executionId,actorUserId});
      if (locked.uploadedByUserId !== actorUserId) throw new ForbiddenException("后补凭证须由当前办理人上传");
      const file = await tx.fileObject.findUnique({where:{id:fileId}});
      if (!file || !file.contentSha256 || !/^[a-f0-9]{64}$/.test(file.contentSha256)) throw new BadRequestException("付款凭证内容校验信息不完整，请重新上传");
      await tx.registeredPaymentVoucher.create({data:{executionId,fileId,uploadedByUserId:actorUserId,contentSha256:file.contentSha256}});
      await this.audit.record(tx,{actorUserId,action:"payment.execution.voucher.attach",businessType:"payment_request",businessId:execution.paymentRequestId,metadata:{executionId,fileId,contentSha256:file.contentSha256}});
      return {executionId,voucherPending:false};
    };
    try { return await this.prisma.$transaction(run,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}); }
    catch (error) {
      if (error instanceof HttpException) throw error;
      if (["P2002","P2034"].includes(paymentPrismaErrorCode(error)??"")) {
        return this.prisma.$transaction(async tx=>{
          await assertRegisteredPaymentActor(tx,actorUserId);
          const prior=await tx.registeredPaymentVoucher.findUnique({where:{executionId}});
          if (prior?.fileId===fileId) return {executionId,voucherPending:false};
          throw new ConflictException("付款凭证记录已变化，请先查询原实付后重试");
        });
      }
      throw error;
    }
  }

  async outboundLoanOffsetOptions(paymentRequestId: string, actorUserId: string) {
    if (!this.prisma) {
      throw new ConflictException("合同实付抵扣对外出借查询服务暂不可用，请稍后重试");
    }
    return runReadOnlyTransaction(this.prisma, (tx) =>
      getOutboundLoanOffsetOptions(tx, paymentRequestId, actorUserId)
    );
  }

  async registeredExecutionOptions(paymentId: string, actorUserId: string, includeProjectAdvance = false) {
    return registeredExecutionOptions({ prisma: this.prisma }, paymentId, actorUserId, includeProjectAdvance);
  }

  async recordRegisteredExecution(paymentId: string, actorUserId: string, input: RecordRegisteredPaymentExecutionDto) {
    return executePayment(this.dependencies, paymentId, actorUserId, { ...input, voucherFileId: "" }, input);
  }

  async recordExecution(paymentId: string, actorUserId: string, input: RecordPaymentExecutionDto) {
    return executePayment(this.dependencies, paymentId, actorUserId, input);
  }

  async recordFinance(paymentId: string, actorUserId: string, input: RecordFinanceRecordDto) {
    if (!this.prisma) {
      throw new ServiceUnavailableException("财务入账记录服务暂不可用，请稍后重试或联系管理员");
    }

    const amountCents = positiveMoneyCents(input.amountCents, "财务入账金额必须大于 0");

    if (!input.confirmationPassword?.trim()) {
      throw new BadRequestException("财务入账需要当前登录密码确认");
    }

    if (!this.auth) {
      throw new ServiceUnavailableException("财务入账确认服务暂不可用，请稍后重试或联系管理员");
    }

    if (
      typeof (this.prisma as unknown as { paymentRequest?: { findFirst?: unknown } })?.paymentRequest?.findFirst === "function" &&
      typeof (this.prisma as unknown as { financeRecord?: { findMany?: unknown } })?.financeRecord?.findMany === "function"
    ) {
      const prePayment = await this.prisma.paymentRequest.findFirst({
        where: { OR: [{ id: paymentId }, { code: paymentId }] },
        select: { id: true, projectId: true, paidAmountCents: true }
      });
      if (!prePayment) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }
      if (prePayment.paidAmountCents <= 0n) {
        throw new BadRequestException("付款尚未登记实付，不能做财务入账");
      }
      const existingRecords = await this.prisma.financeRecord.findMany({
        where: { paymentRequestId: prePayment.id }
      });
      const recordedAmountCents = sumDbMoneyToBigInt(
        existingRecords.map((record) => record.amountCents),
        "财务入账金额"
      );
      const unrecordedPaidAmountCents = prePayment.paidAmountCents - recordedAmountCents;
      if (amountCents > unrecordedPaidAmountCents) {
        throw new BadRequestException(
          `财务入账金额超过未入账实付金额，当前最多可入账 ${formatYuan(unrecordedPaidAmountCents)} 元`
        );
      }
    }

    const assertPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
      this.auth,
      actorUserId,
      input.confirmationPassword
    );

    const financeRecord = await this.prisma.$transaction(async (tx) => {
      const payment = await lockPaymentRequestForUpdate(tx, paymentId);

      if (!payment) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }

      if (payment.paidAmountCents <= 0n) {
        throw new BadRequestException("付款尚未登记实付，不能做财务入账");
      }

      const existingRecords = await tx.financeRecord.findMany({
        where: { paymentRequestId: payment.id }
      });
      const recordedAmountCents = sumDbMoneyToBigInt(
        existingRecords.map((record) => record.amountCents),
        "财务入账金额"
      );
      const unrecordedPaidAmountCents = payment.paidAmountCents - recordedAmountCents;
      if (amountCents > unrecordedPaidAmountCents) {
        throw new BadRequestException(
          `财务入账金额超过未入账实付金额，当前最多可入账 ${formatYuan(unrecordedPaidAmountCents)} 元`
        );
      }
      await assertPasswordInTx(tx);

      const financeRecord = await tx.financeRecord.create({
        data: {
          projectId: payment.projectId,
          paymentRequestId: payment.id,
          settlementId: payment.settlementId,
          direction: "outflow",
          amountCents,
          occurredAt: new Date(input.occurredAt),
          createdByUserId: actorUserId
        }
      });
      const businessEntrySnapshot = await this.businessEntry.freezeSubmissionSnapshotInTransaction(tx, actorUserId, {
        sceneKey: PAYMENT_FINANCE_ENTRY_DEFINITION.key,
        definitionVersion: PAYMENT_FINANCE_ENTRY_DEFINITION.version,
        target: { projectId: payment.projectId, entityType: "finance_record", entityId: financeRecord.id },
        expectedRevision: 0,
        values: {
          amountYuan: `${amountCents / 100n}.${(amountCents % 100n).toString().padStart(2, "0")}`,
          occurredAt: financeRecord.occurredAt.toISOString()
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.finance.record",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          financeRecordId: financeRecord.id,
          amountCents: moneyCentsToApi(amountCents),
          direction: "outflow"
        }
      });
      return { ...financeRecord, businessEntrySnapshot };
    });

    return paymentPostResponseToApi(financeRecord);
  }

  async recordPdfArchive(
    paymentId: string,
    actorUserId: string,
    input: RecordPaymentPdfArchiveDto
  ) {
    if (!this.prisma) {
      throw new ServiceUnavailableException("付款入账凭证 PDF 服务暂不可用，请稍后重试或联系管理员");
    }

    const templateKey = input.templateKey?.trim() || "payment_finance_archive";
    if (templateKey !== "payment_finance_archive") {
      throw new BadRequestException("付款入账凭证模板标识不受支持，请使用标准财务入账凭证模板");
    }
    const departmentScope = input.departmentScope ?? "finance";

    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.paymentRequest.findFirst({
        where: { OR: [{ id: paymentId }, { code: paymentId }] }
      });

      if (!payment) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }

      const financeRecords = await tx.financeRecord.findMany({
        where: { paymentRequestId: payment.id }
      });
      const financeRecordedAmountCents = sumDbMoneyToBigInt(
        financeRecords.map((record) => record.amountCents),
        "财务入账金额"
      );

      if (payment.paidAmountCents <= 0n || financeRecordedAmountCents < payment.paidAmountCents) {
        throw new BadRequestException("财务入账尚未覆盖全部实付金额，不能登记入账凭证 PDF");
      }

      const existingPdf = await tx.pdfDocument.findFirst({
        where: {
          businessType: "payment_request",
          businessId: payment.id,
          templateKey
        }
      });

      if (existingPdf) {
        throw new ConflictException("财务入账凭证 PDF 已留存，不能重复登记");
      }

      const file = await assertCanBindPrivateFileInTransaction(tx, {
        fileId: input.fileId,
        actorUserId,
        notFoundError: () => new NotFoundException("未找到付款入账凭证文件，请重新上传后再登记"),
        inactiveError: () => new BadRequestException("付款入账凭证文件当前不可用，请重新上传后再登记"),
        forbiddenError: () => new ForbiddenException("付款入账凭证文件必须由当前办理人本人上传"),
        alreadyBoundError: () => new ConflictException("该文件已绑定其他业务记录，不能用于付款入账凭证")
      });

      const pdfDocument = await tx.pdfDocument.create({
        data: {
          businessType: "payment_request",
          businessId: payment.id,
          fileId: file.id,
          templateKey
        }
      });
      const archiveRecord = await tx.archiveRecord.create({
        data: {
          businessType: "payment_request",
          businessId: payment.id,
          fileId: file.id,
          departmentScope
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment.pdf_archive.record",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          pdfDocumentId: pdfDocument.id,
          archiveRecordId: archiveRecord.id,
          fileId: input.fileId,
          templateKey,
          departmentScope
        }
      });

      return { pdfDocument, archiveRecord };
    });
  }

  async generatePdfArchive(
    paymentId: string,
    actorUserId: string,
    input: GeneratePaymentPdfArchiveDto = {}
  ) {
    if (!this.prisma) {
      throw new ServiceUnavailableException("付款 PDF 生成服务暂不可用，请稍后重试或联系管理员");
    }

    if (!this.files) {
      throw new ServiceUnavailableException("付款入账凭证文件服务暂不可用，请稍后重试或联系管理员");
    }

    const templateKey = input.templateKey?.trim() || "payment_finance_archive";
    if (templateKey !== "payment_finance_archive") {
      throw new BadRequestException("付款入账凭证模板标识不受支持，请使用标准财务入账凭证模板");
    }
    const departmentScope = input.departmentScope ?? "finance";
    const source = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.paymentRequest.findFirst({
        where: { OR: [{ id: paymentId }, { code: paymentId }] }
      });

      if (!payment) {
        throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
      }

      const financeRecords = await tx.financeRecord.findMany({
        where: { paymentRequestId: payment.id }
      });
      const financeRecordedAmountCents = sumDbMoneyToBigInt(
        financeRecords.map((record) => record.amountCents),
        "财务入账金额"
      );

      if (payment.paidAmountCents <= 0n || financeRecordedAmountCents < payment.paidAmountCents) {
        throw new BadRequestException("财务入账尚未覆盖全部实付金额，不能生成付款 PDF");
      }

      const existingPdf = await tx.pdfDocument.findFirst({
        where: {
          businessType: "payment_request",
          businessId: payment.id,
          templateKey
        }
      });

      if (existingPdf) {
        throw new ConflictException("财务入账凭证 PDF 已留存，不能重复生成");
      }

      return { payment, financeRecordedAmountCents };
    });
    const buffer = renderSimplePdf([
      "财务入账凭证单",
      `付款编号：${source.payment.code}`,
      "凭证类型：财务入账凭证",
      `申请金额：${formatYuan(source.payment.requestedAmountCents)} 元`,
      `批准金额：${formatYuan(source.payment.approvedAmountCents ?? source.payment.requestedAmountCents)} 元`,
      `已实付金额：${formatYuan(source.payment.paidAmountCents)} 元`,
      `财务入账金额：${formatYuan(source.financeRecordedAmountCents)} 元`,
      `生成时间：${approvalDateTime(new Date())}`
    ]);
    const file = await this.files.uploadPrivateFile({
      originalName: `${source.payment.code}-${templateKey}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: actorUserId,
      buffer
    });

    return this.recordPdfArchive(source.payment.id, actorUserId, {
      fileId: file.id,
      templateKey,
      departmentScope
    });
  }
}
