import { Body, Controller, Headers, Param, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { ContractBillService } from "./contract-bill.service";
import { CancelBillRowRemainderDto } from "./dto/contract-bill.dto";

@ContractCutoverSurface()
@Controller("contract-bills")
export class ContractBillController {
  constructor(private readonly bills: ContractBillService) {}

  @Post(":billId/rows/:rowKey/remainder-cancellation")
  @RequireProjectRole("contract.create")
  cancelRemainder(
    @Param("billId") billId: string,
    @Param("rowKey") rowKey: string,
    @CurrentUser() user: AuthenticatedUser,
    @Headers("x-contract-draft-lease") leaseToken: string,
    @Body() body: CancelBillRowRemainderDto
  ) {
    return this.bills.cancelRemainder(billId, rowKey, user.id, leaseToken, body);
  }
}
