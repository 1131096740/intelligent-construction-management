import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ActPrincipalReturnDto, ApplyPrincipalReturnDto, PayPrincipalReturnDto, ReversePrincipalReturnPaymentDto } from "./fund-principal-return.dto";
import { FundPrincipalReturnNotificationService } from "./fund-principal-return-notification.service";
import { FundPrincipalReturnService } from "./fund-principal-return.service";

@Controller("fund-accounts/principal-returns")
export class FundPrincipalReturnController {
  constructor(private readonly returns: FundPrincipalReturnService, private readonly notices: FundPrincipalReturnNotificationService) {}

  @ServiceScopedAuth("服务层按当前登录人资金全局岗位或待办审批节点身份读取本金归还列表")
  @Get()
  list(@CurrentUser() actor: AuthenticatedUser) { return this.returns.list(actor.id); }

  @RequireGlobalPositions("comprehensive_director")
  @Post("applications")
  apply(@CurrentUser() actor: AuthenticatedUser, @Body() input: ApplyPrincipalReturnDto) {
    return this.returns.apply(actor.id,input);
  }

  @ServiceScopedAuth("服务层按当前登录人审批节点/申请人身份校验本金归还动作权限")
  @Post("applications/:id/actions")
  act(@CurrentUser() actor: AuthenticatedUser, @Param("id",new ParseUUIDPipe({version:"4"})) id: string, @Body() input: ActPrincipalReturnDto) {
    return this.returns.act(actor.id,id,input);
  }

  @RequireGlobalPositions("comprehensive_director","finance_staff","finance_director")
  @Post("applications/:id/payments")
  pay(@CurrentUser() actor: AuthenticatedUser, @Param("id",new ParseUUIDPipe({version:"4"})) id: string, @Body() input: PayPrincipalReturnDto) {
    return this.returns.pay(actor.id,id,input);
  }

  @RequireGlobalPositions("finance_director", "comprehensive_director")
  @Post("applications/:id/payments/:paymentId/reverse")
  reversePayment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id", new ParseUUIDPipe({ version: "4" })) id: string,
    @Param("paymentId", new ParseUUIDPipe({ version: "4" })) paymentId: string,
    @Body() input: ReversePrincipalReturnPaymentDto
  ) {
    return this.returns.reversePayment(actor.id, id, paymentId, input);
  }

  @ServiceScopedAuth("服务层按当前待办/经办责任身份校验本金归还短信状态查询权限")
  @Get("applications/:id/duty-sms/:dutyKey")
  dutySms(@CurrentUser() actor: AuthenticatedUser, @Param("id",new ParseUUIDPipe({version:"4"})) id: string,
    @Param("dutyKey") dutyKey: string) {
    return this.notices.status(id, actor.id, dutyKey);
  }

  @ServiceScopedAuth("服务层按当前待办/经办责任身份校验本金归还短信重发权限")
  @Post("applications/:id/duty-sms/:dutyKey/retry")
  retryDutySms(@CurrentUser() actor: AuthenticatedUser, @Param("id",new ParseUUIDPipe({version:"4"})) id: string,
    @Param("dutyKey") dutyKey: string, @Body() input: RetryDutyNotificationDto) {
    return this.notices.retry(id, actor.id, dutyKey, input.attemptId);
  }

  @ServiceScopedAuth("服务层按操作人幂等命令键隔离本金归还回执查询")
  @Get("results/:key")
  result(@CurrentUser() actor: AuthenticatedUser, @Param("key",new ParseUUIDPipe({version:"4"})) key: string) {
    return this.returns.result(actor.id,key);
  }
}
