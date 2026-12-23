import { ApprovalTransitionNotificationService } from "./approval-transition-notification.service";
import { RetryDutyNotificationDto } from "./retry-duty-notification.dto";
import { BadRequestException, Body, Controller, Get, Optional, Param, Post, Query } from "@nestjs/common";
import { ArrayNotEmpty, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ApprovalProgressService } from "./approval-progress.service";

class RemindApprovalDto {
  @IsUUID("4", { message: "催办请求无效，请刷新后重试" })
  requestId!: string;

  @Matches(/^[a-f0-9]{64}$/, { message: "审批进度已变化，请刷新后重新确认催办" })
  reminderToken!: string;

  @IsOptional()
  @IsArray({ message: "请选择待审批人" })
  @ArrayNotEmpty({ message: "请选择待审批人" })
  @ArrayUnique({ message: "待审批人不能重复选择" })
  @IsString({ each: true, message: "待审批人无效" })
  recipientIds?: string[];

  @IsOptional()
  @IsString({ message: "催办留言必须是文字" })
  @MaxLength(100, { message: "催办留言不能超过100个字" })
  note?: string;
}

class WithdrawApprovalProgressDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过500个字" })
  reason?: string;
}

@Controller("approval-progress")
@ServiceScopedAuth("服务层按参与者、可查看范围及审批责任身份校验审批进度、短信与催办")
export class ApprovalProgressController {
  constructor(
    private readonly progress: ApprovalProgressService,
    @Optional() private readonly notifications?: ApprovalTransitionNotificationService
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query("cursor") cursor?: string, @Query("businessType") businessType?: string,
    @Query("businessId") businessId?: string, @Query("view") view?: string) {
    // view=viewable 只返回有查看权但非本人参与的流程；默认仍是本人参与范围。
    return this.progress.list(user.id, cursor, businessType, businessId, view === "viewable" ? "viewable" : "participant");
  }

  @Get(":instanceId")
  detail(@Param("instanceId") id: string, @CurrentUser() user: AuthenticatedUser, @Query("view") view?: string) {
    return this.progress.detail(id, user.id, view === "viewable");
  }

  @Get(":instanceId/duty-sms")
  async dutySmsStatus(@Param("instanceId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return { notice: await this.notifications?.status(id, user.id) ?? null };
  }

  @Post(":instanceId/duty-sms/retry")
  retryDutySms(@Param("instanceId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() input: RetryDutyNotificationDto) {
    if (!this.notifications) throw new BadRequestException("短信通知暂不可用");
    return this.notifications.retry(id, user.id, input.attemptId);
  }

  @Post(":instanceId/remind")
  remind(@Param("instanceId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() input: RemindApprovalDto) {
    return this.progress.remind(id, user.id, input.requestId, input.reminderToken, input.recipientIds, input.note);
  }

  @Post(":instanceId/withdraw")
  withdraw(@Param("instanceId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() input?: WithdrawApprovalProgressDto) {
    return this.progress.withdraw(id, user.id, input?.reason);
  }
}
