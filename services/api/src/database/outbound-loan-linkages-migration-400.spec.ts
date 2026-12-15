import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS,
  NON_RECEIPT_FILE_BINDINGS
} from "../file/file-business-binding";

const ROOT = join(__dirname, "..", "..");
const REPO_ROOT = resolve(ROOT, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_399 = "20261215150000_outbound_loan_core_and_repayment";
const MIGRATION_400 = "20261215180000_outbound_loan_linkages_and_bilateral_offset";
const MIGRATION_400_PATH = join(MIGRATION_DIR, MIGRATION_400, "migration.sql");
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

describe("Migration #400 (outbound_loan_linkages_and_bilateral_offset) schema, constraints, triggers & baseline", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const rawSql = readFileSync(MIGRATION_400_PATH, "utf8");
  const sql = stripSqlComments(rawSql);

  it("places migration #401 strictly after #399 and #400 at index 400", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_399)).toBe(398);
    expect(dirs.indexOf(MIGRATION_400)).toBe(400);
    expect(dirs.length).toBeGreaterThanOrEqual(401);
  });

  it("declares all 4 Batch-2 models and reverse relations in schema.prisma without altering PaymentExecution DDL", () => {
    for (const modelName of [
      "PaymentExecutionOutboundLoanOffset",
      "PaymentExecutionOutboundLoanOffsetSlice",
      "OutboundLoanWriteOff",
      "LoanBilateralOffsetRecord"
    ]) {
      expect(schema).toContain(`model ${modelName} {`);
    }
    expect(schema).toContain("outboundLoanOffset             PaymentExecutionOutboundLoanOffset?");
    expect(schema).toContain("outboundLoanOffsets PaymentExecutionOutboundLoanOffset[]");
    expect(schema).toContain("outboundLoanWriteOff       OutboundLoanWriteOff?");
    expect(schema).toContain("paymentExecLoanOffsetEvidence");
    expect(schema).toContain("outboundLoanWriteOffEvidence");
    expect(schema).toContain("loanBilateralOffsetEvidence");
    expect(schema).toContain("outboundLoanOffsetSlices PaymentExecutionOutboundLoanOffsetSlice[]");

    // Zero DDL alteration on PaymentExecution preserves PaymentExecution_amount_positive_check and task16 column ACLs
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+(?:public\.)?"?PaymentExecution"?\b/iu);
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
    expect(names.size).toBeGreaterThan(25);
    for (const name of names) {
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(63);
    }

    const allQuoted = [...sql.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((m) => m[1]!);
    const over63 = allQuoted.filter((id) => Buffer.byteLength(id, "utf8") > 63);
    expect(over63).toEqual([]);
  });

  it("enforces strict CHECK constraints for 5-state tuples, cross-party basis pairing, cent exactness, originKind/disbursement consistency, and forbidding company:* keys", () => {
    // PaymentExecutionOutboundLoanOffset constraints
    expect(sql).toContain("PaymentExecLoanOffset_amount_chk");
    expect(sql).toContain(`("offsetAmountYuan" * 100)::numeric = "offsetAmountCents"::numeric`);
    expect(sql).toContain("PaymentExecLoanOffset_borrower_chk");
    expect(sql).toContain(`NOT ("counterpartyKey" LIKE 'company:%')`);
    expect(sql).toContain("PaymentExecLoanOffset_cross_party_chk");
    expect(sql).toContain(`"isCrossParty" = true AND nullif(btrim("crossPartyBasis"), '') IS NOT NULL`);
    expect(sql).toContain("PaymentExecLoanOffset_status_tuple_chk");

    // PaymentExecutionOutboundLoanOffsetSlice constraints
    expect(sql).toContain("PaymentExecLoanOffsetSlice_order_chk");
    expect(sql).toContain("PaymentExecLoanOffsetSlice_origin_chk");
    expect(sql).toContain("PaymentExecLoanOffsetSlice_channel_chk");
    expect(sql).toContain("PaymentExecLoanOffsetSlice_amount_chk");

    // OutboundLoanWriteOff constraints
    expect(sql).toContain("OutboundLoanWriteOff_origin_chk");
    expect(sql).toContain("OutboundLoanWriteOff_channel_chk");
    expect(sql).toContain("OutboundLoanWriteOff_borrower_chk");
    expect(sql).toContain("OutboundLoanWriteOff_project_chk");
    expect(sql).toContain("OutboundLoanWriteOff_amount_chk");
    expect(sql).toContain("OutboundLoanWriteOff_status_tuple_chk");

    // LoanBilateralOffsetRecord constraints
    expect(sql).toContain("LoanBilateralOffset_status_chk");
    expect(sql).toContain("'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled'");
    expect(sql).toContain("LoanBilateralOffset_counterparty_chk");
    expect(sql).toContain("LoanBilateralOffset_offsetOn_chk");
    expect(sql).toContain("LoanBilateralOffset_state_tuple_chk");
  });

  it("extends InterEntityRelationshipEntry, OperatingFact_fact_kind_check, and OperatingImpactEntry_cost_category_check without touching legacy guard function bodies", () => {
    expect(sql).toContain("InterEntityRelationshipEntry_kind_check");
    expect(sql).toContain("'outbound_loan_offset'");
    expect(sql).toContain("'outbound_loan_offset_reversal'");
    expect(sql).toContain("InterEntityRel_outbound_loan_offset_guard");
    expect(sql).not.toMatch(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?guard_inter_entity_relationship_entry"?/iu);
    expect(sql).not.toMatch(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?guard_inter_entity_relationship_source_snapshot"?/iu);
    expect(sql).not.toMatch(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?assert_inter_entity_relationship_lineage"?/iu);

    expect(sql).toContain("OperatingFact_fact_kind_check");
    expect(sql).toContain("'outbound_loan_write_off'");
    expect(sql).toContain("OperatingImpactEntry_cost_category_check");
    expect(sql).toContain("'bad_debt_loss'");
  });

  it("upgrades jg_registered_principal_return_application_check() to include confirmed LoanBilateralOffsetRecord and deploys immutability/cap triggers", () => {
    const requiredQuotedFunctions = [
      "jg_inter_entity_outbound_loan_offset_guard",
      "jg_exec_outbound_loan_offset_immutable",
      "jg_exec_loan_offset_slice_immutable",
      "jg_exec_loan_offset_slice_origin_check",
      "jg_exec_outbound_loan_offset_check",
      "jg_outbound_loan_write_off_origin_check",
      "jg_outbound_loan_write_off_immutable",
      "jg_loan_bilateral_offset_date_guard",
      "jg_loan_bilateral_offset_immutable",
      "jg_loan_bilateral_offset_cap_check",
      "jg_registered_principal_return_application_check"
    ];
    for (const fn of requiredQuotedFunctions) {
      expect(sql).toContain(`FUNCTION public."${fn}"()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public."${fn}"() FROM PUBLIC;`);
    }
    expect(sql).toContain("contrib_bilateral_offset_total");
    expect(sql).toContain('FROM public."LoanBilateralOffsetRecord" o');
    expect(sql).toContain(
      "contrib_formal_occupied + contrib_backfill_total + contrib_bilateral_offset_total > contrib_effective_principal"
    );
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");

    // Task16 mixed/full-offset compatibility patches must cover all 5 functions fail-closed
    for (const fnSig of [
      'public."jg_registered_payment_pending_voucher"()',
      'public."jg_registered_payment_conservation"()',
      'public."jg_registered_payment_source_matches"(text,text,bigint,text,text)',
      'public."jg_assert_registered_payment_relationship"(public."InterEntityRelationshipEntry")',
      'public."jg_assert_registered_payment_intercompany_complete"(text)'
    ]) {
      expect(sql).toContain(fnSig);
    }
    expect(sql).toContain("migration #400 anchor drifted in jg_registered_payment_pending_voucher()");
    expect(sql).toContain("migration #400 anchor drifted in jg_registered_payment_conservation()");
    expect(sql).toContain("migration #400 anchor drifted in jg_registered_payment_source_matches()");
    expect(sql).toContain(
      "migration #400 anchor drifted in jg_assert_registered_payment_relationship()"
    );
    expect(sql).toContain(
      "migration #400 anchor drifted in jg_assert_registered_payment_intercompany_complete()"
    );
    expect(sql).toContain(
      "zero-cash full outbound loan offset cannot bind RegisteredPaymentFunding"
    );

    // OutboundLoanWriteOff origin + counterparty recoverable cap must run on INSERT and UPDATE OF status
    expect(sql).toContain(
      'BEFORE INSERT OR UPDATE OF "status" ON public."OutboundLoanWriteOff"'
    );
    expect(sql).toContain(
      "outbound loan write-off exceeds counterparty remaining recoverable principal"
    );
  });

  it("NEVER modifies sealed jg_file_business_binding_columns() or FileObject triggers, and installs 3 new independent jg_efb_* cross-table guards", () => {
    // P0 Redline
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+.*jg_file_business_binding_columns/iu);
    expect(sql).not.toMatch(/CREATE\s+(CONSTRAINT\s+)?TRIGGER\s+.*\s+ON\s+(?:public\.)?"?FileObject"?\b/iu);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+(?:public\.)?"?FileObject"?\b/iu);

    // 3 new independent triggers
    expect(sql).toContain("CREATE TRIGGER jg_efb_exec_outbound_loan_offset_evidence");
    expect(sql).toContain("CREATE TRIGGER jg_efb_outbound_loan_write_off_evidence");
    expect(sql).toContain("CREATE TRIGGER jg_efb_loan_bilateral_offset_evidence");
    expect(sql).toContain("pg_advisory_xact_lock(190731, 13)");

    // All existing independent guards symmetrically upgraded to cross-check the 3 new tables
    for (const fn of [
      "jg_guard_exec_outbound_loan_offset_evidence",
      "jg_guard_outbound_loan_write_off_evidence",
      "jg_guard_loan_bilateral_offset_evidence",
      "jg_guard_outbound_loan_evidence",
      "jg_guard_outbound_loan_disb_voucher",
      "jg_guard_outbound_loan_repay_evidence",
      "jg_guard_bank_fee_evidence",
      "jg_guard_company_transfer_execution_voucher",
      "jg_guard_principal_repayment_backfill_evidence",
      "jg_guard_project_cash_return_evidence",
      "jg_guard_registered_fund_advance_evidence",
      "jg_guard_non_operating_income_evidence",
      "jg_efb_expense_claim_payment_batch_voucher"
    ]) {
      expect(sql).toContain(`FUNCTION public.${fn}()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}() FROM PUBLIC;`);
    }
    expect(sql).toContain(`FUNCTION public."jg_guard_offline_paid_backfill_files"()`);
    expect(sql).toContain("public.jg_record_expense_public_cash_voucher(");
    expect(sql).toContain("public.jg_record_expense_public_cash_batch_voucher(");
  });

  it("grants least-privilege DML only (NO DELETE) to jiangkong_runtime and SELECT-only to jiangkong_backup_reader", () => {
    for (const table of [
      "PaymentExecutionOutboundLoanOffset",
      "PaymentExecutionOutboundLoanOffsetSlice",
      "OutboundLoanWriteOff",
      "LoanBilateralOffsetRecord"
    ]) {
      expect(sql).toContain(`REVOKE ALL ON TABLE public."${table}" FROM PUBLIC;`);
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

  it("syncs NON_RECEIPT_FILE_BINDINGS, manifest, dynamic-gate-353.cjs, local-staged-tail-qualification.cjs, business-zeroing-policy, and runtime contract at #400", () => {
    const bindingKeys = NON_RECEIPT_FILE_BINDINGS.flatMap(({ table, columns }) =>
      columns.map((column) => `${table}.${column}`)
    );
    expect(bindingKeys).toContain("PaymentExecutionOutboundLoanOffset.crossPartyEvidenceFileId");
    expect(bindingKeys).toContain("OutboundLoanWriteOff.evidenceFileId");
    expect(bindingKeys).toContain("LoanBilateralOffsetRecord.evidenceFileId");
    expect(FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS.PaymentExecutionOutboundLoanOffset).toBe(
      "paymentExecOutboundLoanOffsetFileBindings"
    );
    expect(FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS.OutboundLoanWriteOff).toBe(
      "outboundLoanWriteOffFileBindings"
    );
    expect(FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS.LoanBilateralOffsetRecord).toBe(
      "loanBilateralOffsetFileBindings"
    );

    const migrationNames = readdirSync(MIGRATION_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_400)).toBe(400);

    const ledger401 = migrationNames.slice(0, 401).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate401 = createHash("sha256")
      .update(JSON.stringify(ledger401))
      .digest("hex");
    const m401Checksum = ledger401[400]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(401);
    if (manifest.migrationBaseline.expectedDirectoryCount === 401) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_400);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(m401Checksum);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE401='${candidate401}'`);
    expect(stagedTail).toContain("fullLedger.length===401&&fullHash===CANDIDATE401");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline401?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.matchesBaseline401).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 401) {
      expect(gate353.matchesBaseline401?.(manifest.migrationBaseline)).toBe(true);
    }

    const zeroingPolicy = requireFromHere("../../scripts/business-zeroing-policy.cjs") as {
      protectedTables: Record<string, string>;
    };
    for (const table of [
      "PaymentExecutionOutboundLoanOffset",
      "PaymentExecutionOutboundLoanOffsetSlice",
      "OutboundLoanWriteOff",
      "LoanBilateralOffsetRecord"
    ]) {
      expect(Object.keys(zeroingPolicy.protectedTables)).toContain(table);
    }

    const runtimeContract = requireFromHere("../../prisma/runtime-role-function-contract.cjs") as {
      auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
        ungranted: Array<{ name: string }>;
      };
    };
    expect(runtimeContract.auditRuntimeRoleFunctionCoverage(REPO_ROOT).ungranted).toEqual([]);
  });
});
