import { Controller, Get, Param } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { ContractBillTransitionService } from "./contract-bill-transition.service";

@ContractCutoverSurface()
@Controller("contract-versions/:toContractVersionId/bill-transitions")
@ServiceScopedAuth("服务层按登录人合同版本可见与经办权限读取清单衔接映射")
export class ContractBillTransitionController {
  constructor(private readonly transitions: ContractBillTransitionService) {}

  @Get()
  list(@Param("toContractVersionId") toContractVersionId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.transitions.listMappings(toContractVersionId, user.id);
  }

  @Get("options")
  options(@Param("toContractVersionId") toContractVersionId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.transitions.listOptions(toContractVersionId, user.id);
  }
}
