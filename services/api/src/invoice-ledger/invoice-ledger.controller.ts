import { Controller, Get } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { InvoiceLedgerService } from "./invoice-ledger.service";

@Controller()
export class InvoiceLedgerController {
  constructor(private readonly invoices: InvoiceLedgerService) {}

  @ServiceScopedAuth("服务层按登录人全局财务岗位计算全局发票能力（不返回业务单据数据）")
  @Get("global-invoices/capabilities")
  globalInvoiceCapabilities(@CurrentUser() user: AuthenticatedUser) {
    return this.invoices.globalInvoiceCapabilities(user.id);
  }

  @Get("global-invoices")
  @RequireGlobalPositions("finance_accountant", "finance_director", "chairman")
  listGlobalInvoices(@CurrentUser() user: AuthenticatedUser) {
    return this.invoices.listGlobalInvoices(user.id);
  }

  @Get("invoice-evidence-repair-impacts")
  @RequireGlobalPositions("finance_accountant", "finance_director", "chairman")
  listGlobalInvoiceEvidenceRepairImpacts(@CurrentUser() user: AuthenticatedUser) {
    return this.invoices.listGlobalInvoiceEvidenceRepairImpacts(user.id);
  }
}
