import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_397 = "20261214170000_company_transfer_v2_fund_linkage";
const MIGRATION_398 = "20261214180000_company_bank_fee_accounting";
const MIGRATION_398_PATH = join(MIGRATION_DIR, MIGRATION_398, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");

describe("Migration #398 (company_bank_fee_accounting) schema, triggers & baseline", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const sql = readFileSync(MIGRATION_398_PATH, "utf8");

  it("places migration #398 strictly after #397 at index 397", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_397)).toBe(396);
    expect(dirs.indexOf(MIGRATION_398)).toBe(397);
    expect(dirs.length).toBeGreaterThanOrEqual(398);
  });

  it("declares BankFeeRegistration and BankFeeSourceAllocation models in schema.prisma", () => {
    expect(schema).toContain("model BankFeeRegistration {");
    expect(schema).toContain("model BankFeeSourceAllocation {");
    expect(schema).toContain("bankFeeDeduct");
    expect(schema).toContain("bankFeeReversal");
    expect(schema).toContain("bankFeeAllocations");
  });

  it("keeps all created PostgreSQL identifiers within the 63-byte NAMEDATALEN limit", () => {
    const identifierPattern =
      /(?:CONSTRAINT|INDEX|TRIGGER|FUNCTION|TABLE)\s+(?:IF EXISTS\s+|IF NOT EXISTS\s+)?(?:public\.)?"([^"]+)"/gu;
    const unquotedPattern =
      /(?:CONSTRAINT|INDEX|TRIGGER|FUNCTION|TABLE)\s+(?:IF EXISTS\s+|IF NOT EXISTS\s+)?(?:public\.)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gu;

    const names = new Set<string>();
    for (const match of sql.matchAll(identifierPattern)) {
      if (match[1]) names.add(match[1]);
    }
    for (const match of sql.matchAll(unquotedPattern)) {
      if (match[1]) names.add(match[1]);
    }
    expect(names.size).toBeGreaterThan(10);
    for (const name of names) {
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(63);
    }
  });

  it("strictly bans public_cash, preserves #397 kinds, extends FundAccountBalanceRegistration_transfer_kind_check, and never modifies sealed FileObject triggers", () => {
    expect(sql).toContain("BankFeeRegistration_company_scope_chk");
    expect(sql).toContain("\"scopeKey\" <> 'public_cash'");
    expect(sql).toContain("'company_transfer_out'");
    expect(sql).toContain("'company_transfer_in'");
    expect(sql).toContain("'company_transfer_out_reversal'");
    expect(sql).toContain("'company_transfer_in_reversal'");
    expect(sql).toContain("'bank_fee'");
    expect(sql).toContain("'bank_fee_reversal'");
    expect(sql).toContain("FundAccountBalanceRegistration_transfer_kind_check");
    expect(sql).toContain("RegisteredCompanyTransferExecution");
    expect(sql).toContain("jg_guard_company_transfer_execution_voucher");

    // Sealed routine and FileObject triggers redline
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+.*jg_file_business_binding_columns/iu);
    expect(sql).not.toMatch(/CREATE\s+(CONSTRAINT\s+)?TRIGGER\s+.*\s+ON\s+(?:public\.)?"?FileObject"?\b/iu);

    // Core bank fee immutability & conservation triggers
    expect(sql).toContain("jg_bank_fee_predecessor");
    expect(sql).toContain("jg_bank_fee_deduct_check");
    expect(sql).toContain("jg_bank_fee_reversal_check");
    expect(sql).toContain("jg_bank_fee_immutable");
    expect(sql).toContain("jg_bank_fee_alloc_immutable");
    expect(sql).toContain("jg_guard_bank_fee_evidence");
  });

  it("grants least-privilege DML only (no DELETE) to jiangkong_runtime and SELECT-only to jiangkong_backup_reader", () => {
    for (const table of ["BankFeeRegistration", "BankFeeSourceAllocation"]) {
      expect(sql).toContain(
        `GRANT SELECT, INSERT, UPDATE ON TABLE public."${table}" TO jiangkong_runtime;`
      );
      expect(sql).toContain(
        `GRANT SELECT ON TABLE public."${table}" TO jiangkong_backup_reader;`
      );
      expect(sql).not.toMatch(new RegExp(`GRANT[^;]*DELETE[^;]*${table}`, "u"));
      expect(sql).toContain(
        `has_table_privilege(runtime_oid, 'public."${table}"', 'DELETE')`
      );
    }
  });

  it("syncs database-dynamic-gate-manifest.json and dynamic-gate-353.cjs to migration #398", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(398);

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere("../../prisma/dynamic-gate-353.cjs") as {
      matchesBaseline398?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.matchesBaseline398).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 398) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_398);
      expect(gate353.matchesBaseline398?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
