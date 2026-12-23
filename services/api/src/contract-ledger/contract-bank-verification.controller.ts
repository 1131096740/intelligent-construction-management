import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { ContractBankVerificationNotificationService } from "./contract-bank-verification-notification.service";
import {BadRequestException,Body,Controller,Get,Optional,Param,Patch,Post,Query} from "@nestjs/common";
import {CurrentUser} from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type {AuthenticatedUser} from "../auth/auth.types";
import { ContractBankVerificationService } from "./contract-bank-verification.service";
import {
  AbandonBankVerificationDto,
  DecideBankVerificationDto,
  PrepareBankVerificationDto,
  UpdateBankVerificationDraftDto,
  WithdrawBankVerificationDto
} from "./dto/contract-bank-verification.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
@Controller("contract-bank-verifications")
@ServiceScopedAuth("服务层按全局及分项目财务核验权限与经办分离校验银行账户核验")
export class ContractBankVerificationController{
 constructor(private readonly service:ContractBankVerificationService,
  @Optional() private readonly notifications?:ContractBankVerificationNotificationService){}
 @Get() list(@CurrentUser() u:AuthenticatedUser,@Query("projectId") p:string,@Query("page") page?:string,@Query("status") status?:string){return this.service.list(u.id,p||null,page===undefined?1:Number(page),status);}
 @Post() prepare(@CurrentUser() u:AuthenticatedUser,@Body() b:PrepareBankVerificationDto){return this.service.prepare(u.id,stripUndefinedDtoFields(b));}
 @Get(":id/duty-sms")
 async dutySmsStatus(@CurrentUser() actor:AuthenticatedUser,@Param("id") id:string) {
  return {notice:await this.notifications?.notificationStatus(id,actor.id)??null};
 }
 @Post(":id/duty-sms/retry")
 retryDutySms(@CurrentUser() actor:AuthenticatedUser,@Param("id") id:string,@Body() input:RetryDutyNotificationDto) {
  if(!this.notifications)throw new BadRequestException("短信通知暂不可用");
  return this.notifications.retry(id,actor.id,input.attemptId);
 }
 @Post(":id/decision") decide(@CurrentUser() u:AuthenticatedUser,@Param("id") id:string,@Body() b:DecideBankVerificationDto){return this.service.decide(u.id,id,stripUndefinedDtoFields(b));}
 @Post(":id/withdraw") withdraw(@CurrentUser() u:AuthenticatedUser,@Param("id") id:string,@Body() b:WithdrawBankVerificationDto){return this.service.withdraw(u.id,id,stripUndefinedDtoFields(b));}
 @Patch(":id/draft") updateDraft(@CurrentUser() u:AuthenticatedUser,@Param("id") id:string,@Body() b:UpdateBankVerificationDraftDto){return this.service.updateDraft(u.id,id,stripUndefinedDtoFields(b));}
 @Post(":id/resubmit") resubmitDraft(@CurrentUser() u:AuthenticatedUser,@Param("id") id:string,@Body() b:UpdateBankVerificationDraftDto){return this.service.resubmitDraft(u.id,id,stripUndefinedDtoFields(b));}
 @Post(":id/abandon") abandonDraft(@CurrentUser() u:AuthenticatedUser,@Param("id") id:string,@Body() b:AbandonBankVerificationDto){return this.service.abandonDraft(u.id,id,stripUndefinedDtoFields(b));}
}
