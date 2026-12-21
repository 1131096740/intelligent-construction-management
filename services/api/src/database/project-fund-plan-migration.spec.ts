import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const ROOT = join(__dirname, "..", "..");
const REPO_ROOT = resolve(ROOT, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_411 = "20261218050000_allow_direct_and_affiliate_payment_remainder_withdrawal";
const MIGRATION_412 = "20261218060000_project_fund_plan_core";
const MIGRATION_413 = "20261221010000_project_fund_plan_system_affiliate_contracts";
const MIGRATION_412_PATH = join(MIGRATION_DIR, MIGRATION_412, "migration.sql");
const MIGRATION_413_PATH = join(MIGRATION_DIR, MIGRATION_413, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("Migration #412 (project_fund_plan_core) schema, constraints, 3-function fail-closed upgrade & baseline", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const rawSql = readFileSync(MIGRATION_412_PATH, "utf8");
  const sql = stripSqlComments(rawSql);

  it("places migration #412 strictly after #411 at index 411 (412th migration)", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(dirs.indexOf(MIGRATION_411)).toBe(410);
    expect(dirs.indexOf(MIGRATION_412)).toBe(411);
    expect(dirs.length).toBeGreaterThanOrEqual(412);
  });

  it("declares PaymentPlan, PaymentPlanItem, and PaymentRequest.paymentPlanId in schema.prisma", () => {
    expect(schema).toContain("model PaymentPlan {");
    expect(schema).toContain("model PaymentPlanItem {");
    expect(schema).toContain("paymentPlans                               PaymentPlan[]");
    expect(schema).toContain("paymentPlanId                         String?");
    expect(schema).toContain(
      "paymentPlan       PaymentPlan?     @relation(fields: [paymentPlanId], references: [id], onDelete: Restrict)"
    );
    expect(schema).toContain("paymentPlanItem   PaymentPlanItem?");
    expect(schema).toContain(
      '@@index([paymentPlanId, status], map: "PaymentRequest_paymentPlanId_status_idx")'
    );
  });

  it("runs inside a single transaction without CONCURRENTLY and keeps all PostgreSQL identifiers <= 63 bytes", () => {
    expect(sql).toMatch(/^\s*BEGIN;/u);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/iu);

    const quotedPattern =
      /(?:CONSTRAINT|INDEX|TRIGGER|FUNCTION|TABLE)\s+(?:IF EXISTS\s+|IF NOT EXISTS\s+)?(?:public\.)?"([^"]+)"/gu;
    const unquotedPattern =
      /(?:CONSTRAINT|INDEX|TRIGGER|FUNCTION|TABLE)\s+(?:IF EXISTS\s+|IF NOT EXISTS\s+)?(?:public\.)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gu;

    const names = new Set<string>();
    for (const match of sql.matchAll(quotedPattern)) {
      if (match[1]) names.add(match[1]);
    }
    for (const match of sql.matchAll(unquotedPattern)) {
      if (match[1]) names.add(match[1]);
    }
    expect(names.size).toBeGreaterThan(15);
    for (const name of names) {
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(63);
    }

    const allQuoted = [...sql.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((m) => m[1]!);
    const over63 = allQuoted.filter((id) => Buffer.byteLength(id, "utf8") > 63);
    expect(over63).toEqual([]);
  });

  it("enforces DB CHECK constraints forbidding off-book contract_advance and non-positive amounts plus delete guards", () => {
    expect(sql).toContain("PaymentPlan_periodType_chk");
    expect(sql).toContain("PaymentPlan_periodDate_fmt_chk");
    expect(sql).toContain("PaymentPlan_status_chk");
    expect(sql).toContain("PaymentPlan_totals_chk");
    expect(sql).toContain("PaymentPlan_void_tuple_chk");

    expect(sql).toContain("PaymentPlanItem_lineNo_chk");
    expect(sql).toContain("PaymentPlanItem_amount_pos_chk");
    expect(sql).toContain('"requestedAmountCents" > 0');
    expect(sql).toContain("PaymentPlanItem_subject_source_chk");
    expect(sql).toContain(`"paymentSubjectType" = 'affiliate'`);
    expect(sql).toContain(`"sourceType" <> 'contract_advance'`);
    expect(sql).toContain("PaymentPlanItem_snapshots_chk");

    expect(sql).toContain("FUNCTION public.jg_guard_payment_plan_delete_v1()");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.jg_guard_payment_plan_delete_v1() FROM PUBLIC;");
    expect(sql).toContain("FUNCTION public.jg_guard_payment_plan_item_delete_v1()");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.jg_guard_payment_plan_item_delete_v1() FROM PUBLIC;");
  });

  it("upgrades all 4 registered-payment / direct-allocation DB authority functions fail-closed with REVOKE ALL FROM PUBLIC", () => {
    for (const fnSig of [
      'public."jg_assert_registered_payment_write_authority"(text,jsonb,boolean)',
      'public."jg_registered_payment_source_matches"(text,text,bigint,text,text)',
      "public.jg_guard_approved_request_payment_allocation_v1()",
      'public."jg_registered_payment_funding_insert"()'
    ]) {
      expect(sql).toContain(fnSig);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${fnSig} FROM PUBLIC`);
    }

    // Helper functions invoked by SECURITY INVOKER triggers must remain executable by jiangkong_runtime
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public."jg_assert_registered_payment_write_authority"(text,jsonb,boolean) TO jiangkong_runtime'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public."jg_registered_payment_source_matches"(text,text,bigint,text,text) TO jiangkong_runtime'
    );

    // Fail-closed anchor drift guards
    expect(sql).toContain(
      "migration #412 anchor drifted in jg_assert_registered_payment_write_authority()"
    );
    expect(sql).toContain(
      "migration #412 anchor drifted in jg_registered_payment_source_matches()"
    );
    expect(sql).toContain(
      "migration #412 anchor drifted in jg_guard_approved_request_payment_allocation_v1()"
    );
    expect(sql).toContain(
      "migration #412 predecessor missing: jg_guard_approved_request_payment_allocation_v1()"
    );
    expect(sql).toContain(
      "migration #412 anchor drifted in jg_registered_payment_funding_insert() [decl]"
    );
    expect(sql).toContain(
      "migration #412 anchor drifted in jg_registered_payment_funding_insert() [body]"
    );

    // Parent plan + item binding + unique latest approved round semantics
    expect(sql).toContain(`"businessType" = 'project_fund_plan'`);
    expect(sql).toContain(`"flowType" = 'payment_plan.approve'`);
    expect(sql).toContain(`plan."status" = 'approved'`);
    expect(sql).toContain(`item."paymentRequestId" = request."id"`);
  });

  it("NEVER modifies sealed jg_file_business_binding_columns() or FileObject triggers/table", () => {
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+.*jg_file_business_binding_columns/iu);
    expect(sql).not.toMatch(/CREATE\s+(CONSTRAINT\s+)?TRIGGER\s+.*\s+ON\s+(?:public\.)?"?FileObject"?\b/iu);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+(?:public\.)?"?FileObject"?\b/iu);
  });

  it("grants least-privilege DML to jiangkong_runtime and SELECT-only to jiangkong_backup_reader", () => {
    for (const table of ["PaymentPlan", "PaymentPlanItem"]) {
      expect(sql).toContain(`REVOKE ALL ON TABLE public."${table}" FROM PUBLIC;`);
      expect(sql).toContain(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."${table}" TO jiangkong_runtime;`
      );
      expect(sql).toContain(
        `GRANT SELECT ON TABLE public."${table}" TO jiangkong_backup_reader;`
      );
      expect(sql).toContain(
        `has_table_privilege(runtime_oid, 'public."${table}"', 'TRUNCATE')`
      );
    }
  });

  it("syncs manifest, dynamic-gate-353.cjs, local-staged-tail-qualification.cjs, business-zeroing-policy, and runtime contract at #412", () => {
    const migrationNames = readdirSync(MIGRATION_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_412)).toBe(411);

    const ledger412 = migrationNames.slice(0, 412).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate412 = createHash("sha256")
      .update(JSON.stringify(ledger412))
      .digest("hex");
    const m412Checksum = ledger412[411]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(412);
    if (manifest.migrationBaseline.expectedDirectoryCount === 412) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_412);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(m412Checksum);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE412='${candidate412}'`);
    expect(stagedTail).toContain("fullLedger.length===412&&fullHash===CANDIDATE412");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline412?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.matchesBaseline412).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 412) {
      expect(gate353.matchesBaseline412?.(manifest.migrationBaseline)).toBe(true);
    }

    const zeroingPolicy = requireFromHere("../../scripts/business-zeroing-policy.cjs") as {
      protectedTables: Record<string, string>;
    };
    expect(Object.keys(zeroingPolicy.protectedTables)).toContain("PaymentPlan");
    expect(Object.keys(zeroingPolicy.protectedTables)).toContain("PaymentPlanItem");

    const runtimeContract = requireFromHere("../../prisma/runtime-role-function-contract.cjs") as {
      auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
        ungranted: Array<{ name: string }>;
      };
    };
    expect(runtimeContract.auditRuntimeRoleFunctionCoverage(REPO_ROOT).ungranted).toEqual([]);
  });
});

describe("Migration #413 (project_fund_plan_system_affiliate_contracts) constraints & baseline", () => {
  const rawSql = readFileSync(MIGRATION_413_PATH, "utf8");
  const sql = stripSqlComments(rawSql);

  it("places migration #413 strictly after #412 at index 412 (413th migration)", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(dirs.indexOf(MIGRATION_412)).toBe(411);
    expect(dirs.indexOf(MIGRATION_413)).toBe(412);
    expect(dirs.length).toBeGreaterThanOrEqual(413);
  });

  it("runs inside a single transaction, extends PaymentPlanItem_subject_source_chk for formal Contract(affiliate) and extends remainder withdrawal for settlement", () => {
    expect(sql).toMatch(/^\s*BEGIN;/u);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/iu);

    expect(sql).toContain("PaymentPlanItem_subject_source_chk");
    expect(sql).toContain(`"paymentSubjectType" = 'affiliate'`);
    expect(sql).toContain(`"contractId" IS NOT NULL`);
    expect(sql).toContain(`"sourceType" IN ('signed_settlement', 'settlement', 'contract_due')`);
    expect(sql).toContain(`"sourceType" <> 'contract_advance'`);
    expect(sql).toContain(`"affiliateContractLedgerId" IS NULL`);
    expect(sql).toContain(`"plannedPayerAccountScopeKey" IS NULL`);

    expect(sql).toContain("PaymentRequest_remaining_withdrawn_cents_check");
    expect(sql).toContain("jg_guard_payment_remaining_withdrawal_v1()");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() FROM PUBLIC");

    const allQuoted = [...sql.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((m) => m[1]!);
    const over63 = allQuoted.filter((id) => Buffer.byteLength(id, "utf8") > 63);
    expect(over63).toEqual([]);
  });

  it("syncs manifest, dynamic-gate-353.cjs, and local-staged-tail-qualification.cjs at #413", () => {
    const migrationNames = readdirSync(MIGRATION_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_413)).toBe(412);

    const ledger413 = migrationNames.slice(0, 413).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate413 = createHash("sha256")
      .update(JSON.stringify(ledger413))
      .digest("hex");
    const m413Checksum = ledger413[412]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(413);
    if (manifest.migrationBaseline.expectedDirectoryCount === 413) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_413);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(m413Checksum);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE413='${candidate413}'`);
    expect(stagedTail).toContain("fullLedger.length===413&&fullHash===CANDIDATE413");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline413?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.matchesBaseline413).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 413) {
      expect(gate353.matchesBaseline413?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
