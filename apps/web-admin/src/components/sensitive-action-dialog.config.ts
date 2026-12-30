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
  reasonMinLength?: number;
  reasonMaxLength?: number;
}

export interface SensitiveActionFieldErrors {
  reason: string;
  password: string;
  summary: string;
}

export function sensitiveActionValidationErrors(
  values: SensitiveActionConfirmationValues
): SensitiveActionFieldErrors {
  const trimmedReason = values.reason.trim();
  let reason = "";
  if (values.requireReason) {
    if (!trimmedReason) {
      reason = "请填写操作原因";
    } else if (
      typeof values.reasonMinLength === "number" &&
      values.reasonMinLength > 0 &&
      trimmedReason.length < values.reasonMinLength
    ) {
      reason = `操作原因至少需要 ${values.reasonMinLength} 个字`;
    } else if (
      typeof values.reasonMaxLength === "number" &&
      values.reasonMaxLength > 0 &&
      trimmedReason.length > values.reasonMaxLength
    ) {
      reason = `操作原因不能超过 ${values.reasonMaxLength} 个字`;
    }
  }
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
