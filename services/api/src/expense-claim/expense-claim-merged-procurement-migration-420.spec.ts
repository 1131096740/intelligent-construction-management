import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("Migration #420 static invariants (Decision C multi-reimbursement & close attachments)", () => {
  const migrationPath = join(
    __dirname,
    "../../prisma/migrations/20261224010000_procurement_multi_reimburse_and_close_attachments/migration.sql"
  );
  const sql = readFileSync(migrationPath, "utf8");

  it("runs inside a single transaction without CONCURRENTLY and uses <=63-byte identifiers", () => {
    const sqlNoComments = sql.replace(/--.*$/gm, "");
    expect(sqlNoComments).toContain("BEGIN;");
    expect(sqlNoComments).toContain("COMMIT;");
    expect(sqlNoComments).not.toMatch(/CONCURRENTLY/i);

    const identifiers = [...sql.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
    for (const ident of identifiers) {
      expect(Buffer.byteLength(ident, "utf8")).toBeLessThanOrEqual(63);
    }
  });

  it("drops old single-reimbursement unique indexes and creates per-claim partial unique indexes", () => {
    expect(sql).toContain('DROP INDEX IF EXISTS public."ExpenseClaimProcurementLink_active_gp_uniq"');
    expect(sql).toContain('DROP INDEX IF EXISTS public."ExpenseClaimProcurementLink_active_sp_uniq"');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_claim_active_gp_uniq"');
    expect(sql).toContain('ON public."ExpenseClaimProcurementLink"("expenseClaimId", "generalProcurementId")');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_claim_active_sp_uniq"');
    expect(sql).toContain('ON public."ExpenseClaimProcurementLink"("expenseClaimId", "spotProcurementId")');
  });

  it("updates all 3 #388 triggers to allow mixed direct payment + multi-reimbursement while preserving safety invariants", () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public."guard_general_procurement_payment"()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public."jg_guard_expense_claim_procurement_link"()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public."jg_guard_spot_payment_claim_link_mutex"()');

    // Enforces max 20 links per claim and keeps ActualPurchaseBatch / SpotProcurementReceipt / SpotProcurementVersion guards
    expect(sql).toContain("active_link_count >= 20");
    expect(sql).toContain('FROM public."ActualPurchaseBatch"');
    expect(sql).toContain('FROM public."SpotProcurementReceipt"');
    expect(sql).toContain('FROM public."SpotProcurementVersion"');

    // Does NOT block non-batch direct payments on GP or SP
    expect(sql).not.toContain("该综合采购申请已存在有效对公付款单，不能发起员工垫付报销");
    expect(sql).not.toContain("该零星材料采购申请已存在有效对公付款申请，不能关联员工垫付报销");
    expect(sql).not.toContain("该综合采购申请已关联员工垫付报销，不能再发起对公直付");
    expect(sql).toContain('IF NEW."actualPurchaseBatchId" IS NULL THEN');
  });

  it("creates close attachment tables with least-privilege grants (no PUBLIC, no DELETE for runtime)", () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public."GeneralProcurementCloseAttachment"');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public."SpotProcurementCloseAttachment"');
    expect(sql).toContain('REVOKE ALL ON TABLE public."GeneralProcurementCloseAttachment" FROM PUBLIC');
    expect(sql).toContain('REVOKE ALL ON TABLE public."SpotProcurementCloseAttachment" FROM PUBLIC');
    expect(sql).toContain("GRANT SELECT, INSERT ON TABLE public.%I TO jiangkong_runtime");
    expect(sql).toContain('GRANT SELECT ON TABLE public."GeneralProcurementCloseAttachment" TO jiangkong_backup_reader');
    expect(sql).toContain('GRANT SELECT ON TABLE public."SpotProcurementCloseAttachment" TO jiangkong_backup_reader');
  });
});
