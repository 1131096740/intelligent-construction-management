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
import { RequirePositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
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
const TEMPLATE_SCENARIO_GOVERNANCE_POSITIONS = ["contract_director", "super_admin"] as const;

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
  @RequirePositions(...TEMPLATE_SCENARIO_GOVERNANCE_POSITIONS)
  listScenarioGovernance(@CurrentUser() user: AuthenticatedUser) {
    return this.scenarios.listGovernance(user.id);
  }

  @Get("contract-layout-templates")
  listPublishedLayouts(@Query("contractTypeKey") contractTypeKey?: string) {
    return this.layouts.listPublishedLayouts(contractTypeKey);
  }

  @Get("contract-layout-templates/creation-capability")
  @RequirePositions("contract_director")
  getLayoutCreationCapability(@CurrentUser() user: AuthenticatedUser) {
    return this.layouts.creationCapability(user.id);
  }

  @Get("contract-layout-templates/maintenance")
  @RequirePositions("contract_director")
  listMaintainedLayouts(@CurrentUser() user: AuthenticatedUser) {
    return this.layouts.listMaintainedLayouts(user.id);
  }

  @Post("contract-layout-templates")
  @RequirePositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  createLayout(
    @Body()
    body: CreateLayoutTemplateDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.createLayout(user.id, body);
  }

  @Get("contract-layout-templates/:templateId")
  @RequirePositions("contract_staff", "contract_director")
  getLayoutTemplate(
    @Param("templateId") templateId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("includeHistory") includeHistory?: string
  ) {
    return this.layouts.getLayoutTemplate(templateId, user.id, includeHistory === "true");
  }

  @Patch("contract-layout-template-versions/:versionId")
  @RequirePositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  updateLayoutDraftVersion(
    @Param("versionId") versionId: string,
    @Body() body: UpdateLayoutTemplateVersionDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.updateDraftVersion(versionId, user.id, body);
  }

  @Post("contract-layout-template-versions/:versionId/inspection")
  @RequirePositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  inspectLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.inspectVersion(versionId, user.id);
  }

  @Get("contract-layout-template-versions/:versionId/maintenance-capability")
  @RequirePositions("contract_director")
  getLayoutVersionMaintenanceCapability(@Param("versionId") versionId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.layouts.versionMaintenanceCapability(versionId, user.id);
  }

  @Get("contract-layout-template-versions/:versionId/source-positions")
  @RequirePositions("contract_director")
  layoutSourcePositions(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.sourcePositions(versionId, user.id);
  }

  @Patch("contract-layout-template-versions/:versionId/source-mapping")
  @RequirePositions("contract_director")
  saveLayoutSourceMapping(
    @Param("versionId") versionId: string,
    @Body() body: SaveLayoutSourceMappingDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.saveSourceMapping(versionId, user.id, body);
  }

  @Post("contract-layout-template-versions/:versionId/source-mapping-confirmation")
  @RequirePositions("contract_director")
  confirmLayoutSourceMapping(
    @Param("versionId") versionId: string,
    @Body() body: ConfirmLayoutSourceMappingDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.confirmSourceMapping(versionId, user.id, body);
  }

  @Post("contract-layout-template-versions/:versionId/preview-generation")
  @RequirePositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  queueLayoutPreview(
    @Param("versionId") versionId: string,
    @Body() sampleData: LayoutTemplatePreviewSampleDataDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.queuePreview(versionId, user.id, sampleData);
  }

  @Get("contract-layout-template-versions/:versionId/preview-generation")
  @RequirePositions("contract_staff", "contract_director")
  getLayoutPreview(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.getLatestPreview(versionId, user.id);
  }

  @Post("contract-layout-template-versions/:versionId/submission")
  @RequirePositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  submitLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.submitVersion(versionId, user.id);
  }

  @Post("contract-layout-template-versions/:versionId/publication")
  @RequirePositions(...TEMPLATE_PUBLICATION_POSITIONS)
  publishLayout(
    @Param("versionId") versionId: string,
    @Body() body: PublishTemplateChangeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.publishVersion(versionId, user.id, body.changeSummary);
  }

  @Post("contract-layout-template-versions/:versionId/clone")
  @RequirePositions(...TEMPLATE_MAINTENANCE_POSITIONS)
  cloneLayout(
    @Param("versionId") versionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.layouts.cloneVersion(versionId, user.id);
  }

  @Post("contract-layout-template-versions/:versionId/stop")
  @RequirePositions(...TEMPLATE_PUBLICATION_POSITIONS)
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
  listPublished(@Query("contractTypeKey") contractTypeKey?: string) {
    return this.templates.listPublished(contractTypeKey);
  }

  @Get("contract-templates/:templateId")
  @RequirePositions("contract_staff", "contract_director")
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
  listPublishedClauses(@Query("category") category?: string) {
    return this.templates.listPublishedClauses(category);
  }

  @Get("standard-clauses/history")
  @RequirePositions("contract_staff", "contract_director")
  listClauseHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query("category") category?: string
  ) {
    return this.templates.listClauseHistory(user.id, category);
  }
}
