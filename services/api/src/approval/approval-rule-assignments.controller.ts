import { Controller, Get, Query } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ApprovalRuleAssignmentsService } from "./approval-rule-assignments.service";

@Controller("approval-rule-assignments")
@ServiceScopedAuth("服务层按当前登录人可见项目范围返回该项目审批人配置")
export class ApprovalRuleAssignmentsController {
  constructor(private readonly assignments: ApprovalRuleAssignmentsService) {}
  @Get()
  read(@CurrentUser() actor: AuthenticatedUser, @Query("projectId") projectId?: string) {
    return this.assignments.read(actor.id, projectId);
  }
}
