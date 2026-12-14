import { Controller, Get, Query, Res, StreamableFile } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import { ExportFundAccountLedgerQueryDto } from "./fund-account-ledger.dto";
import { FundAccountService } from "./fund-account.service";

@Controller("fund-account-ledger")
export class FundAccountLedgerController {
  constructor(private readonly accounts: FundAccountService) {}

  /**
   * 资金账户业务明细账标准 Excel（`.xlsx`）导出。
   *
   * 挂载于独立顶层路径 `/fund-account-ledger/export.xlsx`，避开
   * `GET /fund-accounts/:scopeKey` 与前端 `read-cache.ts` 对 `/fund-accounts/<单段>` 的 1.5s 缓存。
   */
  @Get("export.xlsx")
  @RequireGlobalPositions(
    "finance_staff",
    "finance_director",
    "finance_accountant",
    "comprehensive_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  async exportExcel(
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: ExportFundAccountLedgerQueryDto = new ExportFundAccountLedgerQueryDto()
  ) {
    const result = await this.accounts.exportLedger(actor.id, query);
    response.set({
      ...ledgerExportHeaders(result),
      "Cache-Control": "no-store"
    });
    return new StreamableFile(result.buffer);
  }
}
