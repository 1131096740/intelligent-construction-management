import {
  centsTextToYuanText,
  signedYuanTextToCentsText,
  yuanTextToCentsText
} from "../lib/money";

export type JgMoneyInputUnit = "yuan" | "cents";
export type JgMoneyInputMaxDecimals = 2 | 4;

const POSTGRES_BIGINT_MIN = -9_223_372_036_854_775_808n;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;
const MAX_YUAN_INTEGER_DIGITS = 20;

export interface JgMoneyParseResult {
  valid: boolean;
  /** Value emitted to caller (plain decimal yuan without commas, integer cents string, or "") */
  emittedValue: string;
  /** Clean ungrouped yuan text suitable for editing & RMB uppercase hint */
  editableYuanText: string;
  /** Error message when invalid or missing required */
  error: string;
}

export function stripMoneyFormatting(raw: string): string {
  return raw.trim().replace(/[¥￥,\s]/gu, "");
}

function normalizeIntegerPart(digits: string): string {
  return digits.replace(/^0+(?=\d)/, "");
}

export function groupYuanWithCommas(rawYuan: string): string {
  const cleaned = stripMoneyFormatting(rawYuan);
  if (!cleaned) return "";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(cleaned);
  if (!match) return rawYuan;
  const [, rawSign, rawInteger, rawFraction] = match;
  const normalizedInteger = normalizeIntegerPart(rawInteger);
  const groupedInteger = normalizedInteger.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const isZero = normalizedInteger === "0" && (!rawFraction || /^0+$/u.test(rawFraction));
  const sign = rawSign === "-" && !isZero ? "-" : "";
  return rawFraction !== undefined ? `${sign}${groupedInteger}.${rawFraction}` : `${sign}${groupedInteger}`;
}

export function modelValueToEditableYuanText(
  modelValue: string,
  unit: JgMoneyInputUnit
): string {
  const trimmed = (modelValue ?? "").trim();
  if (!trimmed) return "";
  if (unit === "cents") {
    try {
      return centsTextToYuanText(trimmed).replaceAll(",", "");
    } catch {
      return "";
    }
  }
  return stripMoneyFormatting(trimmed);
}

export function modelValueToDisplayYuanText(
  modelValue: string,
  unit: JgMoneyInputUnit,
  formatThousands: boolean
): string {
  const editable = modelValueToEditableYuanText(modelValue, unit);
  if (!editable) return "";
  return formatThousands ? groupYuanWithCommas(editable) : editable;
}

export function parseJgMoneyInput(
  rawInput: string,
  options: {
    unit: JgMoneyInputUnit;
    maxDecimals: JgMoneyInputMaxDecimals;
    signed: boolean;
    required: boolean;
  }
): JgMoneyParseResult {
  const cleaned = stripMoneyFormatting(rawInput);

  if (!cleaned) {
    return {
      valid: !options.required,
      emittedValue: "",
      editableYuanText: "",
      error: options.required ? "请输入金额" : ""
    };
  }

  if (options.unit === "cents") {
    try {
      const cents = options.signed
        ? signedYuanTextToCentsText(cleaned)
        : yuanTextToCentsText(cleaned);
      const amount = BigInt(cents);
      if (amount < POSTGRES_BIGINT_MIN || amount > POSTGRES_BIGINT_MAX) {
        return {
          valid: false,
          emittedValue: "",
          editableYuanText: cleaned,
          error: "金额超出系统可保存范围"
        };
      }
      return {
        valid: true,
        emittedValue: cents,
        editableYuanText: cleaned,
        error: ""
      };
    } catch {
      return {
        valid: false,
        emittedValue: "",
        editableYuanText: cleaned,
        error: options.signed
          ? "请填写数字金额，最多两位小数，支持负数"
          : "请填写非负金额，最多两位小数，且不超过系统可保存范围"
      };
    }
  }

  const pattern = options.signed
    ? new RegExp(`^-?\\d+(?:\\.\\d{1,${options.maxDecimals}})?$`, "u")
    : new RegExp(`^\\d+(?:\\.\\d{1,${options.maxDecimals}})?$`, "u");

  if (!pattern.test(cleaned)) {
    const decimalLabel = options.maxDecimals === 4 ? "四位" : "两位";
    return {
      valid: false,
      emittedValue: cleaned,
      editableYuanText: cleaned,
      error: options.signed
        ? `金额必须是数字，最多保留${decimalLabel}小数`
        : `金额必须是非负数字，最多保留${decimalLabel}小数`
    };
  }

  const unsigned = cleaned.startsWith("-") ? cleaned.slice(1) : cleaned;
  const [integerPart] = unsigned.split(".");
  if (normalizeIntegerPart(integerPart).length > MAX_YUAN_INTEGER_DIGITS) {
    return {
      valid: false,
      emittedValue: cleaned,
      editableYuanText: cleaned,
      error: "金额超出系统可保存范围"
    };
  }

  return {
    valid: true,
    emittedValue: cleaned,
    editableYuanText: cleaned,
    error: ""
  };
}
