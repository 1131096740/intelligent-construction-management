import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";

import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  AuthorityLifecycleDto,
  CreateAffiliateClearingAuthorityDto,
  WithdrawAffiliateClearingAuthorityDto
} from "./affiliate-clearing-authority.dto";
import { AffiliateClearingAuthorityService } from "./affiliate-clearing-authority.service";

@Controller("affiliate-clearing-authorities")
export class AffiliateClearingAuthorityController {
  constructor(private readonly authorities: AffiliateClearingAuthorityService) {}

  @Get("options")
  @ServiceScopedAuth("服务层按登录人清分权限校验权威清分主体可选项读取")
  options(@CurrentUser() user: AuthenticatedUser, @Query("projectId") projectId?: string) {
    return this.authorities.options(user.id, projectId);
  }

  @Get("allocation-options/:caseId")
  @ServiceScopedAuth("服务层按登录人清分与发票分配读取权限校验可选清分依据")
  allocationOptions(@CurrentUser() user: AuthenticatedUser, @Param("caseId") caseId: string) {
    return this.authorities.allocationOptions(user.id, caseId);
  }

  @Post()
  @RequireProjectRole("clearing.prepare")
  create(@CurrentUser() user: AuthenticatedUser, @Body() input: CreateAffiliateClearingAuthorityDto) {
    return this.authorities.createAuthority(user.id, input);
  }

  @Post(":authorityId/submit")
  @RequireProjectRole("clearing.submit")
  submit(@CurrentUser() user: AuthenticatedUser, @Param("authorityId") authorityId: string, @Body() input: AuthorityLifecycleDto) {
    return this.authorities.submitAuthority(user.id, authorityId, input);
  }

  @Post(":authorityId/confirm")
  @RequireProjectRole("clearing.confirm")
  confirm(@CurrentUser() user: AuthenticatedUser, @Param("authorityId") authorityId: string, @Body() input: AuthorityLifecycleDto) {
    return this.authorities.confirmAuthority(user.id, authorityId, input);
  }

  @Post(":authorityId/return")
  @RequireProjectRole("clearing.return")
  return(@CurrentUser() user: AuthenticatedUser, @Param("authorityId") authorityId: string, @Body() input: AuthorityLifecycleDto) {
    return this.authorities.returnAuthority(user.id, authorityId, input);
  }

  @Post(":authorityId/withdraw")
  @RequireProjectRole("clearing.submit")
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param("authorityId") authorityId: string,
    @Body() input?: WithdrawAffiliateClearingAuthorityDto
  ) {
    return this.authorities.withdrawAuthority(user.id, authorityId, input);
  }

}
