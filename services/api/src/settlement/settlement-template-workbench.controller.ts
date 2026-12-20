import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { SettlementTemplateService } from "./settlement-template.service";
import { CreateTemplateWorkbenchDto, PublishTemplateWorkbenchDto, TemplateWorkbenchRevisionDto, UpdateTemplateWorkbenchDto } from "./dto/settlement-template-workbench.dto";
import { DiscardSettlementTemplateVersionDto } from "./dto/discard-settlement-template-version.dto";
import { SettlementTemplatePreviewDownloadDto } from "./dto/settlement-template.dto";

@Controller("settlement-template-workbench")
export class SettlementTemplateWorkbenchController {
  constructor(private readonly templates: SettlementTemplateService) {}

  @Get("capability")
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  capability(@CurrentUser() user: AuthenticatedUser) {
    return this.templates.workbenchCapability(user.id);
  }

  @Get("templates")
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  list(@CurrentUser() user: AuthenticatedUser, @Query("includeHistory") history?: string) {
    return this.templates.listGovernance(user.id, history === "true");
  }

  @Get("templates/:templateId")
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  get(@Param("templateId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.get(id, user.id, true);
  }

  @Post("templates")
  @RequireGlobalPositions("contract_director", "super_admin")
  create(@Body() input: CreateTemplateWorkbenchDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.create(user.id, input, input.definitionVersion);
  }

  @Get("versions/:versionId/capability")
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  versionCapability(@Param("versionId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.workbenchVersionCapability(id, user.id);
  }

  @Patch("versions/:versionId")
  @RequireGlobalPositions("contract_director", "super_admin")
  update(@Param("versionId") id: string, @Body() input: UpdateTemplateWorkbenchDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.updateDraft(id, user.id, input, input.definitionVersion);
  }

  @Post("versions/:versionId/inspection")
  @RequireGlobalPositions("contract_director", "super_admin")
  inspect(@Param("versionId") id: string, @Body() input: TemplateWorkbenchRevisionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.inspect(id, user.id, input);
  }

  @Post("versions/:versionId/preview-generation")
  @RequireGlobalPositions("contract_director", "super_admin")
  preview(@Param("versionId") id: string, @Body() input: TemplateWorkbenchRevisionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.generatePreview(id, user.id, input);
  }

  @Post("versions/:versionId/submission")
  @RequireGlobalPositions("contract_director", "super_admin")
  submit(@Param("versionId") id: string, @Body() input: TemplateWorkbenchRevisionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.submit(id, user.id, input);
  }

  @Post("versions/:versionId/publication")
  @RequireGlobalPositions("contract_director", "super_admin")
  publish(@Param("versionId") id: string, @Body() input: PublishTemplateWorkbenchDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.publish(id, user.id, input.changeSummary, input);
  }

  @Post("versions/:versionId/clone")
  @RequireGlobalPositions("contract_director", "super_admin")
  clone(@Param("versionId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.clone(id, user.id);
  }

  @Post("versions/:versionId/discard")
  @RequireGlobalPositions("contract_director")
  discard(@Param("versionId") id: string, @Body() input: DiscardSettlementTemplateVersionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.discard(id, user.id, input.reason, input.expectedRevision);
  }

  @Post("versions/:versionId/stop")
  @RequireGlobalPositions("contract_director", "super_admin")
  stop(@Param("versionId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.stop(id, user.id);
  }

  @Post("versions/:versionId/preview-xlsx/download-ticket")
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  xlsx(@Param("versionId") id: string, @Body() input: SettlementTemplatePreviewDownloadDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.createPreviewDownloadTicket(id, "xlsx", user.id, input.downloadReason);
  }

  @Post("versions/:versionId/preview-pdf/download-ticket")
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  pdf(@Param("versionId") id: string, @Body() input: SettlementTemplatePreviewDownloadDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.createPreviewDownloadTicket(id, "pdf", user.id, input.downloadReason);
  }
}
