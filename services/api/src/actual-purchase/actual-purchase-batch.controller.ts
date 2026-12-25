import { Body, Controller, Get, GoneException, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ActualPurchaseBatchService } from "./actual-purchase-batch.service";
import {
  AbandonActualPurchaseBatchCorrectionDto,
  ConfirmActualPurchaseBatchCorrectionDto,
  CreateActualPurchaseBatchDto,
  CreateBatchSpotPaymentDto,
  RecordActualPurchaseBatchRefundDto,
  RequestActualPurchaseBatchCorrectionDto,
  ResubmitActualPurchaseBatchCorrectionDto,
  UpdateActualPurchaseBatchCorrectionDraftDto,
  UpdateActualPurchaseBatchDto,
  WithdrawActualPurchaseBatchCorrectionDto
} from "./actual-purchase-batch.dto";

@Controller("actual-purchase-batches")
@ServiceScopedAuth("服务层按物资/综合/财务岗位及项目可见范围校验实际采购批次全流程")
export class ActualPurchaseBatchController {
  constructor(private readonly batches: ActualPurchaseBatchService) {}

  private rejectRetiredWrite(...args: unknown[]): never {
    void args;
    throw new GoneException("实际采购批次写入与更正入口已停用，历史批次仅保留只读查询");
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateActualPurchaseBatchDto) {
    return this.rejectRetiredWrite(user, body);
  }

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("procurementId") procurementId?: string,
    @Query("kind") kind?: string
  ) {
    return this.batches.list(user.id, { procurementId, kind });
  }

  @Get(":batchId")
  detail(@CurrentUser() user: AuthenticatedUser, @Param("batchId") batchId: string) {
    return this.batches.detail(user.id, batchId);
  }

  @Patch(":batchId")
  update(@CurrentUser() user: AuthenticatedUser, @Param("batchId") batchId: string, @Body() body: UpdateActualPurchaseBatchDto) {
    return this.rejectRetiredWrite(user, batchId, body);
  }

  @Post(":batchId/spot-payments")
  createSpotPayment(@CurrentUser() user: AuthenticatedUser, @Param("batchId") batchId: string, @Body() body: CreateBatchSpotPaymentDto) {
    return this.rejectRetiredWrite(user, batchId, body);
  }

  @Post(":batchId/corrections")
  requestCorrection(@CurrentUser() user: AuthenticatedUser, @Param("batchId") batchId: string, @Body() body: RequestActualPurchaseBatchCorrectionDto) {
    return this.rejectRetiredWrite(user, batchId, body);
  }

  @Post(":batchId/corrections/:correctionId/confirmation")
  confirmCorrection(
    @CurrentUser() user: AuthenticatedUser,
    @Param("batchId") batchId: string,
    @Param("correctionId") correctionId: string,
    @Body() body: ConfirmActualPurchaseBatchCorrectionDto
  ) {
    return this.rejectRetiredWrite(user, batchId, correctionId, body);
  }

  @Post(":batchId/corrections/:correctionId/withdrawal")
  withdrawCorrection(
    @CurrentUser() user: AuthenticatedUser,
    @Param("batchId") batchId: string,
    @Param("correctionId") correctionId: string,
    @Body() body: WithdrawActualPurchaseBatchCorrectionDto
  ) {
    return this.rejectRetiredWrite(user, batchId, correctionId, body);
  }

  @Patch(":batchId/corrections/:correctionId/draft")
  updateCorrectionDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param("batchId") batchId: string,
    @Param("correctionId") correctionId: string,
    @Body() body: UpdateActualPurchaseBatchCorrectionDraftDto
  ) {
    return this.rejectRetiredWrite(user, batchId, correctionId, body);
  }

  @Post(":batchId/corrections/:correctionId/resubmission")
  resubmitCorrection(
    @CurrentUser() user: AuthenticatedUser,
    @Param("batchId") batchId: string,
    @Param("correctionId") correctionId: string,
    @Body() body: ResubmitActualPurchaseBatchCorrectionDto
  ) {
    return this.rejectRetiredWrite(user, batchId, correctionId, body);
  }

  @Post(":batchId/corrections/:correctionId/abandonment")
  abandonCorrection(
    @CurrentUser() user: AuthenticatedUser,
    @Param("batchId") batchId: string,
    @Param("correctionId") correctionId: string,
    @Body() body: AbandonActualPurchaseBatchCorrectionDto
  ) {
    return this.rejectRetiredWrite(user, batchId, correctionId, body);
  }

  @Post(":batchId/refunds")
  recordRefund(@CurrentUser() user: AuthenticatedUser, @Param("batchId") batchId: string, @Body() body: RecordActualPurchaseBatchRefundDto) {
    return this.rejectRetiredWrite(user, batchId, body);
  }
}
