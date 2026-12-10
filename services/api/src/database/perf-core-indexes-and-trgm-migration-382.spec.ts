import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(__dirname, "../../../..");
const MIGRATIONS_DIR = join(REPO_ROOT, "services/api/prisma/migrations");
const SCHEMA_PATH = join(REPO_ROOT, "services/api/prisma/schema.prisma");
const MIGRATION_382_NAME = "20261210070000_perf_core_indexes_and_trgm";
const MIGRATION_382_PATH = join(MIGRATIONS_DIR, MIGRATION_382_NAME, "migration.sql");
const PG_TUNING_TEMPLATE_PATH = join(REPO_ROOT, "deploy/postgresql/99-jiangkong-tuning.conf.example");
const PG_TIMEOUT_TEMPLATE_PATH = join(REPO_ROOT, "deploy/postgresql/runtime-role-timeouts.sql.example");

interface ParsedColumnSpec {
  isExpr: boolean;
  col: string | null;
  dir: string;
}

interface ParsedIndex {
  name: string;
  table: string;
  unique: boolean;
  isConstraint: boolean;
  method: string;
  cols: ParsedColumnSpec[];
  where: string | null;
}

function unquote(identifier: string): string {
  return identifier.trim().replace(/^public\./iu, "").replace(/^"|"$/gu, "");
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      else if (ch === "," && depth === 0) {
        parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let dollarTag: string | null = null;
  while (i < sql.length) {
    const ch = sql[i];
    if (!inSingle && !inDouble && !dollarTag && ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }
    if (!inSingle && !inDouble && !dollarTag && ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (!inDouble && !dollarTag && ch === "'") {
      inSingle = !inSingle;
      current += ch;
      i += 1;
      continue;
    }
    if (!inSingle && !dollarTag && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      i += 1;
      continue;
    }
    if (!inSingle && !inDouble && ch === "$") {
      const tagMatch = /^\$[a-zA-Z0-9_]*\$/u.exec(sql.slice(i));
      if (tagMatch) {
        if (dollarTag === tagMatch[0]) dollarTag = null;
        else if (!dollarTag) dollarTag = tagMatch[0];
        current += tagMatch[0];
        i += tagMatch[0].length;
        continue;
      }
    }
    if (!inSingle && !inDouble && !dollarTag && ch === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function parseColSpec(spec: string): ParsedColumnSpec {
  const trimmed = spec.trim();
  const simple = /^"?([a-zA-Z0-9_]+)"?(?:\s+(?:public\.)?[a-zA-Z0-9_]+_ops)?(?:\s+(ASC|DESC))?(?:\s+NULLS\s+(?:FIRST|LAST))?$/iu.exec(
    trimmed
  );
  if (simple) {
    return {
      isExpr: false,
      col: simple[1],
      dir: (simple[2] ?? "ASC").toUpperCase()
    };
  }
  return { isExpr: true, col: null, dir: "ASC" };
}

function parseSchemaModels(schemaText: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const lines = schemaText.split("\n");
  let currentModel: string | null = null;
  let currentFields = new Set<string>();
  let mappedName: string | null = null;

  for (const rawLine of lines) {
    const start = /^model\s+(\w+)\s*\{/u.exec(rawLine);
    if (start) {
      currentModel = start[1];
      currentFields = new Set<string>();
      mappedName = null;
      continue;
    }
    if (currentModel && /^\}/u.test(rawLine)) {
      map.set(mappedName ?? currentModel, currentFields);
      currentModel = null;
      continue;
    }
    if (!currentModel) continue;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    if (trimmed.startsWith("@@map(")) {
      const m = /@@map\("([^"]+)"\)/u.exec(trimmed);
      if (m) mappedName = m[1];
      continue;
    }
    if (trimmed.startsWith("@@")) continue;
    const field = /^(\w+)\s+/u.exec(trimmed);
    if (field) currentFields.add(field[1]);
  }
  return map;
}

function replayMigrations(migrationDirs: string[]) {
  const activeIndexes = new Map<string, ParsedIndex>();
  let activeBindings: Array<{ table: string; column: string; exclusive: boolean }> = [];

  for (const dir of migrationDirs) {
    const sql = readFileSync(join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");

    const fnMatch =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?jg_file_business_binding_columns\s*\(\s*\)[\s\S]*?AS\s+(\$[a-zA-Z0-9_]*\$)([\s\S]*?)\1/iu.exec(
        sql
      );
    if (fnMatch) {
      const body = fnMatch[2];
      const tuples: Array<{ table: string; column: string; exclusive: boolean }> = [];
      const tupleRe = /\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*(TRUE|FALSE)\s*\)/giu;
      let match: RegExpExecArray | null;
      while ((match = tupleRe.exec(body)) !== null) {
        tuples.push({
          table: match[1],
          column: match[2],
          exclusive: match[3].toUpperCase() === "TRUE"
        });
      }
      if (/FROM\s+(?:public\.)?jg_file_business_binding_columns_/iu.test(body)) {
        activeBindings = [...activeBindings, ...tuples];
      } else {
        activeBindings = tuples;
      }
    }

    for (const stmt of splitSqlStatements(sql)) {
      const dropTable = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?("?[^"\s;]+"?)/iu.exec(stmt);
      if (dropTable) {
        const tbl = unquote(dropTable[1]);
        for (const [key, value] of activeIndexes.entries()) {
          if (value.table === tbl) activeIndexes.delete(key);
        }
        continue;
      }

      const dropIdx = /^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:public\.)?("?[^"\s,;]+"?)/iu.exec(stmt);
      if (dropIdx) {
        activeIndexes.delete(unquote(dropIdx[1]));
        continue;
      }

      const renameIdx =
        /^ALTER\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:public\.)?("?[^"\s]+"?)\s+RENAME\s+TO\s+("?[^"\s;]+"?)/iu.exec(stmt);
      if (renameIdx) {
        const oldName = unquote(renameIdx[1]);
        const newName = unquote(renameIdx[2]);
        const existing = activeIndexes.get(oldName);
        if (existing) {
          activeIndexes.delete(oldName);
          activeIndexes.set(newName, { ...existing, name: newName });
        }
        continue;
      }

      const createIdx =
        /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[^"\s(]+"?)\s+ON\s+(?:public\.)?("?[^"\s(]+"?)\s*(?:USING\s+(\w+)\s*)?\(/iu.exec(
          stmt
        );
      if (createIdx) {
        const unique = Boolean(createIdx[1]);
        const name = unquote(createIdx[2]);
        const table = unquote(createIdx[3]);
        const method = (createIdx[4] ?? "btree").toLowerCase();
        const openIdx = stmt.indexOf("(", createIdx[0].length - 1);
        let depth = 0;
        let closeIdx = -1;
        for (let i = openIdx; i < stmt.length; i += 1) {
          if (stmt[i] === "(") depth += 1;
          else if (stmt[i] === ")") {
            depth -= 1;
            if (depth === 0) {
              closeIdx = i;
              break;
            }
          }
        }
        const colsStr = stmt.slice(openIdx + 1, closeIdx);
        const afterCols = stmt.slice(closeIdx + 1).trim();
        const whereMatch = /\bWHERE\s+([\s\S]+)$/iu.exec(afterCols);
        activeIndexes.set(name, {
          name,
          table,
          unique,
          isConstraint: false,
          method,
          cols: splitTopLevelCommas(colsStr).map(parseColSpec),
          where: whereMatch ? whereMatch[1].trim() : null
        });
        continue;
      }

      const createTable =
        /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?("?[^"\s(]+"?)\s*\(([\s\S]+)\)\s*$/iu.exec(stmt);
      if (createTable) {
        const table = unquote(createTable[1]);
        for (const item of splitTopLevelCommas(createTable[2])) {
          const pkMatch = /^(?:CONSTRAINT\s+("?[^"\s]+"?)\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/iu.exec(item);
          if (pkMatch) {
            const name = pkMatch[1] ? unquote(pkMatch[1]) : `${table}_pkey`;
            activeIndexes.set(name, {
              name,
              table,
              unique: true,
              isConstraint: true,
              method: "btree",
              cols: splitTopLevelCommas(pkMatch[2]).map(parseColSpec),
              where: null
            });
            continue;
          }
          const uqMatch = /^(?:CONSTRAINT\s+("?[^"\s]+"?)\s+)?UNIQUE\s*\(([^)]+)\)/iu.exec(item);
          if (uqMatch) {
            const cols = splitTopLevelCommas(uqMatch[2]).map(parseColSpec);
            const name = uqMatch[1] ? unquote(uqMatch[1]) : `${table}_${cols.map((c) => c.col).join("_")}_key`;
            activeIndexes.set(name, {
              name,
              table,
              unique: true,
              isConstraint: true,
              method: "btree",
              cols,
              where: null
            });
            continue;
          }
          const colMatch = /^("?[^"\s]+"?)\s+[\s\S]+/u.exec(item);
          if (colMatch) {
            const colName = unquote(colMatch[1]);
            if (/\bPRIMARY\s+KEY\b/iu.test(item)) {
              const name = `${table}_pkey`;
              activeIndexes.set(name, {
                name,
                table,
                unique: true,
                isConstraint: true,
                method: "btree",
                cols: [parseColSpec(colName)],
                where: null
              });
            }
            if (/\bUNIQUE\b/iu.test(item)) {
              const name = `${table}_${colName}_key`;
              activeIndexes.set(name, {
                name,
                table,
                unique: true,
                isConstraint: true,
                method: "btree",
                cols: [parseColSpec(colName)],
                where: null
              });
            }
          }
        }
      }
    }
  }

  return { activeIndexes, activeBindings };
}

describe("Migration #382 (20261210070000_perf_core_indexes_and_trgm) SQL & PG16 tuning contract", () => {
  const migration382Sql = readFileSync(MIGRATION_382_PATH, "utf8");
  const statements = splitSqlStatements(migration382Sql);
  const schemaModels = parseSchemaModels(readFileSync(SCHEMA_PATH, "utf8"));
  const allMigrationDirs = readdirSync(MIGRATIONS_DIR)
    .filter((name) => statSync(join(MIGRATIONS_DIR, name)).isDirectory())
    .sort();
  const priorMigrationDirs = allMigrationDirs.filter((dir) => dir < MIGRATION_382_NAME);

  it("enforces transactional DDL invariants (zero CONCURRENTLY, zero schema/trigger/closure mutations)", () => {
    expect(migration382Sql).toMatch(/^BEGIN;/mu);
    expect(migration382Sql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(migration382Sql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(migration382Sql).not.toMatch(/\bCREATE\s+UNIQUE\s+INDEX\b/iu);
    expect(migration382Sql).not.toMatch(/\b(?:ALTER|DROP)\s+TABLE\b/iu);
    expect(migration382Sql).not.toMatch(/\b(?:CREATE|ALTER|DROP)\s+(?:TRIGGER|FUNCTION)\b/iu);
    expect(migration382Sql).not.toMatch(/\b(?:INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM|TRUNCATE)\b/iu);
    expect(migration382Sql).toContain("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;");
  });

  it("validates every created index identifier (<= 63 bytes, unique, exact schema.prisma tables & columns)", () => {
    const createStatements = statements.filter((stmt) => /^CREATE\s+INDEX\b/iu.test(stmt));
    expect(createStatements).toHaveLength(92);

    const seenNames = new Set<string>();
    const priorReplay = replayMigrations(priorMigrationDirs);

    for (const stmt of createStatements) {
      const m =
        /^CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"\s+ON\s+public\."([^"]+)"\s*(?:USING\s+(GIN)\s*)?\(([\s\S]+?)\)(?:\s+WHERE\s+([\s\S]+))?$/iu.exec(
          stmt
        );
      expect(m).not.toBeNull();
      const [, indexName, tableName, usingMethod, colsRaw] = m!;
      expect(Buffer.byteLength(indexName, "utf8")).toBeLessThanOrEqual(63);
      expect(seenNames.has(indexName)).toBe(false);
      expect(priorReplay.activeIndexes.has(indexName)).toBe(false);
      seenNames.add(indexName);

      const modelFields = schemaModels.get(tableName);
      expect(modelFields).toBeDefined();

      // Verify every quoted column referenced in the index key exists on the Prisma model
      const keyCols = splitTopLevelCommas(colsRaw);
      for (const spec of keyCols) {
        const quotedRefs = [...spec.matchAll(/"([a-zA-Z0-9_]+)"/gu)].map((r) => r[1]);
        expect(quotedRefs.length).toBeGreaterThan(0);
        for (const colName of quotedRefs) {
          expect(modelFields!.has(colName)).toBe(true);
        }
      }

      if (usingMethod?.toUpperCase() === "GIN") {
        expect(colsRaw).toMatch(/public\.gin_trgm_ops/u);
      }
    }
  });

  it("achieves 104/104 leading-index coverage for jg_file_business_binding_columns()", () => {
    const postReplay = replayMigrations(allMigrationDirs);
    expect(postReplay.activeBindings).toHaveLength(104);

    const byTable = new Map<string, ParsedIndex[]>();
    for (const idx of postReplay.activeIndexes.values()) {
      const list = byTable.get(idx.table) ?? [];
      list.push(idx);
      byTable.set(idx.table, list);
    }

    const uncovered: string[] = [];
    for (const binding of postReplay.activeBindings) {
      const tableIndexes = byTable.get(binding.table) ?? [];
      const hasLeadingIndex = tableIndexes.some((idx) => {
        if (idx.method !== "btree") return false;
        const first = idx.cols[0];
        if (!first || first.isExpr || first.col !== binding.column) return false;
        if (!idx.where) return true;
        const normalizedWhere = idx.where.replace(/[()]/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
        return (
          normalizedWhere === `"${binding.column.toLowerCase()}" is not null` ||
          normalizedWhere === `${binding.column.toLowerCase()} is not null`
        );
      });
      if (!hasLeadingIndex) {
        uncovered.push(`${binding.table}.${binding.column}`);
      }
    }

    expect(uncovered).toEqual([]);
  });

  it("drops ONLY verified non-unique, non-constraint-backed, strictly shadowed redundant indexes", () => {
    const dropStatements = statements.filter((stmt) => /^DROP\s+INDEX\b/iu.test(stmt));
    expect(dropStatements).toHaveLength(32);

    const priorReplay = replayMigrations(priorMigrationDirs);
    const postReplay = replayMigrations(allMigrationDirs);

    const postByTable = new Map<string, ParsedIndex[]>();
    for (const idx of postReplay.activeIndexes.values()) {
      const list = postByTable.get(idx.table) ?? [];
      list.push(idx);
      postByTable.set(idx.table, list);
    }

    for (const stmt of dropStatements) {
      const m = /^DROP\s+INDEX\s+IF\s+EXISTS\s+public\."([^"]+)"$/iu.exec(stmt);
      expect(m).not.toBeNull();
      const indexName = m![1];

      const priorIdx = priorReplay.activeIndexes.get(indexName);
      expect(priorIdx).toBeDefined();
      expect(priorIdx!.unique).toBe(false);
      expect(priorIdx!.isConstraint).toBe(false);
      expect(priorIdx!.where).toBeNull();

      // Confirm at least one retained full non-partial B-tree index still shadows every dropped index
      const remainingOnTable = postByTable.get(priorIdx!.table) ?? [];
      const shadowed = remainingOnTable.some((keeper) => {
        if (keeper.method !== "btree" || keeper.where !== null) return false;
        if (keeper.cols.length < priorIdx!.cols.length) return false;
        return priorIdx!.cols.every(
          (col, pos) =>
            !keeper.cols[pos].isExpr &&
            keeper.cols[pos].col === col.col &&
            keeper.cols[pos].dir === col.dir
        );
      });
      expect(shadowed).toBe(true);
    }
  });

  it("commits reconciled single-host PG16 tuning and runtime-role timeout templates", () => {
    expect(existsSync(PG_TUNING_TEMPLATE_PATH)).toBe(true);
    expect(existsSync(PG_TIMEOUT_TEMPLATE_PATH)).toBe(true);

    const tuningConf = readFileSync(PG_TUNING_TEMPLATE_PATH, "utf8");
    expect(tuningConf).toContain("shared_buffers = 512MB");
    expect(tuningConf).toContain("effective_cache_size = 2GB");
    expect(tuningConf).toContain("work_mem = 6MB");
    expect(tuningConf).toContain("random_page_cost = 1.1");
    expect(tuningConf).toContain("effective_io_concurrency = 200");
    expect(tuningConf).toContain("jit = off");
    expect(tuningConf).toContain("wal_compression = lz4");
    expect(tuningConf).toContain("max_connections = 60");
    expect(tuningConf).toContain("autovacuum_vacuum_threshold = 20");
    expect(tuningConf).toContain("autovacuum_vacuum_scale_factor = 0.05");
    expect(tuningConf).toContain("autovacuum_analyze_scale_factor = 0.02");
    expect(tuningConf).toContain("idle_in_transaction_session_timeout = '30s'");
    expect(tuningConf).toContain("shared_preload_libraries = 'pg_stat_statements'");
    expect(tuningConf).toContain("log_min_duration_statement = 200");
    expect(tuningConf).toContain("connection_limit=12");

    const timeoutSql = readFileSync(PG_TIMEOUT_TEMPLATE_PATH, "utf8");
    expect(timeoutSql).toContain("CREATE EXTENSION IF NOT EXISTS pg_stat_statements;");
    expect(timeoutSql).toContain("ALTER ROLE jiangkong_runtime SET statement_timeout = '30s';");
    expect(timeoutSql).toContain("ALTER ROLE jiangkong_runtime SET lock_timeout = '10s';");
    expect(timeoutSql).not.toMatch(/ALTER\s+ROLE\s+jiangkong\s+SET\s+(?:statement|lock)_timeout/iu);
  });
});
