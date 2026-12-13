import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const MIGRATIONS_DIR = join(ROOT, "prisma/migrations");
const MIGRATION_392_NAME = "20261213130000_sms_challenge_login_2fa_purpose";
const MIGRATION_392_PATH = join(MIGRATIONS_DIR, MIGRATION_392_NAME, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma/database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma/local-staged-tail-qualification.cjs");

describe("Migration #392 SmsChallenge login_2fa purpose check constraint", () => {
  const sql = readFileSync(MIGRATION_392_PATH, "utf8");

  it("uses a single idempotent transaction adding login_2fa while keeping existing purposes", () => {
    const sqlWithoutComments = sql.replace(/^\s*--.*$/gm, "");
    expect(sqlWithoutComments).toMatch(/^\s*BEGIN;/m);
    expect(sqlWithoutComments).toMatch(/^\s*COMMIT;\s*$/m);
    expect(sqlWithoutComments).not.toMatch(/CONCURRENTLY/i);
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "SmsChallenge_purpose_check"');
    expect(sql).toContain('ADD CONSTRAINT "SmsChallenge_purpose_check"');
    expect(sql).toContain("CHECK (\"purpose\" IN ('register', 'reset', 'change_phone', 'login_2fa'))");
  });

  it("syncs database-dynamic-gate-manifest.json and CANDIDATE392 in local-staged-tail-qualification.cjs", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(migrationNames.indexOf(MIGRATION_392_NAME)).toBe(391);

    const ledger392 = migrationNames.slice(0, 392).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate392 = createHash("sha256")
      .update(JSON.stringify(ledger392))
      .digest("hex");
    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE392='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate392);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    const actualChecksum = createHash("sha256").update(sql).digest("hex");
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(392);
    if (manifest.migrationBaseline.expectedDirectoryCount === 392) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_392_NAME);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(actualChecksum);
    }
  });
});
