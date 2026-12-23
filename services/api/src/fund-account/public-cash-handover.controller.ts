import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ClaimInitialPublicCashCustodyDto, ConfirmPublicCashHandoverDto, StartPublicCashHandoverDto, WithdrawPublicCashHandoverDto } from "./public-cash-handover.dto";
import { PublicCashHandoverService } from "./public-cash-handover.service";

@Controller("public-cash-handovers")
export class PublicCashHandoverController {
  constructor(private readonly handovers: PublicCashHandoverService) {}

  @Get()
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager")
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.handovers.list(user.id);
  }

  @Post("initial-custodian")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  claimInitial(@CurrentUser() user: AuthenticatedUser, @Body() input: ClaimInitialPublicCashCustodyDto) {
    return this.handovers.claimInitial(user.id, input);
  }

  @Post()
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  start(@CurrentUser() user: AuthenticatedUser, @Body() input: StartPublicCashHandoverDto) {
    return this.handovers.start(user.id, input);
  }

  @Post(":id/confirmation")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  confirm(@CurrentUser() user: AuthenticatedUser, @Param("id", new ParseUUIDPipe({ version: "4" })) id: string, @Body() input: ConfirmPublicCashHandoverDto) {
    return this.handovers.confirm(user.id, id, input);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", new ParseUUIDPipe({ version: "4" })) id: string,
    @Body() input?: WithdrawPublicCashHandoverDto
  ) {
    return this.handovers.withdraw(user.id, id, input);
  }
}
