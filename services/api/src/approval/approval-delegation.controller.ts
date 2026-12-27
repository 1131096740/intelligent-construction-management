import { Body, Controller, Delete, Get, Param, Post, Query } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ApprovalDelegationService } from "./approval-delegation.service";
import { CreateApprovalDelegationDto } from "./dto/create-approval-delegation.dto";
import { RevokeApprovalDelegationDto } from "./dto/revoke-approval-delegation.dto";

// 委托台账：任何登录用户都可管理自己的委托关系，无需业务审批岗位，故不挂 @RequireProjectRole。
@Controller("approval-delegations")
@ServiceScopedAuth("服务层按当前登录人本人委托与受托身份校验审批委托管理")
export class ApprovalDelegationController {
  constructor(private readonly delegations: ApprovalDelegationService) {}

  @Post()
  create(@Body() body: CreateApprovalDelegationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.delegations.create(user.id, body);
  }

  @Get("duty-capability")
  dutyCapability(@CurrentUser() user: AuthenticatedUser, @Query("dutyId") dutyId: string) {
    return this.delegations.dutyCapability(user.id, dutyId);
  }

  @Get(":delegationId/revoke-capability")
  revokeCapability(@CurrentUser() user: AuthenticatedUser, @Param("delegationId") delegationId: string) {
    return this.delegations.revokeCapability(user.id, delegationId);
  }

  @Get("user-options")
  userOptions(@CurrentUser() user: AuthenticatedUser, @Query("dutyId") dutyId?: string) {
    return this.delegations.listActiveUserOptions(user.id, dutyId);
  }

  @Get("duty-options")
  dutyOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.delegations.listDutyOptions(user.id);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.delegations.listForUser(user.id);
  }

  @Delete(":delegationId")
  revoke(
    @Param("delegationId") delegationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: RevokeApprovalDelegationDto,
    @Query("reason") queryReason?: string
  ) {
    const safeQueryReason = typeof queryReason === "string" ? queryReason.trim() : "";
    const reason = body?.reason?.trim() || safeQueryReason || "";
    return this.delegations.revoke(delegationId, user.id, reason || undefined);
  }
}
