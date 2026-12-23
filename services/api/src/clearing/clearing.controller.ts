import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";

import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  AttestClearingEventDto,
  ConfirmClearingEventDto,
  CreateClearingCaseDto,
  CreateClearingEventDto,
  DeleteClearingEventDraftDto,
  ReopenClearingEventDto,
  ReturnClearingEventDto,
  SubmitClearingEventDto,
  WithdrawClearingEventDto
} from "./clearing.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
import { ClearingService } from "./clearing.service";
import { ClearingReconciliationReaderService } from "./clearing-reconciliation-reader.service";

@Controller("clearing-cases")
export class ClearingController {
  constructor(
    private readonly clearing: ClearingService,
    private readonly reconciliationReader: ClearingReconciliationReaderService
  ) {}

  @Get("capabilities")
  @ServiceScopedAuth("服务层按登录人公司与项目清分岗位计算清分能力")
  capabilities(@CurrentUser() user: AuthenticatedUser) {
    return this.clearing.capabilities(user.id);
  }

  @Get()
  @ServiceScopedAuth("服务层按登录人清分读取岗位与项目可见范围过滤清分案件")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId?: string
  ) {
    return this.clearing.list(user.id, projectId);
  }

  @Get("reconciliation-risk")
  @RequireProjectRole("clearing.read")
  reconciliationRisk(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string,
    @Query("asOf") asOf?: string
  ) {
    const instant = asOf ? new Date(asOf) : undefined;
    return this.reconciliationReader.readClearingReconciliationRiskForActor(
      user.id,
      { projectId, asOf: instant }
    );
  }

  @Get(":caseId")
  @ServiceScopedAuth("服务层按登录人清分读取岗位与项目可见范围校验清分案件详情")
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string
  ) {
    return this.clearing.detail(user.id, caseId);
  }

  @Post()
  @RequireProjectRole("clearing.prepare")
  createCase(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateClearingCaseDto
  ) {
    return this.clearing.createCase(user.id, stripUndefinedDtoFields(input));
  }

  @Post(":caseId/events")
  @RequireProjectRole("clearing.prepare")
  createEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: CreateClearingEventDto
  ) {
    return this.clearing.createEvent(user.id, caseId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/submit")
  @RequireProjectRole("clearing.submit")
  submitEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: SubmitClearingEventDto
  ) {
    return this.clearing.submitEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/attest")
  @RequireProjectRole("clearing.attest")
  attestEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: AttestClearingEventDto
  ) {
    return this.clearing.attestEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Patch("events/:eventId/draft")
  @RequireProjectRole("clearing.prepare")
  reviseEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: CreateClearingEventDto
  ) {
    return this.clearing.reviseEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/confirm")
  @RequireProjectRole("clearing.confirm")
  confirmEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: ConfirmClearingEventDto
  ) {
    return this.clearing.confirmEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/return")
  @RequireProjectRole("clearing.return")
  returnEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: ReturnClearingEventDto
  ) {
    return this.clearing.returnEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/reopen")
  @RequireProjectRole("clearing.reopen")
  reopenEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: ReopenClearingEventDto
  ) {
    return this.clearing.reopenEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/withdraw")
  @RequireProjectRole("clearing.submit")
  withdrawEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input?: WithdrawClearingEventDto
  ) {
    return this.clearing.withdrawEvent(user.id, eventId, stripUndefinedDtoFields(input));
  }

  @Post("events/:eventId/draft-deletion")
  @RequireProjectRole("clearing.prepare")
  deleteEventDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param("eventId") eventId: string,
    @Body() input: DeleteClearingEventDraftDto
  ) {
    return this.clearing.deleteEventDraft(user.id, eventId, input.expectedRevision);
  }
}
