import { Controller, Get, Param, Query, Res, StreamableFile } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  CounterpartyStatementService,
  resolveIncludeInvoicesFlag
} from "./counterparty-statement.service";

interface PdfResponseLike {
  setHeader(name: string, value: string): unknown;
}

@Controller("contracts")
@ServiceScopedAuth("服务层按登录人可见项目与对应合同阅读岗位校验往来对账单读取与导出")
export class CounterpartyStatementController {
  constructor(private readonly statements: CounterpartyStatementService) {}

  @Get(":contractKey/counterparty-statement")
  getCounterpartyStatement(
    @Param("contractKey") contractKey: string,
    @Query("asOfDate") asOfDate: string | undefined,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.statements.getStatement(contractKey, user, { asOfDate });
  }

  @Get(":contractKey/counterparty-statement/pdf")
  async downloadCounterpartyStatementPdf(
    @Param("contractKey") contractKey: string,
    @Query("asOfDate") asOfDate: string | undefined,
    @Query("includeInvoices") includeInvoicesRaw: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response?: PdfResponseLike
  ) {
    const includeInvoices = resolveIncludeInvoicesFlag(includeInvoicesRaw);
    const { buffer, filename } = await this.statements.generateStatementPdf(contractKey, user, {
      asOfDate,
      includeInvoices
    });
    if (response && typeof response.setHeader === "function") {
      response.setHeader("Content-Type", "application/pdf");
      response.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      response.setHeader("Cache-Control", "private, no-store");
    }
    return new StreamableFile(buffer);
  }
}
