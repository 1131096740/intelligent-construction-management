import { Body, Controller, Get, Param, Patch, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  OperatingCostAttributionAbandonDto,
  OperatingCostAttributionRequestDto,
  OperatingCostAttributionResubmitDto,
  OperatingCostAttributionReviewDto,
  OperatingCostAttributionUpdateDraftDto,
  OperatingCostAttributionWithdrawDto
} from "./dto/operating-cost-attribution.dto";
import { OperatingCostAttributionService } from "./operating-cost-attribution.service";

@Controller("projects/:projectId/cost-attributions")
export class OperatingCostAttributionController {
  constructor(
    private readonly attributions: OperatingCostAttributionService
  ) {}

  @Get()
  @ServiceScopedAuth("服务层按项目可见性与成本归属职责返回待归属和已确认记录；无处理权岗位返回空只读结果")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string
  ) {
    return this.attributions.list(projectId, user.id);
  }

  @Post(":factId")
  @RequireScopedPositions(
    "comprehensive_director",
    "finance_director"
  )
  request(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @Body() body: OperatingCostAttributionRequestDto
  ) {
    return this.attributions.request(projectId, factId, body, user.id);
  }

  @Post(":id/review")
  @RequireScopedPositions(
    "comprehensive_director",
    "finance_director"
  )
  review(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("id") id: string,
    @Body() body: OperatingCostAttributionReviewDto
  ) {
    return this.attributions.review(projectId, id, body, user.id);
  }

  @Post(":id/withdraw")
  @RequireScopedPositions(
    "comprehensive_director",
    "finance_director"
  )
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("id") id: string,
    @Body() body: OperatingCostAttributionWithdrawDto
  ) {
    return this.attributions.withdraw(projectId, id, body, user.id);
  }

  @Patch(":id/draft")
  @RequireScopedPositions(
    "comprehensive_director",
    "finance_director"
  )
  updateDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("id") id: string,
    @Body() body: OperatingCostAttributionUpdateDraftDto
  ) {
    return this.attributions.updateDraft(projectId, id, body, user.id);
  }

  @Post(":id/resubmit")
  @RequireScopedPositions(
    "comprehensive_director",
    "finance_director"
  )
  resubmit(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("id") id: string,
    @Body() body: OperatingCostAttributionResubmitDto
  ) {
    return this.attributions.resubmit(projectId, id, body, user.id);
  }

  @Post(":id/abandon")
  @RequireScopedPositions(
    "comprehensive_director",
    "finance_director"
  )
  abandon(
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Param("id") id: string,
    @Body() body: OperatingCostAttributionAbandonDto
  ) {
    return this.attributions.abandon(projectId, id, body, user.id);
  }
}
