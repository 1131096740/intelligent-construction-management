"use strict";

// Shared contract & scanner for Issue #621:
// Automatically discovers SQL functions directly invoked via Prisma raw SQL in
// `services/api/src/` and classifies them against:
//   1. Migration #380 (`20261209230000_runtime_role_missing_function_and_archive_grants`)
//   2. Any other migration / runtime-grant script granting `jiangkong_runtime`
//   3. Explicitly reviewed isolated/non-runtime functions (red line)
const fs = require("node:fs");
const path = require("node:path");

const MIGRATION_380_NAME = "20261209230000_runtime_role_missing_function_and_archive_grants";

// Exact 32 functions granted EXECUTE to `jiangkong_runtime` in Migration #380.
const MIGRATION_380_RUNTIME_FUNCTIONS = Object.freeze([
  // (1) Ordinary contract effective tax rate
  {
    name: "jg_read_ordinary_contract_tax_fact_v1",
    signature: "public.jg_read_ordinary_contract_tax_fact_v1(text,text,integer)",
    definingMigration: "20261119005000_ordinary_contract_tax_entry"
  },
  {
    name: "jg_list_ordinary_contract_tax_facts_v1",
    signature: "public.jg_list_ordinary_contract_tax_facts_v1(text,text,text)",
    definingMigration: "20261119005000_ordinary_contract_tax_entry"
  },
  {
    name: "jg_write_ordinary_contract_tax_fact_v1",
    signature: "public.jg_write_ordinary_contract_tax_fact_v1(text,text,text,text,text,text,text,text,text,text,text,text,text)",
    definingMigration: "20261119005000_ordinary_contract_tax_entry"
  },

  // (2) Contract detail sub-card & signed supplemental agreements
  {
    name: "jg_list_contract_signed_changes_v1",
    signature: "public.jg_list_contract_signed_changes_v1(text,text,text)",
    definingMigration: "20261119004600_contract_signed_change_list"
  },
  {
    name: "jg_read_contract_signed_change_review_v1",
    signature: "public.jg_read_contract_signed_change_review_v1(text,text,text,text)",
    definingMigration: "20261119004800_contract_signed_change_review_entry"
  },
  {
    name: "jg_submit_contract_signed_change_v1",
    signature: "public.jg_submit_contract_signed_change_v1(text,text,text,text,text,text,integer,integer,text,text,text,text,text)",
    definingMigration: "20261119004700_contract_signed_change_submit"
  },
  {
    name: "jg_review_contract_signed_change_v1",
    signature: "public.jg_review_contract_signed_change_v1(text,text,text,text,text,text,text,text,text,text,integer,integer,text,text)",
    definingMigration: "20261119004800_contract_signed_change_review_entry"
  },

  // (3) Contract work completion confirmation & cost posting
  {
    name: "jg_contract_work_completion_view_v1",
    signature: "public.jg_contract_work_completion_view_v1(text,text,text,text)",
    definingMigration: "20261119005700_contract_work_completion_view"
  },
  {
    name: "jg_create_contract_work_completion_draft_v1",
    signature: "public.jg_create_contract_work_completion_draft_v1(text,text,text,text,text,text,text)",
    definingMigration: "20261119005100_contract_work_completion"
  },
  {
    name: "jg_revise_contract_work_completion_draft_v1",
    signature: "public.jg_revise_contract_work_completion_draft_v1(text,text,text,text,text,text,text)",
    definingMigration: "20261119006500_contract_work_completion_revision"
  },
  {
    name: "jg_contract_work_completion_approval_v1",
    signature: "public.jg_contract_work_completion_approval_v1(text,text,text,text,text,text,text)",
    definingMigration: "20261119005400_contract_work_completion_approval"
  },
  {
    name: "jg_contract_work_completion_cost_sources_v1",
    signature: "public.jg_contract_work_completion_cost_sources_v1(text,text,text)",
    definingMigration: "20261119005800_contract_work_completion_cost"
  },
  {
    name: "jg_post_contract_work_completion_cost_v1",
    signature: "public.jg_post_contract_work_completion_cost_v1(jsonb,jsonb,text,text)",
    definingMigration: "20261119006000_contract_work_completion_cost_posting"
  },

  // (4) Signed offline settlement & attachment download/ledger
  {
    name: "jg_list_signed_settlements_v1",
    signature: "public.jg_list_signed_settlements_v1(text,text,text,text)",
    definingMigration: "20261119005500_signed_settlement_workbench_list"
  },
  {
    name: "jg_save_signed_settlement_draft_v1",
    signature: "public.jg_save_signed_settlement_draft_v1(text,text,text,integer,text,text,text,text,text,text,text)",
    definingMigration: "20261119004900_signed_settlement_draft_save"
  },
  {
    name: "jg_submit_signed_settlement_draft_v1",
    signature: "public.jg_submit_signed_settlement_draft_v1(text,text,text,integer,text,text)",
    definingMigration: "20261119005200_signed_settlement_draft_submit"
  },
  {
    name: "jg_review_signed_settlement_draft_v1",
    signature: "public.jg_review_signed_settlement_draft_v1(text,text,text,integer,text,text,boolean,text,text)",
    definingMigration: "20261119005300_signed_settlement_draft_review"
  },
  {
    name: "jg_signed_settlement_contract_read_v1",
    signature: "public.jg_signed_settlement_contract_read_v1(text,text,text,text,text,text,text)",
    definingMigration: "20261119005900_signed_settlement_contract_read"
  },
  {
    name: "jg_signed_settlement_confirmed_projection_v1",
    signature: "public.jg_signed_settlement_confirmed_projection_v1(text,text,text,text,text,text,text)",
    definingMigration: "20261119005600_signed_settlement_confirmed_projection"
  },
  {
    name: "jg_read_signed_settlement_attachment_metadata_v1",
    signature: "public.jg_read_signed_settlement_attachment_metadata_v1(text,text,text,text,text,text)",
    definingMigration: "20261119004400_signed_settlement_attachment_metadata"
  },
  {
    name: "jg_read_signed_settlement_attachment_download_v1",
    signature: "public.jg_read_signed_settlement_attachment_download_v1(text,text,text,text,text,text)",
    definingMigration: "20261119004500_signed_settlement_attachment_download"
  },
  {
    name: "jg_read_signed_settlement_relationship_ledger_v1",
    signature: "public.jg_read_signed_settlement_relationship_ledger_v1(text,text,text,text,text)",
    definingMigration: "20261119006300_signed_settlement_relationship_ledger"
  },

  // (5) Company transfer debt correction & checkpoints (incl. SECURITY INVOKER helpers)
  {
    name: "jg_company_transfer_canonical_correction_plan",
    signature: "public.jg_company_transfer_canonical_correction_plan(text)",
    definingMigration: "20261118212000_company_transfer_canonical_debt_correction"
  },
  {
    name: "jg_company_transfer_correction_delta",
    signature: "public.jg_company_transfer_correction_delta(text,timestamp without time zone,boolean,text)",
    definingMigration: "20261118211500_company_transfer_original_debt_corrections"
  },
  {
    name: "jg_company_transfer_original_checkpoints",
    signature: "public.jg_company_transfer_original_checkpoints(text,timestamp without time zone)",
    definingMigration: "20261118211500_company_transfer_original_debt_corrections"
  },
  {
    name: "jg_company_transfer_original_source",
    signature: 'public.jg_company_transfer_original_source(public."CompanyTransfer")',
    definingMigration: "20261118211500_company_transfer_original_debt_corrections"
  },
  {
    name: "jg_company_transfer_original_used",
    signature: "public.jg_company_transfer_original_used(text,timestamp without time zone,text)",
    definingMigration: "20261118211500_company_transfer_original_debt_corrections"
  },

  // (6) Fund balance review notification lock
  {
    name: "jg_lock_fund_balance_notice_v1",
    signature: "public.jg_lock_fund_balance_notice_v1(text,text,text,text,text,text,text,text,text)",
    definingMigration: "20261119003600_fund_balance_notice_lock"
  },

  // (7) POL unsubmitted draft controlled deletion
  {
    name: "jg_delete_unsubmitted_fund_execution_draft",
    signature: "public.jg_delete_unsubmitted_fund_execution_draft(text,text,integer)",
    definingMigration: "20261207010000_pol_unsubmitted_draft_deletion"
  },
  {
    name: "jg_delete_unsubmitted_clearing_event_draft",
    signature: "public.jg_delete_unsubmitted_clearing_event_draft(text,text,integer)",
    definingMigration: "20261207010000_pol_unsubmitted_draft_deletion"
  },
  {
    name: "jg_delete_unsubmitted_reserve_entry_draft",
    signature: "public.jg_delete_unsubmitted_reserve_entry_draft(text,text,integer)",
    definingMigration: "20261207010000_pol_unsubmitted_draft_deletion"
  },
  {
    name: "jg_delete_unsubmitted_dispute_entry_draft",
    signature: "public.jg_delete_unsubmitted_dispute_entry_draft(text,text,integer)",
    definingMigration: "20261207010000_pol_unsubmitted_draft_deletion"
  }
]);

// Security red-line isolated functions that MUST NEVER be granted to `jiangkong_runtime`.
const REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS = Object.freeze({
  jg_issue_contract_direct_upward_intent_v2:
    "isolated upward direct-archive issuer role only",
  jg_execute_contract_direct_upward_v2:
    "isolated upward direct-archive runtime channel only",
  jg_upward_issuer_channel_v2:
    "isolated upward direct-archive issuer channel only",
  jg_upward_archive_catalog_projection_v2:
    "isolated upward direct-archive catalog channel only",
  jg_upward_direct_archive_admission_v1:
    "isolated upward direct-archive admission channel only",
  jg_prepare_upward_direct_archive_v1:
    "isolated upward direct-archive channel only",
  jg_read_upward_direct_archive_v1:
    "isolated upward direct-archive channel only",
  jg_execute_contract_direct_archive_outside_v1:
    "isolated outside direct-archive executor role only (checked NOT granted to ordinary runtime in 20261129001000)",
  jg_issue_contract_direct_archive_intent_v1:
    "isolated outside direct-archive issuer role only",
  jg_contract_direct_archive_native_channel_v1:
    "isolated outside direct-archive native channel only",
  jg_issue_direct_outside_operating_v2:
    "isolated outside operating archive issuer role only",
  jg_execute_direct_outside_operating_v2:
    "isolated outside operating archive executor role only",
  jg_publish_contract_preview_pointer_v1:
    "isolated jg_c259_doc_worker role only (hard-checks session_user = 'jg_c259_doc_worker')",
  jg_create_project_scope_initial_contract_version_v1:
    "isolated project_business_scope_runtime role only (hard-checks session_user + jg_task01_* db)",
  jg_touch_project_scope_legacy_review_v1:
    "isolated project_business_scope_runtime role only (hard-checks session_user = 'project_business_scope_runtime')",
  jg_company_transfer_ordinary_payout_checkpoints:
    "isolated finance_runtime_* role only (hard-checks session_user ~ '^finance_runtime_[0-9a-f]{32}$')",
  jg_project_owner_settlement_voucher_bound:
    "explicitly forbidden to ordinary runtime by NOT has_function_privilege guards in 20261118224000..20261119000500"
});

// Functions called via capability-probing (`has_function_privilege`) or dedicated archive-v2 installers
// (not unconditionally expected on `jiangkong_runtime` from plain Prisma migrations alone).
const CAPABILITY_OR_INSTALLER_SCOPED_FUNCTIONS = Object.freeze({
  jg_check_normal_archive_voucher_v1:
    "probed via has_function_privilege before calling; provisioned by archive-v2 voucher installer",
  jg_check_a08_direct_original_voucher_v1:
    "probed via has_function_privilege before calling; provisioned by archive-v2 voucher installer",
  jg_check_a08_outside_original_pair_v1:
    "probed via has_function_privilege before calling; provisioned by archive-v2 voucher installer",
  jg_check_general_procurement_archive_voucher_v1:
    "probed via has_function_privilege before calling; provisioned by archive-v2 voucher installer",
  jg_check_legacy_procurement_expense_voucher_v1:
    "probed via has_function_privilege before calling; provisioned by archive-v2 voucher installer",
  jg_check_registered_payment_voucher_binding_v1:
    "provisioned by 20261130010000 dynamic app grant",
  jg_read_registered_payment_voucher_binding_v1:
    "provisioned by 20261130010000 dynamic app grant",
  jg_contract_direct_pending_input_v1:
    "provisioned by local-staged-migration-acl / archive-v2 installer",
  jg_contract_direct_archive_proof_v1:
    "provisioned by local-staged-tail-post213 / archive-v2 installer",
  jg_contract_upward_pending_read_v1:
    "provisioned by 20261110010000 dynamic app grant",
  jg_read_contract_direct_archive_generations_v1:
    "provisioned by 20261110030000 dynamic app grant",
  jg_read_direct_outside_operating_archive_v2:
    "provisioned by 20261111020000 dynamic app grant",
  jg_generated_archive_activation_basis_v1:
    "provisioned by 20261110080000 dynamic app grant",
  jg_verify_generated_upward_archive_reference_v1:
    "provisioned by 20261110110000 dynamic app grant",
  jg_contract_generated_archive_write_v1:
    "provisioned by archive-v2 generated-archive installer",
  jg_read_registered_payment_impacts:
    "Task 16 prepared SQL runtime function (prepared/task16)",
  jg_registered_history_lock_revision:
    "Task 16 prepared SQL runtime function (prepared/task16)",
  jg_registered_history_read_revision:
    "Task 16 prepared SQL runtime function (prepared/task16)",
  jg_registered_operating_scope_lock:
    "Task 16 prepared SQL runtime function (prepared/task16)",
  jg_open_principal_return_approval:
    "Task 27 prepared SQL runtime function (prepared/task27)"
});

// Secret / witness tables that `jiangkong_runtime` must NEVER read or mutate directly.
const REDLINE_FORBIDDEN_RUNTIME_TABLES = Object.freeze([
  'public."OperatingLedgerWriteSecret"',
  'public."OperatingLedgerWriteContext"',
  "public.jg_expense_public_cash_voucher_witness",
  "public.jg_expense_public_cash_batch_witness",
  "public.jg_contract_signed_change_submit_witness",
  "public.jg_contract_work_completion_witness",
  "public.jg_signed_settlement_attachment_witness_key",
  "public.jg_signed_settlement_draft_witness_key",
  "public.jg_fund_balance_notice_witness"
]);

function walkTypeScriptSources(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTypeScriptSources(fullPath));
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".spec.ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test-support.ts") &&
      !entry.name.endsWith(".fixture.ts") &&
      !entry.name.endsWith(".oracle.ts")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Scan `services/api/src` for custom SQL functions invoked via Prisma raw SQL
 * (`$queryRaw`, `$executeRaw`, `Prisma.sql`), stripping single-quoted metadata strings.
 */
function scanPrismaInvokedCustomFunctions(apiSrcDir, definedFunctionNames) {
  const invoked = new Map();
  const files = walkTypeScriptSources(apiSrcDir);
  const rawTemplateRe =
    /(?:\$queryRaw(?:Unsafe)?|\$executeRaw(?:Unsafe)?)(?:<[\s\S]*?>)?\s*(?:\(\s*Prisma\.sql)?`([\s\S]*?)`|Prisma\.sql`([\s\S]*?)`/gu;
  const fnCallRe = /(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*\(/gu;

  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    if (!/(?:\$queryRaw|\$executeRaw|Prisma\.sql)/u.test(text)) continue;
    let match;
    while ((match = rawTemplateRe.exec(text)) !== null) {
      const sql = match[1] ?? match[2] ?? "";
      const stripped = sql.replace(/'(?:''|[^'])*'/gu, "''");
      let fnMatch;
      while ((fnMatch = fnCallRe.exec(stripped)) !== null) {
        const fnName = fnMatch[1];
        if (definedFunctionNames && !definedFunctionNames.has(fnName)) continue;
        if (!invoked.has(fnName)) invoked.set(fnName, new Set());
        invoked.get(fnName).add(path.relative(path.resolve(apiSrcDir, "../../.."), file));
      }
    }
  }
  return invoked;
}

/**
 * Parse every migration under `services/api/prisma/migrations` to discover all
 * custom SQL functions, whether PUBLIC EXECUTE was revoked, and whether a
 * migration explicitly grants EXECUTE to `jiangkong_runtime`.
 */
function parseMigrationFunctionMetadata(migrationsDir) {
  const dirs = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en"));

  const meta = new Map();
  const createFnRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*\(([\s\S]*?)\)\s*RETURNS\s+([^\n]+)/giu;

  for (const dir of dirs) {
    const sqlPath = path.join(migrationsDir, dir, "migration.sql");
    if (!fs.existsSync(sqlPath)) continue;
    const sql = fs.readFileSync(sqlPath, "utf8");

    let match;
    while ((match = createFnRe.exec(sql)) !== null) {
      const name = match[1];
      const params = match[2].replace(/\s+/gu, " ").trim();
      const returns = match[3].replace(/\s+/gu, " ").trim();
      if (!meta.has(name)) {
        meta.set(name, {
          name,
          isTrigger: false,
          revokedFromPublic: false,
          grantedToRuntimeInMigrations: [],
          creates: []
        });
      }
      const entry = meta.get(name);
      entry.creates.push({ migration: dir, params, returns });
      if (/^trigger\b/iu.test(returns)) entry.isTrigger = true;
    }

    // Detect REVOKE ... FROM PUBLIC
    const revokeRe = /REVOKE\s+(?:ALL|EXECUTE)\s+ON\s+FUNCTION\s+([\s\S]*?)\s+FROM\s+PUBLIC\b/giu;
    while ((match = revokeRe.exec(sql)) !== null) {
      const targetChunk = match[1];
      for (const [name, entry] of meta) {
        if (new RegExp(`(?:public\\.)?"?${name}"?\\s*\\(`, "u").test(targetChunk)) {
          entry.revokedFromPublic = true;
        }
      }
    }

    // Detect explicit GRANT EXECUTE ... TO jiangkong_runtime (direct or inside DO loop)
    const directGrantRe = /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+([\s\S]*?)\s+TO\s+jiangkong_runtime\b/giu;
    while ((match = directGrantRe.exec(sql)) !== null) {
      const targetChunk = match[1];
      for (const [name, entry] of meta) {
        if (new RegExp(`(?:public\\.)?"?${name}"?\\s*\\(`, "u").test(targetChunk)) {
          entry.grantedToRuntimeInMigrations.push(dir);
        }
      }
    }

    if (/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+%s\s+TO\s+jiangkong_runtime/iu.test(sql)) {
      const quotedSigRe = /'public\."?([a-zA-Z_][a-zA-Z0-9_]*)"?\([^']*\)'/gu;
      while ((match = quotedSigRe.exec(sql)) !== null) {
        const name = match[1];
        if (meta.has(name)) {
          meta.get(name).grantedToRuntimeInMigrations.push(dir);
        }
      }
    }
  }

  return meta;
}

/**
 * Parse established standalone runtime grant SQL scripts in `services/api/prisma`
 * (`*-runtime-grants.sql` and `prepared/task26|27/*.sql`) plus POL275/279/280 role grants.
 */
function parseLegacyRuntimeGrantScripts(prismaDir) {
  const granted = new Set();
  const grantFiles = [
    path.join(prismaDir, "general-procurement-runtime-grants.sql"),
    path.join(prismaDir, "payment-financial-runtime-grants.sql"),
    path.join(prismaDir, "contract-bank-verification-runtime-grants.sql"),
    path.join(prismaDir, "operating-ledger-v2-runtime-grants.sql"),
    path.join(prismaDir, "prepared/task26/registered-project-advance-funding-fence.sql"),
    path.join(prismaDir, "prepared/task27/registered-principal-return-runtime.sql")
  ];

  const fnInGrantRe = /public\."?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*\(/gu;
  for (const file of grantFiles) {
    if (!fs.existsSync(file)) continue;
    const sql = fs.readFileSync(file, "utf8");
    const lines = sql.split("\n");
    for (const line of lines) {
      if (!/(?:GRANT\s+EXECUTE|'public\.)/iu.test(line)) continue;
      if (/\bREVOKE\b/iu.test(line) || /\bNOT\s+has_function_privilege\b/iu.test(line)) continue;
      let match;
      while ((match = fnInGrantRe.exec(line)) !== null) {
        granted.add(match[1]);
      }
    }
  }

  // POL275 / POL279 / POL280 grant EXECUTE to the existing operating ledger writer roles directly in migration.
  for (const polFn of [
    "pol275_active_coverage_occupancy",
    "pol275_append_reconciliation_set",
    "pol279_cross_source_identity_exists",
    "pol280_cross_source_identity_exists"
  ]) {
    granted.add(polFn);
  }

  return granted;
}

/**
 * Evaluate every Prisma-invoked custom SQL function in `services/api/src` and return
 * any ungranted `jiangkong_runtime` gaps.
 */
function auditRuntimeRoleFunctionCoverage(repoRoot) {
  const apiSrcDir = path.join(repoRoot, "services/api/src");
  const prismaDir = path.join(repoRoot, "services/api/prisma");
  const migrationsDir = path.join(prismaDir, "migrations");

  const migrationMeta = parseMigrationFunctionMetadata(migrationsDir);
  const legacyGrants = parseLegacyRuntimeGrantScripts(prismaDir);
  const definedNames = new Set([
    ...migrationMeta.keys(),
    ...Object.keys(REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS),
    ...Object.keys(CAPABILITY_OR_INSTALLER_SCOPED_FUNCTIONS)
  ]);

  const invoked = scanPrismaInvokedCustomFunctions(apiSrcDir, definedNames);
  const ungranted = [];
  const coveredByMigrations = [];
  const coveredByLegacyScripts = [];
  const publicDefault = [];
  const excludedIsolated = [];
  const excludedCapability = [];

  for (const [fnName, callersSet] of [...invoked.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const callers = [...callersSet].sort();
    if (Object.hasOwn(REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS, fnName)) {
      excludedIsolated.push({
        name: fnName,
        callers,
        reason: REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS[fnName]
      });
      continue;
    }
    if (Object.hasOwn(CAPABILITY_OR_INSTALLER_SCOPED_FUNCTIONS, fnName)) {
      excludedCapability.push({
        name: fnName,
        callers,
        reason: CAPABILITY_OR_INSTALLER_SCOPED_FUNCTIONS[fnName]
      });
      continue;
    }

    const meta = migrationMeta.get(fnName);
    if (!meta) {
      ungranted.push({ name: fnName, callers, reason: "not_defined_in_migrations_or_allowlist" });
      continue;
    }
    if (!meta.revokedFromPublic) {
      publicDefault.push({ name: fnName, callers });
      continue;
    }
    if (meta.grantedToRuntimeInMigrations.length > 0) {
      coveredByMigrations.push({
        name: fnName,
        callers,
        migrations: [...new Set(meta.grantedToRuntimeInMigrations)]
      });
      continue;
    }
    if (legacyGrants.has(fnName)) {
      coveredByLegacyScripts.push({ name: fnName, callers });
      continue;
    }
    ungranted.push({
      name: fnName,
      callers,
      definingMigration: meta.creates.at(-1)?.migration ?? "unknown",
      reason: "revoked_from_public_without_jiangkong_runtime_grant"
    });
  }

  return {
    invokedCount: invoked.size,
    coveredByMigrations,
    coveredByLegacyScripts,
    publicDefault,
    excludedIsolated,
    excludedCapability,
    ungranted
  };
}

module.exports = {
  MIGRATION_380_NAME,
  MIGRATION_380_RUNTIME_FUNCTIONS,
  REDLINE_FORBIDDEN_RUNTIME_FUNCTIONS,
  REDLINE_FORBIDDEN_RUNTIME_TABLES,
  CAPABILITY_OR_INSTALLER_SCOPED_FUNCTIONS,
  scanPrismaInvokedCustomFunctions,
  parseMigrationFunctionMetadata,
  parseLegacyRuntimeGrantScripts,
  auditRuntimeRoleFunctionCoverage
};
