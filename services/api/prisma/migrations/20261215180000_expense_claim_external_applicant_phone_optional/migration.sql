-- Migration #400: Allow external (no-account) expense claim applicants without a phone number.
-- Aligns ExpenseClaim_applicant_identity_check with CreateExpenseClaimDto, ExpenseClaimService,
-- and the frontend form ("联系电话（选填）"), while still forbidding blank-only strings.

ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_applicant_identity_check",
  ADD CONSTRAINT "ExpenseClaim_applicant_identity_check" CHECK (
    ("applicantUserId" IS NOT NULL AND btrim("applicantNameSnapshot") <> '')
    OR (
      "applicantUserId" IS NULL
      AND btrim("applicantNameSnapshot") <> ''
      AND ("applicantPhoneSnapshot" IS NULL OR btrim("applicantPhoneSnapshot") <> '')
    )
  );
