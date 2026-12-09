import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const loadCommonJs = createRequire(__filename);
const contract = loadCommonJs("../../prisma/runtime-role-function-contract.cjs") as {
  MIGRATION_380_NAME: string;
  MIGRATION_380_RUNTIME_FUNCTIONS: ReadonlyArray<{
    name: string;
    signature: string;
    definingMigration: string;
  }>;
  REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS: Readonly<Record<string, string>>;
  REDLINE_FORBIDDEN_RUNTIME_TABLES: readonly string[];
  auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
    invokedCount: number;
    coveredByMigrations: Array<{ name: string; callers: string[]; migrations: string[] }>;
    coveredByLegacyScripts: Array<{ name: string; callers: string[] }>;
    publicDefault: Array<{ name: string; callers: string[] }>;
    excludedIsolated: Array<{ name: string; callers: string[]; reason: string }>;
    excludedCapability: Array<{ name: string; callers: string[]; reason: string }>;
    ungranted: Array<{ name: string; callers: string[]; definingMigration?: string; reason: string }>;
  };
};

const repoRoot = resolve(__dirname, "../../../..");
const prismaDir = resolve(__dirname, "../../prisma");
const migration380Path = resolve(prismaDir, "migrations", contract.MIGRATION_380_NAME, "migration.sql");

describe("Issue #621: jiangkong_runtime least-privilege SQL function & archive table contract", () => {
  const migrationSql = readFileSync(migration380Path, "utf8");

  it("ensures every custom SQL function invoked via PrismaService has a verified runtime grant or explicit isolation classification", () => {
    const audit = contract.auditRuntimeRoleFunctionCoverage(repoRoot);

    expect(audit.invokedCount).toBeGreaterThan(50);
    expect(audit.coveredByMigrations.length).toBeGreaterThanOrEqual(30);
    expect(audit.ungranted).toEqual([]);
  });

  it("guards Migration #380 with role existence, restricted-role check, and fails closed if an applied migration's function is missing", () => {
    expect(migrationSql).toContain("WHERE rolname = 'jiangkong_runtime'");
    expect(migrationSql).toContain("RUNTIME_ROLE_NOT_RESTRICTED");
    expect(migrationSql).toContain("RUNTIME_ROLE_GRANT_MISSING_FUNCTION");
    expect(migrationSql).toContain("RUNTIME_ROLE_GRANT_PUBLIC_LEAK");
    expect(migrationSql).toContain("RUNTIME_ROLE_GRANT_VERIFY_FAILED");
  });

  it("grants only least-privilege SELECT and INSERT on ContractArchiveEvidenceFile without UPDATE/DELETE/TRUNCATE", () => {
    expect(migrationSql).toContain(
      'GRANT SELECT, INSERT ON TABLE public."ContractArchiveEvidenceFile" TO jiangkong_runtime;'
    );
    expect(migrationSql).toContain(
      'GRANT SELECT ON TABLE public."ContractArchiveEvidenceFile" TO jiangkong_backup_reader;'
    );
    expect(migrationSql).not.toMatch(
      /GRANT[^\n;]*(?:UPDATE|DELETE|TRUNCATE|ALL)[^\n;]*ContractArchiveEvidenceFile/iu
    );
  });

  it("includes every single expected business SQL function signature in Migration #380 and matches its defining migration", () => {
    for (const target of contract.MIGRATION_380_RUNTIME_FUNCTIONS) {
      expect(migrationSql).toContain(`'${target.definingMigration}'`);
      expect(migrationSql).toContain(`'${target.signature}'`);

      const definingSql = readFileSync(
        resolve(prismaDir, "migrations", target.definingMigration, "migration.sql"),
        "utf8"
      );
      expect(definingSql).toContain(target.name);
      expect(definingSql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION/iu);
    }
  });

  it("strictly preserves security red lines: never grants to PUBLIC, WITH GRANT OPTION, isolated functions, or witness/secret tables", () => {
    const codeLines = migrationSql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    expect(codeLines).not.toMatch(/\bGRANT\b[^\n;]*\bTO\s+PUBLIC\b/iu);
    expect(codeLines).not.toMatch(/\bGRANT\b[^\n;]*\bWITH\s+GRANT\s+OPTION\b/iu);

    for (const forbiddenFn of Object.keys(contract.REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS)) {
      expect(codeLines).not.toContain(forbiddenFn);
    }
    for (const forbiddenTable of contract.REDLINE_FORBIDDEN_RUNTIME_TABLES) {
      const bareName = forbiddenTable.replace(/^public\./u, "").replaceAll('"', "");
      expect(codeLines).not.toContain(bareName);
    }
  });
});
