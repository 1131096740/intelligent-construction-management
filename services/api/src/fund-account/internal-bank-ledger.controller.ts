import { Controller, Get, Param, Query, Res, StreamableFile } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import {
  QueryInternalBankLedgerDto,
  QueryInternalBankProjectFlowsDto
} from "./internal-bank-ledger.dto";
import {
  INTERNAL_BANK_LEDGER_READ_ROLE_KEYS,
  InternalBankLedgerService
} from "./internal-bank-ledger.service";

@Controller("fund-account-internal-bank")
export class InternalBankLedgerController {
  constructor(private readonly internalBankLedger: InternalBankLedgerService) {}

  /**
   * 集团资金池与项目内部银行总表（纯读侧实时确定性聚合投影）。
   */
  @Get()
  @RequireGlobalPositions(...INTERNAL_BANK_LEDGER_READ_ROLE_KEYS)
  getSummary(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: QueryInternalBankLedgerDto = new QueryInternalBankLedgerDto()
  ) {
    return this.internalBankLedger.getSummary(actor.id, query);
  }

  /**
   * 下钻单个项目的内部银行全部动余额资金流入/流出逐笔明细（按业务日期倒序）。
   */
  @Get("projects/:projectId/flows")
  @RequireGlobalPositions(...INTERNAL_BANK_LEDGER_READ_ROLE_KEYS)
  getProjectFlows(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("projectId") projectId: string,
    @Query() query: QueryInternalBankProjectFlowsDto = new QueryInternalBankProjectFlowsDto()
  ) {
    return this.internalBankLedger.getProjectFlows(actor.id, projectId, query);
  }

  /**
   * 导出《集团资金池与项目内部银行总表》标准 Excel（`.xlsx`），含账实勾稽总表与项目净头寸明细。
   */
  @Get("export.xlsx")
  @RequireGlobalPositions(...INTERNAL_BANK_LEDGER_READ_ROLE_KEYS)
  async exportExcel(
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: QueryInternalBankLedgerDto = new QueryInternalBankLedgerDto()
  ) {
    const result = await this.internalBankLedger.exportExcel(actor.id, query);
    response.set({
      ...ledgerExportHeaders(result),
      "Cache-Control": "no-store"
    });
    return new StreamableFile(result.buffer);
  }
}
