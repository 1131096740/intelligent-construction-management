import { Controller, Get, Param, Query, Res, StreamableFile } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CounterpartyStatementService } from "./counterparty-statement.service";

interface PdfResponseLike {
  setHeader(name: string, value: string): unknown;
}

@Controller("contracts")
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
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response?: PdfResponseLike
  ) {
    const { buffer, filename } = await this.statements.generateStatementPdf(contractKey, user, {
      asOfDate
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
