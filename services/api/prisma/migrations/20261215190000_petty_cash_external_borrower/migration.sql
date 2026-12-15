-- Migration #401: Support non-system personnel (external_person / no-account borrowers)
-- on petty cash (EmployeeProjectLoanAccount and OfflinePaidBackfillRecord).
--
-- 1. EmployeeProjectLoanAccount:
--    - Make userId nullable and introduce borrowerKind ('system_user' | 'external_person'),
--      borrowerKey ('user:<userId>' | 'external:<normalizedName>'),
--      borrowerNameSnapshot, and borrowerPhoneSnapshot.
--    - Backfill existing rows from User.name as system_user.
--    - Replace unique constraint (userId, scopeKey) with unique index (borrowerKey, scopeKey),
--      retain lookup indexes on (userId, scopeKey), and add (borrowerKind, borrowerKey).
--    - Add EmployeeProjectLoanAccount_borrower_identity_check.
-- 2. OfflinePaidBackfillRecord:
--    - Add loanBorrowerNameSnapshot and loanBorrowerPhoneSnapshot.
--    - Update OfflinePaidBackfillRecord_loan_tuple_check so businessType = 'employee_loan'
--      allows either a system user (loanBorrowerUserId IS NOT NULL) or an external borrower
--      (loanBorrowerUserId IS NULL with non-blank loanBorrowerNameSnapshot), while forbidding
--      blank-only snapshot strings and keeping non-employee_loan rows clean (NULL).
-- 3. ExpenseClaim:
--    - ExpenseClaim_applicant_identity_check (updated in migration #400) already allows
--      applicantUserId IS NULL for all claim types including 'loan' without requiring phone;
--      no additional ExpenseClaim DB constraint forbids external loan applicants.

BEGIN;

-- 1. EmployeeProjectLoanAccount: add borrower identity columns & backfill existing system users
ALTER TABLE public."EmployeeProjectLoanAccount"
  ADD COLUMN "borrowerKind" TEXT DEFAULT 'system_user',
  ADD COLUMN "borrowerKey" TEXT,
  ADD COLUMN "borrowerNameSnapshot" TEXT,
  ADD COLUMN "borrowerPhoneSnapshot" TEXT;

UPDATE public."EmployeeProjectLoanAccount" AS a
SET
  "borrowerKind" = 'system_user',
  "borrowerKey" = 'user:' || a."userId",
  "borrowerNameSnapshot" = COALESCE(
    (SELECT u."name" FROM public."User" AS u WHERE u."id" = a."userId"),
    ''
  );

ALTER TABLE public."EmployeeProjectLoanAccount"
  ALTER COLUMN "borrowerKind" SET DEFAULT 'system_user',
  ALTER COLUMN "borrowerKind" SET NOT NULL,
  ALTER COLUMN "borrowerKey" SET NOT NULL,
  ALTER COLUMN "userId" DROP NOT NULL;

ALTER TABLE public."EmployeeProjectLoanAccount"
  DROP CONSTRAINT IF EXISTS "EmployeeProjectLoanAccount_userId_scopeKey_key";

DROP INDEX IF EXISTS public."EmployeeProjectLoanAccount_userId_scopeKey_key";

CREATE UNIQUE INDEX "EmployeeProjectLoanAccount_borrowerKey_scopeKey_key"
  ON public."EmployeeProjectLoanAccount"("borrowerKey", "scopeKey");

CREATE INDEX "EmployeeProjectLoanAccount_userId_scopeKey_idx"
  ON public."EmployeeProjectLoanAccount"("userId", "scopeKey");

CREATE INDEX "EmployeeProjectLoanAccount_borrowerKind_borrowerKey_idx"
  ON public."EmployeeProjectLoanAccount"("borrowerKind", "borrowerKey");

ALTER TABLE public."EmployeeProjectLoanAccount"
  ADD CONSTRAINT "EmployeeProjectLoanAccount_borrower_identity_check" CHECK (
    (
      "borrowerKind" = 'system_user'
      AND "userId" IS NOT NULL
      AND "borrowerKey" = 'user:' || "userId"
    )
    OR (
      "borrowerKind" = 'external_person'
      AND "userId" IS NULL
      AND "borrowerKey" LIKE 'external:%'
      AND length("borrowerKey") > length('external:')
      AND btrim(substr("borrowerKey", length('external:') + 1)) <> ''
      AND "borrowerNameSnapshot" IS NOT NULL
      AND btrim("borrowerNameSnapshot") <> ''
      AND ("borrowerPhoneSnapshot" IS NULL OR btrim("borrowerPhoneSnapshot") <> '')
    )
  );

-- 2. OfflinePaidBackfillRecord: add external borrower snapshot columns & update loan tuple check
ALTER TABLE public."OfflinePaidBackfillRecord"
  ADD COLUMN "loanBorrowerNameSnapshot" TEXT,
  ADD COLUMN "loanBorrowerPhoneSnapshot" TEXT;

CREATE INDEX "OfflinePaidBackfillRecord_loanBorrowerNameSnapshot_idx"
  ON public."OfflinePaidBackfillRecord"("loanBorrowerNameSnapshot")
  WHERE "loanBorrowerNameSnapshot" IS NOT NULL;

ALTER TABLE public."OfflinePaidBackfillRecord"
  DROP CONSTRAINT IF EXISTS "OfflinePaidBackfillRecord_loan_tuple_check",
  ADD CONSTRAINT "OfflinePaidBackfillRecord_loan_tuple_check" CHECK (
    (
      "businessType" <> 'employee_loan'
      AND "loanBorrowerUserId" IS NULL
      AND "loanBorrowerNameSnapshot" IS NULL
      AND "loanBorrowerPhoneSnapshot" IS NULL
      AND "loanOffsetStatus" IS NULL
      AND "loanOffsetAmountCents" = 0
      AND "loanRepaidAmountCents" = 0
      AND "remainingLoanAmountCents" = 0
    ) OR (
      "businessType" = 'employee_loan'
      AND (
        (
          "loanBorrowerUserId" IS NOT NULL
          AND ("loanBorrowerNameSnapshot" IS NULL OR btrim("loanBorrowerNameSnapshot") <> '')
          AND ("loanBorrowerPhoneSnapshot" IS NULL OR btrim("loanBorrowerPhoneSnapshot") <> '')
        )
        OR (
          "loanBorrowerUserId" IS NULL
          AND "loanBorrowerNameSnapshot" IS NOT NULL
          AND btrim("loanBorrowerNameSnapshot") <> ''
          AND ("loanBorrowerPhoneSnapshot" IS NULL OR btrim("loanBorrowerPhoneSnapshot") <> '')
        )
      )
      AND "loanOffsetStatus" IN ('none', 'partial', 'full')
      AND "loanOffsetAmountCents" >= 0
      AND "loanRepaidAmountCents" >= 0
      AND "remainingLoanAmountCents" >= 0
      AND "loanOffsetAmountCents" + "loanRepaidAmountCents" + "remainingLoanAmountCents" = "paidAmountCents"
      AND (
        ("loanOffsetStatus" = 'none' AND "loanOffsetAmountCents" = 0 AND "loanRepaidAmountCents" = 0 AND "remainingLoanAmountCents" = "paidAmountCents")
        OR ("loanOffsetStatus" = 'full' AND "loanOffsetAmountCents" = "paidAmountCents" AND "loanRepaidAmountCents" = 0 AND "remainingLoanAmountCents" = 0)
        OR ("loanOffsetStatus" = 'partial' AND ("loanOffsetAmountCents" > 0 OR "loanRepaidAmountCents" > 0))
      )
    )
  );

COMMIT;
