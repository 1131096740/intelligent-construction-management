import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const prismaDir = resolve(__dirname, "../../prisma");
const migrationPath = resolve(
  prismaDir,
  "migrations/20261209150000_finance_accountant_role_and_cashier_label/migration.sql"
);

describe("Migration #373: finance_accountant role and cashier label", () => {
  const migrationSql = readFileSync(migrationPath, "utf8");

  it("idempotently inserts finance_accountant ('会计') and updates finance_staff display name to '出纳'", () => {
    expect(migrationSql).toContain(
      `INSERT INTO "Position" ("id", "key", "name", "createdAt", "updatedAt")`
    );
    expect(migrationSql).toContain(`'finance_accountant', '会计'`);
    expect(migrationSql).toContain(`ON CONFLICT ("key") DO UPDATE`);
    expect(migrationSql).toContain(
      `UPDATE "Position"\nSET "name" = '出纳', "updatedAt" = CURRENT_TIMESTAMP\nWHERE "key" = 'finance_staff' AND "name" IS DISTINCT FROM '出纳';`
    );
  });

  it("widens ProjectFinancingQuota_request_snapshot_check to allow finance_accountant while preserving existing rows", () => {
    expect(migrationSql).toContain(
      `DROP CONSTRAINT IF EXISTS "ProjectFinancingQuota_request_snapshot_check"`
    );
    expect(migrationSql).toContain(
      `AND "requestedByRoleKey" IN ('finance_staff', 'finance_accountant', 'finance_director')`
    );
  });

  it("does not silently mutate UserPosition assignments during schema migration", () => {
    expect(migrationSql).not.toMatch(/UPDATE\s+"?UserPosition"?/iu);
    expect(migrationSql).not.toMatch(/DELETE\s+FROM\s+"?UserPosition"?/iu);
  });
});
