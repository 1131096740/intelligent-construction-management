export interface SensitiveActionFact {
  label: string;
  value: string;
  emphasis?: boolean;
}

export interface SensitiveActionConfirmationValues {
  requireReason: boolean;
  reason: string;
  requirePassword: boolean;
  password: string;
}

export interface SensitiveActionFieldErrors {
  reason: string;
  password: string;
  summary: string;
}

export function sensitiveActionValidationErrors(
  values: SensitiveActionConfirmationValues
): SensitiveActionFieldErrors {
  const reason = values.requireReason && !values.reason.trim() ? "请填写操作原因" : "";
  const password = values.requirePassword && !values.password.trim() ? "请输入当前登录密码" : "";
  return {
    reason,
    password,
    summary: reason || password
  };
}

export function sensitiveActionConfirmationError(values: SensitiveActionConfirmationValues) {
  return sensitiveActionValidationErrors(values).summary;
}
