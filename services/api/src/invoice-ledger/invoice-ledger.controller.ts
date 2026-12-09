import { Controller, Get } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePositions } from "../auth/decorators/require-positions.decorator";
import { InvoiceLedgerService } from "./invoice-ledger.service";

@Controller()
export class InvoiceLedgerController {
  constructor(private readonly invoices: InvoiceLedgerService) {}

  @Get("global-invoices/capabilities")
  globalInvoiceCapabilities(@CurrentUser() user: AuthenticatedUser) {
    return this.invoices.globalInvoiceCapabilities(user.id);
  }

  @Get("global-invoices")
  @RequirePositions("finance_accountant", "finance_director")
  listGlobalInvoices(@CurrentUser() user: AuthenticatedUser) {
    return this.invoices.listGlobalInvoices(user.id);
  }

  @Get("invoice-evidence-repair-impacts")
  @RequirePositions("finance_accountant", "finance_director")
  listGlobalInvoiceEvidenceRepairImpacts(@CurrentUser() user: AuthenticatedUser) {
    return this.invoices.listGlobalInvoiceEvidenceRepairImpacts(user.id);
  }
}
