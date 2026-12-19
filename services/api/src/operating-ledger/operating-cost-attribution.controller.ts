import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  OperatingCostAttributionRequestDto,
  OperatingCostAttributionReviewDto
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
    "finance_accountant",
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
    "finance_accountant",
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
}
