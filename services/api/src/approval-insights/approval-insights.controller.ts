import { Controller, Get, Param, Query } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ApprovalRiskSummaryService } from "./approval-risk-summary.service";
import { ContractDiffService } from "./contract-diff.service";
import { DuplicateRadarService } from "./duplicate-radar.service";

@Controller("approval-insights")
@ServiceScopedAuth("服务层按当前登录人可见项目与单据业务读取权限校验审批洞察、合同比对与防重雷达")
export class ApprovalInsightsController {
  constructor(
    private readonly riskSummary: ApprovalRiskSummaryService,
    private readonly contractDiff: ContractDiffService,
    private readonly duplicateRadar: DuplicateRadarService
  ) {}

  @Get("risk-summary")
  getRiskSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Query("businessType") businessType: string,
    @Query("businessId") businessId: string
  ) {
    return this.riskSummary.getRiskSummary(user.id, businessType, businessId);
  }

  @Get("contract-diff/:contractId")
  getContractDiff(
    @CurrentUser() user: AuthenticatedUser,
    @Param("contractId") contractId: string,
    @Query("targetVersionId") targetVersionId?: string,
    @Query("baseVersionId") baseVersionId?: string
  ) {
    return this.contractDiff.getContractDiff(user.id, contractId, {
      targetVersionId,
      baseVersionId
    });
  }

  @Get("duplicate-radar")
  checkDuplicateRadar(
    @CurrentUser() user: AuthenticatedUser,
    @Query("businessType") businessType?: string,
    @Query("businessId") businessId?: string,
    @Query("projectId") projectId?: string,
    @Query("counterpartyName") counterpartyName?: string,
    @Query("amountCents") amountCents?: string,
    @Query("fileIds") fileIds?: string
  ) {
    const parsedFileIds = fileIds
      ? fileIds.split(",").map((item) => item.trim()).filter(Boolean)
      : undefined;
    return this.duplicateRadar.check(user.id, {
      businessType,
      businessId,
      projectId,
      counterpartyName,
      amountCents,
      fileIds: parsedFileIds
    });
  }
}
