-- 恢复员工暂支备用金 / 借款：
-- 1. 允许 loan 类型免填「使用单位」（reimbursement / incidental_expense 继续由 CHECK 约束强制必填）；
-- 2. 为借款单增加放款渠道（public_cash / company）及财务主管/综合部主管留痕改渠道字段；
-- 3. 无项目借款账户增加通用归属 scopeKey = 'general'（兼容既有 company:* 历史账户）；
-- 4. 放款、退还余款与退还冲销直接关联 RegisteredFundAccount 与 FundAccountBalanceRegistration；
-- 5. 扩展 FundAccountBalanceRegistration 允许的追加式已确认 kind，不改动既有付款/退款/互转触发器。

BEGIN;

SELECT pg_advisory_xact_lock(190731, 366);

-- 1. ExpenseClaim：放宽 loan 类型 companyEntityId 可空，并增加放款渠道及留痕变更字段
ALTER TABLE public."ExpenseClaim"
  ALTER COLUMN "companyEntityId" DROP NOT NULL,
  ALTER COLUMN "companyEntityNameSnapshot" DROP NOT NULL,
  ADD COLUMN "loanFundingChannel" TEXT,
  ADD COLUMN "loanFundingChannelAdjustmentReason" TEXT,
  ADD COLUMN "loanFundingChannelAdjustedAt" TIMESTAMP(3),
  ADD COLUMN "loanFundingChannelAdjustedByUserId" TEXT,
  ADD COLUMN "loanFundingChannelAdjustedByRoleKey" TEXT;

ALTER TABLE public."ExpenseClaim"
  ADD CONSTRAINT "ExpenseClaim_company_entity_required_check" CHECK (
    (
      "claimType" = 'loan'
      AND (
        ("companyEntityId" IS NULL AND "companyEntityNameSnapshot" IS NULL)
        OR ("companyEntityId" IS NOT NULL AND "companyEntityNameSnapshot" IS NOT NULL AND btrim("companyEntityNameSnapshot") <> '')
      )
    )
    OR (
      "claimType" <> 'loan'
      AND "companyEntityId" IS NOT NULL
      AND "companyEntityNameSnapshot" IS NOT NULL
      AND btrim("companyEntityNameSnapshot") <> ''
    )
  ),
  ADD CONSTRAINT "ExpenseClaim_loan_funding_channel_check" CHECK (
    (
      "claimType" <> 'loan'
      AND "loanFundingChannel" IS NULL
      AND "loanFundingChannelAdjustmentReason" IS NULL
      AND "loanFundingChannelAdjustedAt" IS NULL
      AND "loanFundingChannelAdjustedByUserId" IS NULL
      AND "loanFundingChannelAdjustedByRoleKey" IS NULL
    )
    OR (
      "claimType" = 'loan'
      AND ("loanFundingChannel" IS NULL OR "loanFundingChannel" IN ('public_cash', 'company'))
      AND (
        (
          "loanFundingChannelAdjustedAt" IS NULL
          AND "loanFundingChannelAdjustedByUserId" IS NULL
          AND "loanFundingChannelAdjustedByRoleKey" IS NULL
          AND "loanFundingChannelAdjustmentReason" IS NULL
        )
        OR (
          "loanFundingChannel" IS NOT NULL
          AND "loanFundingChannelAdjustedAt" IS NOT NULL
          AND "loanFundingChannelAdjustedByUserId" IS NOT NULL
          AND "loanFundingChannelAdjustedByRoleKey" IN ('finance_director', 'comprehensive_director')
          AND "loanFundingChannelAdjustmentReason" IS NOT NULL
          AND btrim("loanFundingChannelAdjustmentReason") <> ''
        )
      )
    )
  ),
  ADD CONSTRAINT "ExpenseClaim_loanFundingChannelAdjustedByUserId_fkey"
    FOREIGN KEY ("loanFundingChannelAdjustedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT;

CREATE INDEX "ExpenseClaim_loanFundingChannel_status_idx"
  ON public."ExpenseClaim"("loanFundingChannel", "status");

-- 2. EmployeeProjectLoanAccount：允许无项目通用暂支账户（scopeKey = 'general'）与项目暂支账户不绑定固定公司
ALTER TABLE public."EmployeeProjectLoanAccount"
  ALTER COLUMN "companyEntityId" DROP NOT NULL,
  DROP CONSTRAINT "EmployeeProjectLoanAccount_scope_key_check",
  ADD CONSTRAINT "EmployeeProjectLoanAccount_scope_key_check" CHECK (
    ("projectId" IS NOT NULL AND "scopeKey" = 'project:' || "projectId")
    OR ("projectId" IS NULL AND "companyEntityId" IS NULL AND "scopeKey" = 'general')
    OR ("projectId" IS NULL AND "companyEntityId" IS NOT NULL AND "scopeKey" = 'company:' || "companyEntityId")
  );

-- 3. EmployeeProjectLoanEntry：放款、退还、冲销记录关联实际资金渠道、资金账户与余额版本快照
ALTER TABLE public."EmployeeProjectLoanEntry"
  ADD COLUMN "fundingChannel" TEXT,
  ADD COLUMN "fundAccountId" TEXT,
  ADD COLUMN "fundRegistrationId" TEXT;

ALTER TABLE public."EmployeeProjectLoanEntry"
  ADD CONSTRAINT "EmployeeProjectLoanEntry_funding_channel_check" CHECK (
    ("fundingChannel" IS NULL AND "fundAccountId" IS NULL AND "fundRegistrationId" IS NULL)
    OR (
      "entryType" IN ('disbursement', 'repayment', 'reversal')
      AND "fundingChannel" IN ('public_cash', 'company')
      AND "fundAccountId" IS NOT NULL
      AND "fundRegistrationId" IS NOT NULL
    )
  ),
  ADD CONSTRAINT "EmployeeProjectLoanEntry_fundAccountId_fkey"
    FOREIGN KEY ("fundAccountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  ADD CONSTRAINT "EmployeeProjectLoanEntry_fundRegistrationId_fkey"
    FOREIGN KEY ("fundRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT;

CREATE INDEX "EmployeeProjectLoanEntry_fundAccountId_idx"
  ON public."EmployeeProjectLoanEntry"("fundAccountId");

CREATE UNIQUE INDEX "EmployeeProjectLoanEntry_fundRegistrationId_unique"
  ON public."EmployeeProjectLoanEntry"("fundRegistrationId")
  WHERE "fundRegistrationId" IS NOT NULL;

-- 4. EmployeeLoanRepayment：一步收款登记与冲销关联实际资金账户与余额版本快照
ALTER TABLE public."EmployeeLoanRepayment"
  ADD COLUMN "fundingChannel" TEXT,
  ADD COLUMN "fundAccountId" TEXT,
  ADD COLUMN "fundRegistrationId" TEXT,
  ADD COLUMN "reversalFundRegistrationId" TEXT;

ALTER TABLE public."EmployeeLoanRepayment"
  ADD CONSTRAINT "EmployeeLoanRepayment_funding_tuple_check" CHECK (
    (
      "fundingChannel" IS NULL
      AND "fundAccountId" IS NULL
      AND "fundRegistrationId" IS NULL
      AND "reversalFundRegistrationId" IS NULL
    )
    OR (
      "fundingChannel" IN ('public_cash', 'company')
      AND "fundAccountId" IS NOT NULL
      AND "fundRegistrationId" IS NOT NULL
      AND (
        ("status" <> 'reversed' AND "reversalFundRegistrationId" IS NULL)
        OR ("status" = 'reversed' AND "reversalFundRegistrationId" IS NOT NULL)
      )
    )
  ),
  ADD CONSTRAINT "EmployeeLoanRepayment_fundAccountId_fkey"
    FOREIGN KEY ("fundAccountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  ADD CONSTRAINT "EmployeeLoanRepayment_fundRegistrationId_fkey"
    FOREIGN KEY ("fundRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  ADD CONSTRAINT "EmployeeLoanRepayment_reversalFundRegistrationId_fkey"
    FOREIGN KEY ("reversalFundRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT;

CREATE INDEX "EmployeeLoanRepayment_fundAccountId_idx"
  ON public."EmployeeLoanRepayment"("fundAccountId");

CREATE UNIQUE INDEX "EmployeeLoanRepayment_fundRegistrationId_unique"
  ON public."EmployeeLoanRepayment"("fundRegistrationId")
  WHERE "fundRegistrationId" IS NOT NULL;

CREATE UNIQUE INDEX "EmployeeLoanRepayment_reversalFundRegistrationId_unique"
  ON public."EmployeeLoanRepayment"("reversalFundRegistrationId")
  WHERE "reversalFundRegistrationId" IS NOT NULL;

-- 5. FundAccountBalanceRegistration：新增三种追加式已确认暂支资金变动 kind
ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    ("kind" = 'opening' AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" = 1 AND "previousRegistrationId" IS NULL AND "status" = 'confirmed')
    OR ("kind" = 'correction' AND "transferId" IS NULL AND "approvalInstanceId" IS NOT NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn'))
    OR ("kind" = 'transfer' AND "transferId" IS NOT NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
    OR (
      "kind" IN (
        'advance_receipt',
        'principal_return',
        'operational_payment',
        'payment_refund',
        'payment_correction',
        'employee_loan_disbursement',
        'employee_loan_repayment',
        'employee_loan_repayment_reversal'
      )
      AND "transferId" IS NULL
      AND "approvalInstanceId" IS NULL
      AND "version" > 1
      AND "previousRegistrationId" IS NOT NULL
      AND "status" = 'confirmed'
      AND "balanceYuan" IS NOT NULL
    )
  );

COMMIT;
