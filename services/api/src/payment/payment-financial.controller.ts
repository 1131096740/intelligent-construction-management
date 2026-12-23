import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { IsNotEmpty, IsString } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import {
  AbandonPaymentCorrectionDto,
  ConfirmPaymentCorrectionDto,
  RejectPaymentCorrectionDto,
  RequestPaymentCorrectionDto,
  ResubmitPaymentCorrectionDto,
  UpdatePaymentCorrectionDraftDto,
  WithdrawPaymentCorrectionDto
} from "./dto/request-payment-correction.dto";
import { RecordPaymentRefundDto } from "./dto/record-payment-refund.dto";
import { PaymentCorrectionService } from "./payment-correction.service";
import { PaymentRefundService } from "./payment-refund.service";
import { FinancialCorrectionEntryService } from "./financial-correction-entry.service";

export class FinancialCorrectionEntryQueryDto {
  @IsString({ message: "单据类型必须为字符串" })
  @IsNotEmpty({ message: "请选择单据类型" })
  type!: string;

  @IsString({ message: "业务单号必须为字符串" })
  @IsNotEmpty({ message: "请填写业务单号" })
  id!: string;
}

@Controller("payment-financial")
@ServiceScopedAuth("服务层按项目可见范围、全局/项目财务岗位及审批经办分离校验付款退款与实付更正")
export class PaymentFinancialController {
  constructor(
    private readonly refunds: PaymentRefundService,
    private readonly corrections: PaymentCorrectionService,
    private readonly entry: FinancialCorrectionEntryService
  ) {}

  @Get("payments/:paymentId/refunds/capability")
  refundCapability(@CurrentUser() actor: AuthenticatedUser, @Param("paymentId") paymentId: string) {
    return this.refunds.capability(paymentId, actor.id);
  }

  @Post("payments/:paymentId/executions/:executionId/refunds")
  recordRefund(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("paymentId") paymentId: string,
    @Param("executionId", new ParseUUIDPipe({ version: "4" })) executionId: string,
    @Body() input: RecordPaymentRefundDto
  ) {
    return this.refunds.recordRefund(paymentId, executionId, actor.id, input);
  }

  @Get("corrections/pending")
  listPendingCorrections(@CurrentUser() actor: AuthenticatedUser) {
    return this.corrections.listPendingForDirector(actor.id);
  }

  @Get("payments/:paymentId/corrections")
  listCorrections(@CurrentUser() actor: AuthenticatedUser, @Param("paymentId") paymentId: string) {
    return this.corrections.listForPayment(paymentId, actor.id);
  }

  @Post("payments/:paymentId/executions/:executionId/corrections")
  requestCorrection(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("paymentId") paymentId: string,
    @Param("executionId", new ParseUUIDPipe({ version: "4" })) executionId: string,
    @Body() input: RequestPaymentCorrectionDto
  ) {
    return this.corrections.request(paymentId, executionId, actor.id, input);
  }

  @Post("corrections/:correctionId/confirmation")
  confirmCorrection(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("correctionId", new ParseUUIDPipe({ version: "4" })) correctionId: string,
    @Body() input: ConfirmPaymentCorrectionDto
  ) {
    return this.corrections.confirm(correctionId, actor.id, input);
  }

  @Post("corrections/:correctionId/rejection")
  rejectCorrection(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("correctionId", new ParseUUIDPipe({ version: "4" })) correctionId: string,
    @Body() input: RejectPaymentCorrectionDto
  ) {
    return this.corrections.reject(correctionId, actor.id, input);
  }

  @Post("corrections/:correctionId/withdraw")
  withdrawCorrection(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("correctionId", new ParseUUIDPipe({ version: "4" })) correctionId: string,
    @Body() input: WithdrawPaymentCorrectionDto
  ) {
    return this.corrections.withdraw(correctionId, actor.id, input);
  }

  @Patch("corrections/:correctionId/draft")
  updateCorrectionDraft(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("correctionId", new ParseUUIDPipe({ version: "4" })) correctionId: string,
    @Body() input: UpdatePaymentCorrectionDraftDto
  ) {
    return this.corrections.updateDraft(correctionId, actor.id, input);
  }

  @Post("corrections/:correctionId/resubmit")
  resubmitCorrectionDraft(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("correctionId", new ParseUUIDPipe({ version: "4" })) correctionId: string,
    @Body() input: ResubmitPaymentCorrectionDto
  ) {
    return this.corrections.resubmit(correctionId, actor.id, input);
  }

  @Post("corrections/:correctionId/abandon")
  abandonCorrectionDraft(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("correctionId", new ParseUUIDPipe({ version: "4" })) correctionId: string,
    @Body() input: AbandonPaymentCorrectionDto
  ) {
    return this.corrections.abandon(correctionId, actor.id, input);
  }

  @Get("entry/capability")
  entryCapability(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: FinancialCorrectionEntryQueryDto
  ) {
    return this.entry.capability(query.type, query.id, actor.id);
  }
}
