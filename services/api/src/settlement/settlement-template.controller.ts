import { Controller, Get, Param, Query } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { SettlementTemplateService } from "./settlement-template.service";

@Controller()
@RequireGlobalPositions("contract_director", "super_admin", "chairman")
export class SettlementTemplateGovernanceController {
  constructor(private readonly templates: SettlementTemplateService) {}

  @Get("settlement-templates")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("includeHistory") includeHistory?: string
  ) {
    return this.templates.listGovernance(user.id, includeHistory === "true");
  }

  @Get("settlement-templates/:templateId")
  get(
    @Param("templateId") templateId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("includeHistory") includeHistory?: string
  ) {
    return this.templates.get(templateId, user.id, includeHistory === "true");
  }
}

@Controller("settlement-workbench")
export class SettlementTemplateRecommendationController {
  constructor(private readonly templates: SettlementTemplateService) {}

  @Get("projects/:projectId/contract-versions/:contractVersionId/template-recommendations")
  @RequireProjectRole("settlement.create")
  recommend(
    @Param("projectId") projectId: string,
    @Param("contractVersionId") contractVersionId: string
  ) {
    return this.templates.recommend(projectId, contractVersionId);
  }
}
