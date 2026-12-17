import { Controller, Get, Query, Res, StreamableFile } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import {
  QueryCompanyOverheadReportDto,
  QueryCounterpartiesReportDto,
  QueryCounterpartyDetailDto,
  QueryProjectsOverviewReportDto
} from "./finance-reports.dto";
import {
  FINANCE_REPORTS_READ_ROLE_KEYS,
  FinanceReportsService
} from "./finance-reports.service";

interface ResponseHeaderSetter {
  set: (headers: Record<string, string>) => void;
}

@Controller("finance-reports")
export class FinanceReportsController {
  constructor(private readonly financeReports: FinanceReportsService) {}

  // --------------------------------------------------------------------------
  // 1. 《供应商 / 往来单位全局对账总账》
  // --------------------------------------------------------------------------

  @Get("counterparties")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  getCounterparties(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: QueryCounterpartiesReportDto = new QueryCounterpartiesReportDto()
  ) {
    return this.financeReports.getCounterpartiesReport(actor.id, query);
  }

  @Get("counterparties/detail")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  getCounterpartyDetail(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: QueryCounterpartyDetailDto = new QueryCounterpartyDetailDto()
  ) {
    return this.financeReports.getCounterpartyDetail(actor.id, query);
  }

  @Get("counterparties/export.xlsx")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  async exportCounterpartiesExcel(
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: ResponseHeaderSetter,
    @Query() query: QueryCounterpartiesReportDto = new QueryCounterpartiesReportDto()
  ) {
    const result = await this.financeReports.exportCounterpartiesExcel(actor.id, query);
    response.set({
      ...ledgerExportHeaders(result),
      "Cache-Control": "no-store"
    });
    return new StreamableFile(result.buffer);
  }

  // --------------------------------------------------------------------------
  // 2. 《多项目一屏经营盈亏与现金流对比总表》
  // --------------------------------------------------------------------------

  @Get("projects-overview")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  getProjectsOverview(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: QueryProjectsOverviewReportDto = new QueryProjectsOverviewReportDto()
  ) {
    return this.financeReports.getProjectsOverviewReport(actor.id, query);
  }

  @Get("projects-overview/export.xlsx")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  async exportProjectsOverviewExcel(
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: ResponseHeaderSetter,
    @Query() query: QueryProjectsOverviewReportDto = new QueryProjectsOverviewReportDto()
  ) {
    const result = await this.financeReports.exportProjectsOverviewExcel(actor.id, query);
    response.set({
      ...ledgerExportHeaders(result),
      "Cache-Control": "no-store"
    });
    return new StreamableFile(result.buffer);
  }

  // --------------------------------------------------------------------------
  // 3. 《三家公司主体分账与法人间 N×N 往来矩阵表》
  // --------------------------------------------------------------------------

  @Get("companies-matrix")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  getCompaniesMatrix(@CurrentUser() actor: AuthenticatedUser) {
    return this.financeReports.getCompaniesMatrixReport(actor.id);
  }

  @Get("companies-matrix/export.xlsx")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  async exportCompaniesMatrixExcel(
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: ResponseHeaderSetter
  ) {
    const result = await this.financeReports.exportCompaniesMatrixExcel(actor.id);
    response.set({
      ...ledgerExportHeaders(result),
      "Cache-Control": "no-store"
    });
    return new StreamableFile(result.buffer);
  }

  // --------------------------------------------------------------------------
  // 4. 《公司日常管理费用与财务费用损益总表》
  // --------------------------------------------------------------------------

  @Get("company-overhead")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  getCompanyOverhead(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: QueryCompanyOverheadReportDto = new QueryCompanyOverheadReportDto()
  ) {
    return this.financeReports.getCompanyOverheadReport(actor.id, query);
  }

  @Get("company-overhead/export.xlsx")
  @RequireGlobalPositions(...FINANCE_REPORTS_READ_ROLE_KEYS)
  async exportCompanyOverheadExcel(
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: ResponseHeaderSetter,
    @Query() query: QueryCompanyOverheadReportDto = new QueryCompanyOverheadReportDto()
  ) {
    const result = await this.financeReports.exportCompanyOverheadExcel(actor.id, query);
    response.set({
      ...ledgerExportHeaders(result),
      "Cache-Control": "no-store"
    });
    return new StreamableFile(result.buffer);
  }
}
