import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { EconomicFinanceNotificationService } from "./economic-finance-notification.service";
import { Body, Controller, Get, Optional, ServiceUnavailableException, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ContractEconomicReviewService } from "./contract-economic-review.service";
import {
  AbandonEconomicReviewDto,
  DecideEconomicReviewDto,
  PrepareEconomicReviewDto,
  PrepareEconomicSettlementDto,
  UpdateEconomicReviewDraftDto,
  WithdrawEconomicReviewDto
} from "./dto/contract-economic-review.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
@Controller("contract-economic-reviews")
@ServiceScopedAuth("服务层按分项目角色、待办身份与经办复核分离校验合同经济复核")
export class ContractEconomicReviewController {
 constructor(private readonly reviews:ContractEconomicReviewService, @Optional() private readonly notifications?: EconomicFinanceNotificationService){}
 @Get("counterparties") counterparties(@CurrentUser() user:AuthenticatedUser,@Query("projectId") projectId:string){return this.reviews.counterparties(user.id,projectId);}
 @Get() list(@CurrentUser() user:AuthenticatedUser,@Query("projectId") projectId:string){return this.reviews.list(user.id,projectId);}
 @Post() prepare(@CurrentUser() user:AuthenticatedUser,@Body() input:PrepareEconomicReviewDto){return this.reviews.prepare(user.id,stripUndefinedDtoFields(input));}
 @Post("settlement-coverage") prepareSettlement(@CurrentUser() user:AuthenticatedUser,@Body() input:PrepareEconomicSettlementDto){return this.reviews.prepareSettlement(user.id,stripUndefinedDtoFields(input));}
 @Get(":id/duty-sms")
 dutySms(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
   if (!this.notifications) throw new ServiceUnavailableException("待办短信状态暂不可用");
   return this.notifications.status(id, user.id);
 }
 @Post(":id/duty-sms/retry")
 retryDutySms(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: RetryDutyNotificationDto) {
   if (!this.notifications) throw new ServiceUnavailableException("待办短信状态暂不可用");
   return this.notifications.retry(id, user.id, body.attemptId);
 }
 @Post(":id/decision") decide(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:DecideEconomicReviewDto){return this.reviews.decide(user.id,id,stripUndefinedDtoFields(input));}
 @Post(":id/withdraw") withdraw(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:WithdrawEconomicReviewDto){return this.reviews.withdraw(user.id,id,stripUndefinedDtoFields(input));}
 @Patch(":id/draft") updateDraft(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:UpdateEconomicReviewDraftDto){return this.reviews.updateDraft(user.id,id,stripUndefinedDtoFields(input));}
 @Post(":id/resubmit") resubmitDraft(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:UpdateEconomicReviewDraftDto){return this.reviews.resubmitDraft(user.id,id,stripUndefinedDtoFields(input));}
 @Post(":id/abandon") abandonDraft(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:AbandonEconomicReviewDto){return this.reviews.abandonDraft(user.id,id,stripUndefinedDtoFields(input));}
}
