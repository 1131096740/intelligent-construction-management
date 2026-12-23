import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { UpwardReceiptMatchNotificationService } from "./upward-receipt-match-notification.service";
import {Body,Controller,Get, Optional, ServiceUnavailableException,Param,Patch,Post,Query} from "@nestjs/common";
import {CurrentUser} from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type {AuthenticatedUser} from "../auth/auth.types";
import { UpwardReceiptMatchService } from "./upward-receipt-match.service";
import {
  AbandonReceiptMatchDto,
  DecideReceiptMatchDto,
  PrepareReceiptMatchDto,
  UpdateReceiptMatchDraftDto,
  WithdrawReceiptMatchDto
} from "./dto/upward-receipt-match.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
@Controller("upward-receipt-matches")
@ServiceScopedAuth("服务层按分项目角色、待办身份与经办核对分离校验对上收款匹配")
export class UpwardReceiptMatchController {
 constructor(private readonly service:UpwardReceiptMatchService, @Optional() private readonly notifications?: UpwardReceiptMatchNotificationService){}
 @Get() list(@CurrentUser() user:AuthenticatedUser,@Query("projectId") projectId:string){return this.service.list(user.id,projectId);}
 @Post() prepare(@CurrentUser() user:AuthenticatedUser,@Body() input:PrepareReceiptMatchDto){return this.service.prepare(user.id,stripUndefinedDtoFields(input));}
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
 @Post(":id/decision") decide(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:DecideReceiptMatchDto){return this.service.decide(user.id,id,stripUndefinedDtoFields(input));}
 @Post(":id/withdraw") withdraw(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:WithdrawReceiptMatchDto){return this.service.withdraw(user.id,id,stripUndefinedDtoFields(input));}
 @Patch(":id/draft") updateDraft(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:UpdateReceiptMatchDraftDto){return this.service.updateDraft(user.id,id,stripUndefinedDtoFields(input));}
 @Post(":id/resubmit") resubmitDraft(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:UpdateReceiptMatchDraftDto){return this.service.resubmitDraft(user.id,id,stripUndefinedDtoFields(input));}
 @Post(":id/abandon") abandonDraft(@CurrentUser() user:AuthenticatedUser,@Param("id") id:string,@Body() input:AbandonReceiptMatchDto){return this.service.abandonDraft(user.id,id,stripUndefinedDtoFields(input));}
}
