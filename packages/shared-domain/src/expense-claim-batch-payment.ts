export const MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE = 2;
export const MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE = 50;

export interface ExpensePayeeIdentityInput {
  applicantUserId?: string | null;
  applicantNameSnapshot?: string | null;
  payeeNameSnapshot?: string | null;
  payeeAccountNameSnapshot?: string | null;
}

export interface ExpensePayeeNameInput {
  payeeNameSnapshot?: string | null;
  payeeAccountNameSnapshot?: string | null;
  applicantNameSnapshot?: string | null;
}

/**
 * 统一解析费用单（报销/借款/零星费用/综合采购付款）的有效收款方展示名称：
 * 优先级：payeeNameSnapshot -> payeeAccountNameSnapshot -> applicantNameSnapshot。
 * 与 computeExpensePayeeIdentity 保持完全一致的回退口径，同时保留原始中文标点用于展示与打印。
 */
export function resolveExpensePayeeName(
  claim: ExpensePayeeNameInput | null | undefined
): string | null {
  if (!claim) return null;
  const payeeName = typeof claim.payeeNameSnapshot === "string" ? claim.payeeNameSnapshot.trim() : "";
  if (payeeName) return payeeName;
  const accountName = typeof claim.payeeAccountNameSnapshot === "string" ? claim.payeeAccountNameSnapshot.trim() : "";
  if (accountName) return accountName;
  const applicantName = typeof claim.applicantNameSnapshot === "string" ? claim.applicantNameSnapshot.trim() : "";
  if (applicantName) return applicantName;
  return null;
}

export interface ExpenseBatchPayeeClaimInput extends ExpensePayeeIdentityInput {
  id?: string;
  code?: string;
  applicantPhoneSnapshot?: string | null;
  payeeBankNameSnapshot?: string | null;
  payeeBankAccountSnapshot?: string | null;
}

export interface ExpensePayeeIdentity {
  payeeIdentityKey: string;
  effectivePayeeName: string;
}

export type BatchPayeeCompatibilityErrorCode =
  | "BATCH_SIZE"
  | "MISSING_PAYEE_NAME"
  | "PAYEE_MISMATCH"
  | "ACCOUNT_CONFLICT"
  | "ACCOUNT_NAME_CONFLICT"
  | "EXTERNAL_IDENTITY_CONFLICT";

export type BatchPayeeCompatibilityResult =
  | {
      ok: true;
      payeeIdentityKey: string;
      effectivePayeeName: string;
      matchedAccountName: string | null;
      matchedBankName: string | null;
      matchedBankAccount: string | null;
      missingBankAccountCount: number;
    }
  | {
      ok: false;
      code: BatchPayeeCompatibilityErrorCode;
      reason: string;
    };

export function normName(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

export function normAcct(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").trim().replace(/[\s-]+/gu, "").toUpperCase();
}

export function normPhone(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").trim().replace(/[\s-]+/gu, "");
}

export function computeExpensePayeeIdentity(
  claim: ExpensePayeeIdentityInput
): ExpensePayeeIdentity {
  const applicantName = normName(claim.applicantNameSnapshot);
  const payeeName = normName(claim.payeeNameSnapshot);
  const accountName = normName(claim.payeeAccountNameSnapshot);
  const effectivePayeeName = payeeName || accountName || applicantName;

  const isCustomPayee =
    (payeeName.length > 0 && payeeName !== applicantName) ||
    (accountName.length > 0 && accountName !== applicantName);

  if (isCustomPayee) {
    return {
      payeeIdentityKey: `custom:${effectivePayeeName}`,
      effectivePayeeName
    };
  }

  const applicantUserId =
    typeof claim.applicantUserId === "string"
      ? claim.applicantUserId.trim()
      : "";
  if (applicantUserId) {
    return {
      payeeIdentityKey: `user:${applicantUserId}`,
      effectivePayeeName
    };
  }

  return {
    payeeIdentityKey: `external:${effectivePayeeName}`,
    effectivePayeeName
  };
}

export function validateBatchPayeeCompatibility(
  claims: readonly ExpenseBatchPayeeClaimInput[]
): BatchPayeeCompatibilityResult {
  if (claims.length < MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
    return {
      ok: false,
      code: "BATCH_SIZE",
      reason: `合并实付至少需要选择 ${MIN_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单`
    };
  }
  if (claims.length > MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE) {
    return {
      ok: false,
      code: "BATCH_SIZE",
      reason: `单次合并实付最多支持 ${MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE} 张报销单`
    };
  }

  const identities = claims.map((claim) => computeExpensePayeeIdentity(claim));
  const firstIdentity = identities[0]!;
  if (!firstIdentity.effectivePayeeName) {
    return {
      ok: false,
      code: "MISSING_PAYEE_NAME",
      reason: "所选报销单缺少有效的收款人姓名，不能合并实付"
    };
  }

  for (let i = 1; i < identities.length; i += 1) {
    const current = identities[i]!;
    if (!current.effectivePayeeName) {
      return {
        ok: false,
        code: "MISSING_PAYEE_NAME",
        reason: "所选报销单缺少有效的收款人姓名，不能合并实付"
      };
    }
    if (current.payeeIdentityKey !== firstIdentity.payeeIdentityKey) {
      return {
        ok: false,
        code: "PAYEE_MISMATCH",
        reason: "仅支持同一收款人名下的报销单合并实付"
      };
    }
  }

  const distinctAccounts = new Set<string>();
  let matchedBankAccount: string | null = null;
  let missingBankAccountCount = 0;
  for (const claim of claims) {
    const acct = normAcct(claim.payeeBankAccountSnapshot);
    if (!acct) {
      missingBankAccountCount += 1;
    } else {
      distinctAccounts.add(acct);
      if (matchedBankAccount === null) {
        matchedBankAccount = normName(claim.payeeBankAccountSnapshot) || acct;
      }
    }
  }
  if (distinctAccounts.size > 1) {
    return {
      ok: false,
      code: "ACCOUNT_CONFLICT",
      reason: "所选报销单收款账号不一致，不能合并实付"
    };
  }

  const distinctAccountNames = new Set<string>();
  let matchedAccountName: string | null = null;
  for (const claim of claims) {
    const acctName = normName(claim.payeeAccountNameSnapshot);
    if (acctName) {
      distinctAccountNames.add(acctName);
      if (matchedAccountName === null) {
        matchedAccountName = acctName;
      }
    }
  }
  if (distinctAccountNames.size > 1) {
    return {
      ok: false,
      code: "ACCOUNT_NAME_CONFLICT",
      reason: "所选报销单收款户名不一致，不能合并实付"
    };
  }

  if (firstIdentity.payeeIdentityKey.startsWith("external:")) {
    const phones = claims.map((claim) => normPhone(claim.applicantPhoneSnapshot));
    const distinctNonEmptyPhones = new Set(phones.filter((p) => p.length > 0));
    if (distinctNonEmptyPhones.size > 1) {
      return {
        ok: false,
        code: "EXTERNAL_IDENTITY_CONFLICT",
        reason: "无账号收款人联系电话不一致，不能合并实付"
      };
    }
    const allHaveIdenticalNonEmptyPhone =
      distinctNonEmptyPhones.size === 1 && phones.every((p) => p.length > 0);
    const allHaveIdenticalNonEmptyAccount =
      distinctAccounts.size === 1 && missingBankAccountCount === 0;
    if (!allHaveIdenticalNonEmptyPhone && !allHaveIdenticalNonEmptyAccount) {
      return {
        ok: false,
        code: "EXTERNAL_IDENTITY_CONFLICT",
        reason: "无账号收款人必须全部具备一致的联系电话或一致的收款账号，才能合并实付"
      };
    }
  }

  let matchedBankName: string | null = null;
  for (const claim of claims) {
    const bankName = normName(claim.payeeBankNameSnapshot);
    if (bankName) {
      matchedBankName = bankName;
      break;
    }
  }

  return {
    ok: true,
    payeeIdentityKey: firstIdentity.payeeIdentityKey,
    effectivePayeeName: firstIdentity.effectivePayeeName,
    matchedAccountName,
    matchedBankName,
    matchedBankAccount,
    missingBankAccountCount
  };
}
