import { Controller, Get, Query } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { FundsWorkbenchService } from "./funds-workbench.service";

@Controller("funds-workbench")
export class FundsWorkbenchController {
  constructor(private readonly funds: FundsWorkbenchService) {}

  @Get()
  @RequireScopedPositions("finance_staff", "finance_director", "comprehensive_director", "chairman")
  @ServiceScopedAuth("服务层按登录人全局与项目级财务/综合主管范围过滤资金工作台")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") view?: string,
    @Query("source") source?: string,
    @Query("sort") sort?: string
  ) {
    return this.funds.list(user.id, { view, source, sort });
  }
}
