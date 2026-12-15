import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export const LOAN_LEDGER_OUTBOUND_VIEWS = ["by_borrower", "by_loan"] as const;
export type LoanLedgerOutboundView = (typeof LOAN_LEDGER_OUTBOUND_VIEWS)[number];

export const LOAN_LEDGER_COMPANY_TRANSFER_KINDS = ["loan", "repayment"] as const;
export type LoanLedgerCompanyTransferKind =
  (typeof LOAN_LEDGER_COMPANY_TRANSFER_KINDS)[number];

export class LoanLedgerOutboundQueryDto {
  @IsOptional()
  @IsIn(LOAN_LEDGER_OUTBOUND_VIEWS)
  view?: LoanLedgerOutboundView;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  overdueOnly?: "true" | "false";

  @IsOptional()
  @IsIn(["true", "false"])
  onlyOutstanding?: "true" | "false";

  @IsOptional()
  @IsIn(["approval", "backfill"])
  entryMode?: "approval" | "backfill";

  @IsOptional()
  @IsString()
  @MaxLength(64)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  counterpartyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  projectId?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  includeReversed?: "true" | "false";
}

export class LoanLedgerEmployeeLoansQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  onlyOutstanding?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(128)
  projectId?: string;
}

export class LoanLedgerInboundQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  onlyOutstanding?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(256)
  contributorKey?: string;
}

export class LoanLedgerCompanyTransfersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @IsOptional()
  @IsIn(LOAN_LEDGER_COMPANY_TRANSFER_KINDS)
  kind?: LoanLedgerCompanyTransferKind;

  @IsOptional()
  @IsIn(["true", "false"])
  onlyOutstanding?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(128)
  companyId?: string;
}
