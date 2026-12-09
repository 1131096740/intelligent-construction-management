import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const prismaDir = resolve(__dirname, "../../prisma");
const migrationPath = resolve(
  prismaDir,
  "migrations/20261209100000_batch10_economic_review_acl_and_drop_wx_openid/migration.sql"
);

describe("Batch 10 migration (#610 / #523 Stage 2)", () => {
  const migrationSql = readFileSync(migrationPath, "utf8");
  const schemaPrisma = readFileSync(resolve(prismaDir, "schema.prisma"), "utf8");

  it("removes wxOpenid from Prisma model User", () => {
    const userBlockMatch = schemaPrisma.match(/model User \{[\s\S]*?\n\}/u);
    expect(userBlockMatch).not.toBeNull();
    expect(userBlockMatch![0]).not.toMatch(/\bwxOpenid\b/u);
  });

  it("grants only least-privilege SELECT and INSERT on ContractEconomicReviewFileReference to jiangkong_runtime", () => {
    expect(migrationSql).toContain(
      'GRANT SELECT, INSERT ON TABLE public."ContractEconomicReviewFileReference" TO jiangkong_runtime;'
    );
    expect(migrationSql).toContain(
      'GRANT SELECT ON TABLE public."ContractEconomicReviewFileReference" TO jiangkong_backup_reader;'
    );
    expect(migrationSql).not.toMatch(
      /GRANT[^\n;]*(UPDATE|DELETE|TRUNCATE|ALL)[^\n;]*ContractEconomicReviewFileReference/iu
    );
  });

  it("fails closed if non-null User.wxOpenid rows exist before dropping index and column", () => {
    const guardIndex = migrationSql.indexOf('WHERE "wxOpenid" IS NOT NULL');
    const dropIndexPos = migrationSql.indexOf('DROP INDEX IF EXISTS public."User_wxOpenid_key";');
    const dropColumnPos = migrationSql.indexOf('ALTER TABLE public."User" DROP COLUMN IF EXISTS "wxOpenid";');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(dropIndexPos).toBeGreaterThan(guardIndex);
    expect(dropColumnPos).toBeGreaterThan(dropIndexPos);
    expect(migrationSql).toContain("RAISE EXCEPTION");
  });
});
