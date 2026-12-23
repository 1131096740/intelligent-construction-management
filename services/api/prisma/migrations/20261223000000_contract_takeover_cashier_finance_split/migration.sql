-- Migration #416: Historical contract takeover cashier/finance-director split
-- Backward-compatible: adds nullable tracking columns, retains legacy 'pending_finance'
-- in ContractTakeover_status_check for safe rollback, and migrates in-flight rows smoothly.

BEGIN;

ALTER TABLE "ContractTakeover"
  ADD COLUMN IF NOT EXISTS "cashierFilledByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "cashierFilledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cashierNote" TEXT,
  ADD COLUMN IF NOT EXISTS "financeReviewNote" TEXT;

ALTER TABLE "ContractTakeover"
  DROP CONSTRAINT IF EXISTS "ContractTakeover_status_check",
  ADD CONSTRAINT "ContractTakeover_status_check"
  CHECK (
    "takeoverStatus" IN (
      'draft',
      'pending_cashier',
      'pending_finance_review',
      'pending_review',
      'pending_finance',
      'confirmed',
      'needs_supplement',
      'voided',
      'abandoned'
    )
  ) NOT VALID;

-- Smoothly migrate any in-flight 'pending_finance' rows:
-- - If finance had not yet confirmed opening balance -> pending_cashier (cashier enters opening paid/received)
-- - If finance had already confirmed opening balance -> pending_review (ready for contract director)
UPDATE "ContractTakeover"
SET "takeoverStatus" = 'pending_cashier'
WHERE "takeoverStatus" = 'pending_finance'
  AND "historicalBalanceConfirmedAt" IS NULL;

UPDATE "ContractTakeover"
SET "takeoverStatus" = 'pending_review'
WHERE "takeoverStatus" = 'pending_finance'
  AND "historicalBalanceConfirmedAt" IS NOT NULL;

COMMIT;
