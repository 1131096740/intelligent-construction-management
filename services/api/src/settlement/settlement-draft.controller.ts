import { Controller, Get, Param } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { SettlementDraftService } from "./settlement-draft.service";
import { SettlementLineAttachmentService } from "./settlement-line-attachment.service";

@Controller("projects/:projectId/settlement-drafts")
export class SettlementDraftController {
  constructor(
    private readonly drafts: SettlementDraftService,
    private readonly lineAttachments: SettlementLineAttachmentService
  ) {}

  @Get("capability")
  @RequireProjectRole("settlement.create")
  capability(@Param("projectId") projectId: string) {
    return {
      projectId,
      availableActions: []
    };
  }

  @Get()
  @RequireProjectRole("settlement.create")
  list(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.drafts.list(projectId, user.id);
  }

  @Get(":draftId")
  @RequireProjectRole("settlement.create")
  async detail(
    @Param("projectId") projectId: string,
    @Param("draftId") draftId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    const draft = await this.drafts.get(projectId, draftId, user.id);
    return { ...draft, availableActions: [] };
  }

  @Get(":draftId/final-preparation")
  @RequireProjectRole("settlement.create")
  finalPreparation(
    @Param("projectId") projectId: string,
    @Param("draftId") draftId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.drafts.finalPreparation(projectId, draftId, user.id);
  }

  @Get(":draftId/line-attachments")
  @RequireProjectRole("settlement.create")
  listLineAttachments(
    @Param("projectId") projectId: string,
    @Param("draftId") draftId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.lineAttachments.listDraftAttachments(projectId, draftId, user.id);
  }
}
