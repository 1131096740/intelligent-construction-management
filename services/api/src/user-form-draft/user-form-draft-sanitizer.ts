import { BadRequestException } from "@nestjs/common";
import { USER_FORM_DRAFT_MAX_PAYLOAD_BYTES } from "./user-form-draft.constants";

const MAX_SANITIZE_DEPTH = 20;

const SENSITIVE_PASSWORD_KEY_PATTERNS: readonly RegExp[] = [
  /pass(?:word|wd)/i,
  /(?:^|[_-])pwd(?:$|[_-])/i,
  /[a-z0-9]Pwd(?:$|[A-Z0-9_-])/
];

export function isSensitivePasswordKey(key: string): boolean {
  return SENSITIVE_PASSWORD_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function stripPasswordFieldsRecursive(value: unknown, depth: number): unknown {
  if (depth > MAX_SANITIZE_DEPTH) {
    throw new BadRequestException("草稿内容层级过深，请精简后重试");
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripPasswordFieldsRecursive(item, depth + 1));
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(record)) {
      if (isSensitivePasswordKey(key)) {
        continue;
      }
      if (entryValue === undefined) {
        continue;
      }
      sanitized[key] = stripPasswordFieldsRecursive(entryValue, depth + 1);
    }
    return sanitized;
  }
  return value;
}

export function sanitizeUserFormDraftPayload(
  payload: unknown
): Record<string, unknown> {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new BadRequestException("草稿内容必须是 JSON 对象");
  }
  const sanitized = stripPasswordFieldsRecursive(payload, 0) as Record<
    string,
    unknown
  >;
  const serialized = JSON.stringify(sanitized);
  if (
    typeof serialized !== "string" ||
    Buffer.byteLength(serialized, "utf8") > USER_FORM_DRAFT_MAX_PAYLOAD_BYTES
  ) {
    throw new BadRequestException("草稿内容过大，请精简后再保存");
  }
  return JSON.parse(serialized) as Record<string, unknown>;
}
