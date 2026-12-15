export const EMPLOYEE_LOAN_BORROWER_KINDS = [
  "system_user",
  "external_person"
] as const;

export type EmployeeLoanBorrowerKind =
  (typeof EMPLOYEE_LOAN_BORROWER_KINDS)[number];

export interface EmployeeLoanBorrowerKeyInput {
  userId?: string | null;
  externalName?: string | null;
}

export interface EmployeeLoanBorrowerKeyResult {
  borrowerKind: EmployeeLoanBorrowerKind;
  borrowerKey: string;
  normalizedName?: string;
}

export interface ParsedEmployeeLoanBorrowerKey {
  borrowerKind: EmployeeLoanBorrowerKind;
  userId: string | null;
  normalizedName: string | null;
}

/**
 * Normalizes a free-text external petty-cash borrower name for canonical
 * `EmployeeProjectLoanAccount.borrowerKey` matching (`external:<normalizedName>`).
 * Mirrors `normalizeContributorName` and PostgreSQL:
 * `regexp_replace(btrim(replace(name, chr(12288), ' ')), '\s+', ' ', 'g')`.
 */
export function normalizeExternalLoanBorrowerName(
  name: string | null | undefined
): string {
  if (typeof name !== "string") return "";
  return name.replace(/\u3000/gu, " ").trim().replace(/\s+/gu, " ");
}

/**
 * Attempts to build a canonical petty-cash borrower identity key.
 * Returns `null` if neither a non-blank `userId` nor a non-blank `externalName` is provided.
 * When a non-blank `userId` is provided, it takes precedence as `"system_user"`.
 */
export function tryBuildEmployeeLoanBorrowerKey(
  input: EmployeeLoanBorrowerKeyInput
): EmployeeLoanBorrowerKeyResult | null {
  const trimmedUserId =
    typeof input.userId === "string" ? input.userId.trim() : "";
  if (trimmedUserId.length > 0) {
    return {
      borrowerKind: "system_user",
      borrowerKey: `user:${trimmedUserId}`
    };
  }

  const normalizedName = normalizeExternalLoanBorrowerName(input.externalName);
  if (normalizedName.length > 0) {
    return {
      borrowerKind: "external_person",
      borrowerKey: `external:${normalizedName}`,
      normalizedName
    };
  }

  return null;
}

/**
 * Builds a canonical petty-cash borrower identity key for `EmployeeProjectLoanAccount`.
 * Throws when neither a valid `userId` nor a non-blank `externalName` is present.
 */
export function buildEmployeeLoanBorrowerKey(
  input: EmployeeLoanBorrowerKeyInput
): EmployeeLoanBorrowerKeyResult {
  const result = tryBuildEmployeeLoanBorrowerKey(input);
  if (!result) {
    throw new Error(
      "借款人标识不完整：系统人员需提供 userId，非系统内人员需提供姓名"
    );
  }
  return result;
}

/**
 * Parses and validates a canonical `EmployeeProjectLoanAccount.borrowerKey`
 * (`user:<userId>` or `external:<normalizedName>`).
 */
export function parseEmployeeLoanBorrowerKey(
  borrowerKey: string
): ParsedEmployeeLoanBorrowerKey {
  if (typeof borrowerKey !== "string") {
    throw new Error("借款人归集键格式不正确");
  }
  if (borrowerKey.startsWith("user:")) {
    const rawUserId = borrowerKey.slice("user:".length);
    const trimmed = rawUserId.trim();
    if (!trimmed || trimmed !== rawUserId) {
      throw new Error("系统借款人归集键标识不能为空或包含首尾空白");
    }
    return {
      borrowerKind: "system_user",
      userId: trimmed,
      normalizedName: null
    };
  }
  if (borrowerKey.startsWith("external:")) {
    const rawName = borrowerKey.slice("external:".length);
    const normalized = normalizeExternalLoanBorrowerName(rawName);
    if (!normalized || normalized !== rawName) {
      throw new Error("非系统内借款人归集键姓名不能为空或未规范化");
    }
    return {
      borrowerKind: "external_person",
      userId: null,
      normalizedName: normalized
    };
  }
  throw new Error("借款人归集键前缀不受支持");
}
