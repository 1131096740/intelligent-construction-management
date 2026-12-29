import { readFileSync } from "node:fs";
import * as path from "node:path";

describe("POL-4 unsubmitted pristine draft deletion (#357/#358)", () => {
  const migrationsRoot = path.resolve(__dirname, "../../prisma/migrations");

  it("includes idempotent deputy_general_manager Position migration (#357)", () => {
    const sql = readFileSync(
      path.join(
        migrationsRoot,
        "20261207000000_deputy_general_manager_position/migration.sql"
      ),
      "utf8"
    );
    expect(sql).toContain("'deputy_general_manager'");
    expect(sql).toContain("ON CONFLICT (\"key\") DO NOTHING");
    expect(sql).toContain("'material_director'");
    expect(sql).toContain("物资部主管");
  });

  it("enforces SECURITY DEFINER, REVOKE FROM PUBLIC, AuditLog, and guard reset in migration #358", () => {
    const sql = readFileSync(
      path.join(
        migrationsRoot,
        "20261207010000_pol_unsubmitted_draft_deletion/migration.sql"
      ),
      "utf8"
    );
    for (const fn of [
      "jg_delete_unsubmitted_fund_execution_draft",
      "jg_delete_unsubmitted_clearing_event_draft",
      "jg_delete_unsubmitted_reserve_entry_draft",
      "jg_delete_unsubmitted_dispute_entry_draft"
    ]) {
      expect(sql).toContain(`CREATE FUNCTION public.${fn}(`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}(TEXT, TEXT, INTEGER) FROM PUBLIC;`);
    }
    expect(sql.match(/SECURITY DEFINER/gu)?.length).toBeGreaterThanOrEqual(4);
    expect(sql.match(/SET search_path = public, pg_temp/gu)?.length).toBeGreaterThanOrEqual(4);
    expect(sql.match(/INSERT INTO public\."AuditLog"/gu)?.length).toBe(4);
    expect(sql.match(/set_config\('app\.jg_pristine_draft_delete', '0', true\)/gu)?.length).toBeGreaterThanOrEqual(8);
  });
});
