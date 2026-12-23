import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";

import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
import {
  DeleteNecessaryExpenseReserveDraftDto,
  NecessaryExpenseReserveAbandonDto,
  NecessaryExpenseReserveDraftDto,
  NecessaryExpenseReserveTransitionDto,
  NecessaryExpenseReserveWithdrawDto
} from "./dto/necessary-expense-reserve.dto";
import { NecessaryExpenseReserveService } from "./necessary-expense-reserve.service";

@Controller("necessary-expense-reserves")
@ServiceScopedAuth("服务层按项目级岗位校验必要准备金读写与流转权限")
export class NecessaryExpenseReserveController {
  constructor(private readonly reserves: NecessaryExpenseReserveService) {}

  @Get("capabilities")
  getCapabilities(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string
  ) {
    return this.reserves.getCapabilities(projectId, { userId: user.id });
  }

  @Get("workbench")
  getWorkbench(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string,
    @Query("reserveId") reserveId?: string,
    @Query("sort") sort?: string
  ) {
    return this.reserves.getWorkbench(
      {
        projectId,
        ...(reserveId ? { reserveId } : {}),
        ...(sort ? { sort } : {})
      },
      { userId: user.id }
    );
  }

  @Post("drafts")
  saveDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Body() command: NecessaryExpenseReserveDraftDto
  ) {
    return this.reserves.saveDraft(stripUndefinedDtoFields(command), { userId: user.id });
  }

  @Post("entries/:entryId/transition")
  transition(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() command: NecessaryExpenseReserveTransitionDto
  ) {
    return this.reserves.transition(
      { ...stripUndefinedDtoFields(command), entryId },
      { userId: user.id }
    );
  }

  @Post("entries/:entryId/withdraw")
  withdrawEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() body: NecessaryExpenseReserveWithdrawDto
  ) {
    return this.reserves.withdrawEntry(
      { ...stripUndefinedDtoFields(body), entryId },
      { userId: user.id }
    );
  }

  @Post("entries/:entryId/abandon")
  abandonEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() body: NecessaryExpenseReserveAbandonDto
  ) {
    return this.reserves.abandonEntry(
      { ...stripUndefinedDtoFields(body), entryId },
      { userId: user.id }
    );
  }

  @Post("entries/:entryId/draft-deletion")
  deleteDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId") entryId: string,
    @Body() body: DeleteNecessaryExpenseReserveDraftDto
  ) {
    return this.reserves.deleteDraft(entryId, body.expectedRevision, { userId: user.id });
  }
}
