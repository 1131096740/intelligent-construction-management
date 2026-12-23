import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";

import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
import {
  DeleteProjectFundDisputeDraftDto,
  ProjectFundDisputeAbandonDto,
  ProjectFundDisputeDraftDto,
  ProjectFundDisputeTransitionDto,
  ProjectFundDisputeWithdrawDto
} from "./dto/project-fund-dispute.dto";
import { ProjectFundDisputeService } from "./project-fund-dispute.service";

@Controller("project-fund-disputes")
@ServiceScopedAuth("服务层按项目级岗位校验项目争议资金读写与流转权限")
export class ProjectFundDisputeController {
  constructor(private readonly disputes: ProjectFundDisputeService) {}

  @Get("workbench")
  getWorkbench(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string,
    @Query("disputeId") disputeId?: string
  ) {
    return this.disputes.getWorkbench(
      { projectId, ...(disputeId ? { disputeId } : {}) },
      { userId: user.id }
    );
  }

  @Post("drafts")
  saveDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Body() command: ProjectFundDisputeDraftDto
  ) {
    return this.disputes.saveDraft(stripUndefinedDtoFields(command), { userId: user.id });
  }

  @Post("entries/:entryId/transition")
  transition(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() command: ProjectFundDisputeTransitionDto
  ) {
    return this.disputes.transition(
      { ...stripUndefinedDtoFields(command), entryId },
      { userId: user.id }
    );
  }

  @Post("entries/:entryId/withdraw")
  withdrawEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() body: ProjectFundDisputeWithdrawDto
  ) {
    return this.disputes.withdrawEntry(
      { ...stripUndefinedDtoFields(body), entryId },
      { userId: user.id }
    );
  }

  @Post("entries/:entryId/abandon")
  abandonEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() body: ProjectFundDisputeAbandonDto
  ) {
    return this.disputes.abandonEntry(
      { ...stripUndefinedDtoFields(body), entryId },
      { userId: user.id }
    );
  }

  @Post("entries/:entryId/draft-deletion")
  deleteDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() body: DeleteProjectFundDisputeDraftDto
  ) {
    return this.disputes.deleteDraft(entryId, body.expectedRevision, { userId: user.id });
  }
}
