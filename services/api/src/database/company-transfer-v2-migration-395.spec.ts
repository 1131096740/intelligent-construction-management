import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../..");
const MIGRATION_396_NAME = "20261214170000_company_transfer_v2_fund_linkage";
const MIGRATIONS_DIR = resolve(ROOT, "services/api/prisma/migrations");
const MIGRATION_396_PATH = resolve(MIGRATIONS_DIR, MIGRATION_396_NAME, "migration.sql");
const SCHEMA_PATH = resolve(ROOT, "services/api/prisma/schema.prisma");

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("Migration #396 Company Transfer V2 & Fund Account Linkage", () => {
  const rawSql = readFileSync(MIGRATION_396_PATH, "utf8");
  const executableSql = stripSqlComments(rawSql);
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  it("exists as migration #396 and runs inside a single transaction without CONCURRENTLY", () => {
    const dirs = readdirSync(MIGRATIONS_DIR)
      .filter((entry) => /^\d{14}_[a-z0-9_]+$/u.test(entry))
      .sort();
    expect(dirs).toContain(MIGRATION_396_NAME);
    expect(dirs.indexOf(MIGRATION_396_NAME)).toBe(395);
    expect(dirs.length).toBeGreaterThanOrEqual(396);
    expect(executableSql).toMatch(/^\s*BEGIN;/u);
    expect(executableSql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
  });

  it("declares CompanyTransfer V2 fields and execution/allocation models in Prisma schema", () => {
    const transferModel = schema.match(/model CompanyTransfer \{[\s\S]*?\n\}/u)?.[0] ?? "";
    expect(transferModel).toMatch(/protocolVersion\s+Int\s+@default\(1\)/u);
    expect(transferModel).toMatch(/accountRemark\s+String\?/u);
    expect(transferModel).toMatch(/sourceAccountHash\s+String\?/u);
    expect(transferModel).toMatch(/destinationAccountHash\s+String\?/u);
    expect(transferModel).toMatch(/sourceAccountLast4\s+String\?/u);
    expect(transferModel).toMatch(/destinationAccountLast4\s+String\?/u);
    expect(transferModel).toMatch(/evidenceFileId\s+String\?/u);
    expect(transferModel).toMatch(/evidenceSha256\s+String\?/u);
    expect(transferModel).toMatch(/registeredExecutions\s+RegisteredCompanyTransferExecution\[\]/u);

    expect(schema).toContain("model RegisteredCompanyTransferExecution {");
    expect(schema).toContain("model RegisteredCompanyTransferExecutionAllocation {");
  });

  it("upgrades CompanyTransfer approval guards while preserving V1 backwards compatibility", () => {
    expect(executableSql).toContain('ADD CONSTRAINT "CompanyTransfer_protocolVersion_check" CHECK ("protocolVersion" IN (1, 2))');
    expect(executableSql).toContain('ADD CONSTRAINT "CompanyTransfer_protocol_fields_check"');
    expect(executableSql).toContain("CREATE OR REPLACE FUNCTION public.guard_company_transfer()");
    expect(executableSql).toContain("CREATE OR REPLACE FUNCTION public.guard_company_proxy_repayment_approval()");
    expect(executableSql).toContain("(0, ARRAY['finance_director'], '{\"finance_director\":\"global\"}'::jsonb)");
    expect(executableSql).toContain("(1, ARRAY['chairman','general_manager'], '{\"chairman\":\"global\",\"general_manager\":\"global\"}'::jsonb)");
    expect(executableSql).toContain("company_transfer_v2_two_signed_duties_required");
    expect(executableSql).toContain("company_proxy_repayment_four_signed_duties_required");
    expect(executableSql).toContain("company_transfer_v2_uses_registered_execution");
  });

  it("extends FundAccountBalanceRegistration kinds (preserving #395 upward_remittance kinds) and installs conservation & reversal triggers", () => {
    for (const kind of [
      "'upward_remittance_receipt'",
      "'upward_remittance_correction'",
      "'upward_remittance_reversal'",
      "'company_transfer_out'",
      "'company_transfer_in'",
      "'company_transfer_out_reversal'",
      "'company_transfer_in_reversal'"
    ]) {
      expect(executableSql).toContain(kind);
    }
    expect(executableSql).toContain('CREATE TABLE public."RegisteredCompanyTransferExecution"');
    expect(executableSql).toContain('CREATE TABLE public."RegisteredCompanyTransferExecutionAllocation"');
    expect(executableSql).toContain('CREATE TRIGGER "RegisteredCompanyTransferExecution_immutable"');
    expect(executableSql).toContain('CREATE TRIGGER "FundAccountBalanceRegistration_company_transfer_predecessor"');
    expect(executableSql).toContain('CREATE CONSTRAINT TRIGGER "RegisteredCompanyTransferExecution_conservation"');
    expect(executableSql).toContain('CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_company_transfer_execution"');
    expect(executableSql).toContain('CREATE CONSTRAINT TRIGGER "RegisteredCompanyTransferExecution_reversal_conservation"');
    expect(executableSql).toContain('CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_company_transfer_reversal"');
    expect(executableSql).toContain("company_transfer_reversal_blocked_by_subsequent_correction");
    expect(executableSql).toContain("company_transfer_reversal_destination_batch_consumed");
    expect(executableSql).toContain("company_transfer_reversal_destination_batch_occupied");
  });

  it("enforces 5-table cross-checked dedicated voucher guard without touching sealed FileObject triggers", () => {
    expect(executableSql).toContain("CREATE TRIGGER jg_efb_company_transfer_execution_voucher");
    expect(executableSql).toContain("public.jg_guard_company_transfer_execution_voucher()");
    expect(executableSql).toContain("public.jg_guard_project_cash_return_evidence()");
    expect(executableSql).toContain('public."jg_guard_offline_paid_backfill_files"()');
    expect(executableSql).toContain("public.jg_guard_registered_fund_advance_evidence()");
    expect(executableSql).toContain("public.jg_guard_non_operating_income_evidence()");
    expect(executableSql).not.toContain('ON public."FileObject"');
    expect(executableSql).not.toContain("jg_file_business_binding_columns");

    // Every SECURITY DEFINER routine in #395 must pin search_path = pg_catalog, public, pg_temp
    const secDefBlocks = [...executableSql.matchAll(/SECURITY DEFINER[\s\S]{0,120}?AS \$\$/gu)];
    expect(secDefBlocks.length).toBe(5);
    for (const [block] of secDefBlocks) {
      expect(block).toContain("SET search_path = pg_catalog, public, pg_temp");
    }
  });

  it("grants least-privilege DML to jiangkong_runtime and SELECT-only to jiangkong_backup_reader", () => {
    expect(executableSql).toContain("RUNTIME_ROLE_NOT_RESTRICTED");
    expect(executableSql).toContain(
      'GRANT SELECT, INSERT, UPDATE ON TABLE public."RegisteredCompanyTransferExecution" TO jiangkong_runtime;'
    );
    expect(executableSql).toContain(
      'GRANT SELECT, INSERT ON TABLE public."RegisteredCompanyTransferExecutionAllocation" TO jiangkong_runtime;'
    );
    expect(executableSql).toContain(
      'GRANT SELECT ON TABLE public."RegisteredCompanyTransferExecution" TO jiangkong_backup_reader;'
    );
    expect(executableSql).toContain(
      'GRANT SELECT ON TABLE public."RegisteredCompanyTransferExecutionAllocation" TO jiangkong_backup_reader;'
    );
    expect(executableSql).not.toMatch(/\bWITH GRANT OPTION\b/iu);
    expect(executableSql).not.toMatch(/\bGRANT\b[\s\S]{0,100}\bTO PUBLIC\b/iu);
  });
});
