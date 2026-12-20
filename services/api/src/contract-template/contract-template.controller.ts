import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ContractTemplateService } from "./contract-template.service";
import { ContractScenarioService } from "./contract-scenario.service";
import {
  CreateLayoutTemplateDto,
  LayoutTemplatePreviewSampleDataDto,
  PublishTemplateChangeDto,
  UpdateLayoutTemplateVersionDto
} from "./dto/layout-template.dto";
import { LayoutTemplateService } from "./layout-template.service";
import { ConfirmLayoutSourceMappingDto, SaveLayoutSourceMappingDto } from "./dto/layout-source-mapping.dto";

const TEMPLATE_MAINTENANCE_POSITIONS = ["contract_director"] as const;
const TEMPLATE_PUBLICATION_POSITIONS = ["contract_director"] as const;
const TEMPLATE_SCENARIO_READ_POSITIONS = ["contract_director", "super_admin", "chairman"] as const;
const TEMPLATE_READ_POSITIONS = ["contract_staff", "contract_director", "chairman"] as const;

@Controller()
export class ContractTemplateController {
  constructor(
    private readonly templates: ContractTemplateService,
    private readonly layouts: LayoutTemplateService,
    private readonly scenarios: ContractScenarioService
  ) {}

  @Get("contract-business-scenarios/available")
  @RequireProjectRole("contract.create")
  listAvailableScenarios(
    @Query("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.scenarios.listAvailable(projectId, user.id);
  }

  @Get("contract-business-scenarios/recommendations")
  @RequireProjectRole("contract.create")
  recommendScenarioTemplates(
    @Query("projectId") projectId: string,
    @Query("scenarioId") scenarioId: string,
    @Query("contractTypeKey") contractTypeKey: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.scenarios.recommend(projectId, user.id, scenarioId, contractTypeKey);
  }

  @Get("contract-business-scenarios")
  @RequireGlobalPositions(...TEMPLATE_SCENARIO_READ_POSITIONS)
  listScenarioGovernance(@CurrentUser() user: AuthenticatedUser) {
    return this.scenarios.listGovernance(user.id);
  }

  @Get("contract-layout-templates")
  @ServiceScopedAuth("已登录用户读取已发布且不含敏感业务数据的版式模板公开目录")
  listPublishedLayouts(@Query("contractTypeKey") contractTypeKey?: string) {
    return this.layouts.listPublishedLayouts(contractTypeKey);
  }

  @Get("contract-layout-templates/creation-capability")
  @RequireGlobalPositions("contract_director")
  getLayoutCreationCapability(@CurrentUser() user: AuthenticatedUser) {
    return this.layouts.creationCapability(user.id);
  }

  @Get("contract-layout-templates/maintenance")
  @RequireGlobalPositions("contract_director")
  listMaintainedLayouts(@CurrentUser() user: AuthenticatedUser) {
    return this.layouts.listMaintainedLayouts(user.id);
  }

  @Post("contract-layout-templates")
  @RequireGlobalPositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  createLayout(
    @Body()
    body: CreateLayoutTemplateDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.createLayout(user.id, body);
  }

  @Get("contract-layout-templates/:templateId")
  @RequireGlobalPositions(...TEMPLATE_READ_POSITIONS)
  getLayoutTemplate(
    @Param("templateId") templateId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("includeHistory") includeHistory?: string
  ) {
    return this.layouts.getLayoutTemplate(templateId, user.id, includeHistory === "true");
  }

  @Patch("contract-layout-template-versions/:versionId")
  @RequireGlobalPositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  updateLayoutDraftVersion(
    @Param("versionId") versionId: string,
    @Body() body: UpdateLayoutTemplateVersionDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.updateDraftVersion(versionId, user.id, body);
  }

  @Post("contract-layout-template-versions/:versionId/inspection")
  @RequireGlobalPositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  inspectLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.inspectVersion(versionId, user.id);
  }

  @Get("contract-layout-template-versions/:versionId/maintenance-capability")
  @RequireGlobalPositions("contract_director")
  getLayoutVersionMaintenanceCapability(@Param("versionId") versionId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.layouts.versionMaintenanceCapability(versionId, user.id);
  }

  @Get("contract-layout-template-versions/:versionId/source-positions")
  @RequireGlobalPositions("contract_director")
  layoutSourcePositions(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.sourcePositions(versionId, user.id);
  }

  @Patch("contract-layout-template-versions/:versionId/source-mapping")
  @RequireGlobalPositions("contract_director")
  saveLayoutSourceMapping(
    @Param("versionId") versionId: string,
    @Body() body: SaveLayoutSourceMappingDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.saveSourceMapping(versionId, user.id, body);
  }

  @Post("contract-layout-template-versions/:versionId/source-mapping-confirmation")
  @RequireGlobalPositions("contract_director")
  confirmLayoutSourceMapping(
    @Param("versionId") versionId: string,
    @Body() body: ConfirmLayoutSourceMappingDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.confirmSourceMapping(versionId, user.id, body);
  }

  @Post("contract-layout-template-versions/:versionId/preview-generation")
  @RequireGlobalPositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  queueLayoutPreview(
    @Param("versionId") versionId: string,
    @Body() sampleData: LayoutTemplatePreviewSampleDataDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.queuePreview(versionId, user.id, sampleData);
  }

  @Get("contract-layout-template-versions/:versionId/preview-generation")
  @RequireGlobalPositions(...TEMPLATE_READ_POSITIONS)
  getLayoutPreview(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.getLatestPreview(versionId, user.id);
  }

  @Post("contract-layout-template-versions/:versionId/submission")
  @RequireGlobalPositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  submitLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.submitVersion(versionId, user.id);
  }

  @Post("contract-layout-template-versions/:versionId/publication")
  @RequireGlobalPositions(...TEMPLATE_PUBLICATION_POSITIONS)
  publishLayout(
    @Param("versionId") versionId: string,
    @Body() body: PublishTemplateChangeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.publishVersion(versionId, user.id, body.changeSummary);
  }

  @Post("contract-layout-template-versions/:versionId/clone")
  @RequireGlobalPositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  cloneLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.cloneVersion(versionId, user.id);
  }

  @Post("contract-layout-template-versions/:versionId/stop")
  @RequireGlobalPositions(...TEMPLATE_PUBLICATION_POSITIONS)
  stopLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.stopVersion(versionId, user.id);
  }

  // ---------------------------------------------------------------------------
  // Business templates
  // ---------------------------------------------------------------------------

  @Get("contract-templates")
  @ServiceScopedAuth("已登录用户读取已发布且不含敏感业务数据的合同业务模板公开目录")
  listPublished(@Query("contractTypeKey") contractTypeKey?: string) {
    return this.templates.listPublished(contractTypeKey);
  }

  @Get("contract-templates/:templateId")
  @RequireGlobalPositions(...TEMPLATE_READ_POSITIONS)
  getTemplate(
    @Param("templateId") templateId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("includeHistory") includeHistory?: string
  ) {
    return this.templates.getTemplate(templateId, user.id, includeHistory === "true");
  }

  // ---------------------------------------------------------------------------
  // Standard clauses
  // ---------------------------------------------------------------------------

  @Get("standard-clauses")
  @ServiceScopedAuth("已登录用户读取已发布标准条款公开目录")
  listPublishedClauses(@Query("category") category?: string) {
    return this.templates.listPublishedClauses(category);
  }

  @Get("standard-clauses/history")
  @RequireGlobalPositions(...TEMPLATE_READ_POSITIONS)
  listClauseHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query("category") category?: string
  ) {
    return this.templates.listClauseHistory(user.id, category);
  }
}
