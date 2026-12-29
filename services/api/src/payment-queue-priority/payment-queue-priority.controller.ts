import { Body, Controller, Get, Put, Query } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  QueryPaymentQueuePriorityCapabilityDto,
  SetPaymentQueuePriorityDto
} from "./payment-queue-priority.dto";
import { PaymentQueuePriorityService } from "./payment-queue-priority.service";

@Controller("payment-queue-priorities")
@ServiceScopedAuth(
  "服务层按出纳、财务主管、公共现金保管人（限公共现金单）及董事长/总经理岗位校验待付款优先级标记权限"
)
export class PaymentQueuePriorityController {
  constructor(private readonly service: PaymentQueuePriorityService) {}

  @Get("capability")
  getCapability(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: QueryPaymentQueuePriorityCapabilityDto
  ) {
    return this.service.getCapability(user.id, query.businessType, query.businessId);
  }

  @Put()
  setPriority(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SetPaymentQueuePriorityDto
  ) {
    return this.service.setPriority(user.id, body);
  }
}
