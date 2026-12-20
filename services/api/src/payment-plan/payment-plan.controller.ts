import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query
} from "@nestjs/common";
import { ACTION_REQUIRED_ROLES } from "@jiangkong/shared-domain";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  ApprovePaymentPlanDto,
  CreatePaymentPlanDto,
  DeletePaymentPlanDto,
  PaymentPlanBalancePreviewQueryDto,
  PaymentPlanCreateCapabilityQueryDto,
  PaymentPlanListQueryDto,
  PaymentPlanProjectCandidatesQueryDto,
  RejectPaymentPlanDto,
  SubmitPaymentPlanDto,
  UpdatePaymentPlanDto,
  WithdrawPaymentPlanDto
} from "./dto/payment-plan.dto";
import { PaymentPlanBalanceService } from "./payment-plan-balance.service";
import { PaymentPlanCandidateService } from "./payment-plan-candidate.service";
import { PaymentPlanService } from "./payment-plan.service";

@Controller("project-fund-plans")
export class PaymentPlanController {
  constructor(
    private readonly plans: PaymentPlanService,
    private readonly candidates: PaymentPlanCandidateService,
    private readonly balance: PaymentPlanBalanceService,
    private readonly projectVisibility: ProjectVisibilityService
  ) {}

  @Get("create-capability")
  @ServiceScopedAuth("服务层按项目或全站查阅/编制岗位返回项目资金计划创建能力（无编制权限时返回 canCreate: false，严格排除出纳与会计编制）")
  createCapability(
    @Query() query: PaymentPlanCreateCapabilityQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.createCapability(query.projectId, user.id);
  }

  @Get("project-candidates")
  @RequireProjectRole("payment_plan.create")
  projectCandidates(
    @Query() query: PaymentPlanProjectCandidatesQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.candidates.getProjectCandidates({
      projectId: query.projectId,
      actorUserId: user.id,
      excludePlanId: query.excludePlanId
    });
  }

  @Get("balance-preview")
  @RequireProjectRole("payment_plan.read")
  async balancePreview(
    @Query() query: PaymentPlanBalancePreviewQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
      user.id,
      query.projectId
    );
    return this.balance.getBalancePreview({
      projectId: query.projectId,
      actorUserId: user.id,
      effectiveRoleKeys,
      excludePlanId: query.excludePlanId
    });
  }

  @Get()
  @RequireScopedPositions(...ACTION_REQUIRED_ROLES["payment_plan.read"])
  @ServiceScopedAuth("服务层按登录人可见项目与分项目岗位严格过滤项目资金计划台账")
  async list(
    @Query() query: PaymentPlanListQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(user.id);
    return this.plans.list(query, visibleProjectIds, user.id);
  }

  @Get(":id")
  @ServiceScopedAuth("服务层按登录人可见项目、有效角色与余额分级脱敏规则校验项目资金计划详情")
  async detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(user.id);
    return this.plans.detail(id, visibleProjectIds, user.id);
  }

  @Post()
  @RequireProjectRole("payment_plan.create")
  create(@Body() body: CreatePaymentPlanDto, @CurrentUser() user: AuthenticatedUser) {
    return this.plans.create(body, user.id);
  }

  @Patch(":id")
  @ServiceScopedAuth("服务层按项目编制岗位与可编辑状态校验项目资金计划修改权限")
  update(
    @Param("id") id: string,
    @Body() body: UpdatePaymentPlanDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.update(id, body, user.id);
  }

  @Delete(":id")
  @ServiceScopedAuth("服务层按项目编制岗位与计划状态校验草稿删除或已提作废权限")
  removeOrVoid(
    @Param("id") id: string,
    @Body() body: DeletePaymentPlanDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.removeOrVoid(id, body ?? {}, user.id);
  }

  @Post(":id/submit")
  @ServiceScopedAuth("服务层按项目提交岗位、容量锁与审批节点配置校验项目资金计划提交")
  submit(
    @Param("id") id: string,
    @Body() body: SubmitPaymentPlanDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.submit(id, body, user.id);
  }

  @Post(":id/withdraw")
  @ServiceScopedAuth("服务层按提交人身份与撤回岗位校验项目资金计划撤回权限")
  withdraw(
    @Param("id") id: string,
    @Body() body: WithdrawPaymentPlanDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.withdraw(id, body ?? {}, user.id);
  }

  @Post(":id/approve")
  @ServiceScopedAuth("服务层按冻结并联审批职责、委托关系与自审密码核验校验项目资金计划签批")
  approve(
    @Param("id") id: string,
    @Body() body: ApprovePaymentPlanDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.approve(id, body ?? {}, user.id);
  }

  @Post(":id/reject")
  @ServiceScopedAuth("服务层按冻结并联审批职责与委托关系校验项目资金计划驳回")
  reject(
    @Param("id") id: string,
    @Body() body: RejectPaymentPlanDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.plans.reject(id, body, user.id);
  }
}
