export type PaymentExecutionAccountKind = "company" | "public_cash";

export type PaymentExecutionActorMode =
  | "cashier"
  | "director_proxy"
  | "public_cash_custodian"
  | "forbidden";

export interface PaymentExecutionActorLike {
  globalRoleKeys?: readonly string[] | null;
  roleKeys?: readonly string[] | null;
}

export interface FundAccountGateSubject {
  kind: PaymentExecutionAccountKind;
  companyEntityId?: string | null;
  isPublicCashCustodian?: boolean;
}

export const DIRECTOR_PROXY_REASON_MIN_LENGTH = 2;
export const DIRECTOR_PROXY_REASON_MAX_LENGTH = 500;

export const DIRECTOR_PROXY_WARNING_MESSAGE =
  "当前为财务主管代出纳办理对公实付，请填写代办原因并输入本人登录密码确认";

export const DIRECTOR_PROXY_SUBMIT_LABEL = "代出纳登记实付";

export function resolveEffectiveRoleKeys(
  user?: PaymentExecutionActorLike | null
): readonly string[] {
  if (!user) return [];
  if (user.globalRoleKeys && user.globalRoleKeys.length > 0) {
    return user.globalRoleKeys;
  }
  return user.roleKeys ?? [];
}

export function isFinanceCashier(roles: readonly string[]): boolean {
  return roles.includes("finance_staff");
}

export function isFinanceDirectorOnly(roles: readonly string[]): boolean {
  return roles.includes("finance_director") && !roles.includes("finance_staff");
}

export function isFinanceAccountantOnly(roles: readonly string[]): boolean {
  return (
    roles.includes("finance_accountant") &&
    !roles.includes("finance_staff") &&
    !roles.includes("finance_director") &&
    !roles.includes("comprehensive_director")
  );
}

export function canActorExecuteCompanyAccount(roles: readonly string[]): boolean {
  return roles.includes("finance_staff") || roles.includes("finance_director");
}

export function canActorExecutePublicCashAccount(
  roles: readonly string[],
  isPublicCashCustodian: boolean | undefined
): boolean {
  return roles.includes("comprehensive_director") && isPublicCashCustodian === true;
}

export function canExecuteFundAccount(
  account: FundAccountGateSubject,
  roles: readonly string[],
  options?: {
    backendAllowsPublicCash?: boolean;
    backendAllowsCompany?: boolean;
  }
): boolean {
  if (account.kind === "public_cash") {
    if (!roles.includes("comprehensive_director")) {
      return false;
    }
    if (account.isPublicCashCustodian === false) {
      return false;
    }
    if (options?.backendAllowsPublicCash === false) {
      return false;
    }
    return account.isPublicCashCustodian === true || options?.backendAllowsPublicCash === true;
  }

  if (!canActorExecuteCompanyAccount(roles)) {
    return false;
  }
  if (options?.backendAllowsCompany === false) {
    return false;
  }
  if (account.companyEntityId !== undefined && !account.companyEntityId) {
    return false;
  }
  return true;
}

export function resolvePaymentExecutionMode(
  accountKind: PaymentExecutionAccountKind | null | undefined,
  roles: readonly string[],
  options?: { isPublicCashCustodian?: boolean }
): PaymentExecutionActorMode {
  if (!accountKind) return "forbidden";
  if (accountKind === "public_cash") {
    if (!roles.includes("comprehensive_director")) {
      return "forbidden";
    }
    return options?.isPublicCashCustodian === false
      ? "forbidden"
      : "public_cash_custodian";
  }
  if (roles.includes("finance_staff")) return "cashier";
  if (roles.includes("finance_director")) return "director_proxy";
  return "forbidden";
}

export function requiresDirectorProxyReason(
  accountKind: PaymentExecutionAccountKind | null | undefined,
  roles: readonly string[]
): boolean {
  return accountKind === "company" && isFinanceDirectorOnly(roles);
}

export function validateDirectorProxyReason(
  reason: string | null | undefined,
  required: boolean
): string | null {
  if (!required) return null;
  const trimmed = (reason ?? "").trim();
  if (
    trimmed.length < DIRECTOR_PROXY_REASON_MIN_LENGTH ||
    trimmed.length > DIRECTOR_PROXY_REASON_MAX_LENGTH
  ) {
    return "财务主管代出纳办理对公实付必须填写代办原因（2-500字）";
  }
  return null;
}

export function normalizeDirectorProxyReason(
  reason: string | null | undefined,
  required: boolean
): string | undefined {
  if (!required) return undefined;
  const trimmed = (reason ?? "").trim();
  return trimmed || undefined;
}

export function resolvePaymentSubmitLabel(
  defaultLabel: string,
  isDirectorProxy: boolean,
  proxyLabel = DIRECTOR_PROXY_SUBMIT_LABEL
): string {
  return isDirectorProxy ? proxyLabel : defaultLabel;
}
