const DIGITS = "零壹贰叁肆伍陆柒捌玖";
const PLACE_UNITS = ["", "拾", "佰", "仟"] as const;
const GROUP_UNITS = ["", "万", "亿", "兆"] as const;
const MAX_INTEGER_DIGITS = 16;

function expandNumberToDecimalText(amount: number): string | null {
  if (!Number.isFinite(amount)) return null;
  if (amount === 0) return "0";
  const raw = String(amount);
  const sci = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (!sci) return raw;
  const sign = sci[1] === "-" ? "-" : "";
  const intPart = sci[2];
  const fracPart = sci[3] ?? "";
  const exp = Number(sci[4]);
  const digits = `${intPart}${fracPart}`;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return `${sign}0.${"0".repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${"0".repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

function normalizeYuanText(amount: string | number | bigint): string | null {
  if (typeof amount === "bigint") {
    return amount.toString();
  }
  if (typeof amount === "number") {
    return expandNumberToDecimalText(amount);
  }
  if (typeof amount !== "string") return null;
  const cleaned = amount.trim().replace(/[¥￥,\s]/gu, "");
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * 将元金额安全解析为「毫」（1/10000 元）的 BigInt，最多允许四位小数（元/角/分/厘/毫）。
 * 非法格式或超出 16 位整数（兆级）返回 null。
 */
export function parseYuanToTenThousandthsBigInt(amount: string | number | bigint): bigint | null {
  const normalized = normalizeYuanText(amount);
  if (!normalized) return null;

  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(normalized);
  if (!match) return null;

  const sign = match[1] === "-" ? -1n : 1n;
  const integerPart = (match[2] ?? "0").replace(/^0+(?=\d)/, "");
  const fractionPart = match[3] ?? match[4] ?? "";

  if (fractionPart.length > 4 || integerPart.length > MAX_INTEGER_DIGITS) {
    return null;
  }

  const paddedFraction = fractionPart.padEnd(4, "0");
  const units = BigInt(integerPart) * 10_000n + BigInt(paddedFraction);
  return units === 0n ? 0n : sign * units;
}

/**
 * 将元金额安全解析为「分」的 BigInt，避免浮点乘除带来的精度漂移。
 * 最多允许两位小数；非法格式或超出 16 位整数（兆级）返回 null。
 */
export function parseYuanToCentsBigInt(amount: string | number | bigint): bigint | null {
  const normalized = normalizeYuanText(amount);
  if (!normalized) return null;

  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(normalized);
  if (!match) return null;

  const sign = match[1] === "-" ? -1n : 1n;
  const integerPart = (match[2] ?? "0").replace(/^0+(?=\d)/, "");
  const fractionPart = match[3] ?? match[4] ?? "";

  if (fractionPart.length > 2 || integerPart.length > MAX_INTEGER_DIGITS) {
    return null;
  }

  const paddedFraction = fractionPart.padEnd(2, "0");
  const cents = BigInt(integerPart) * 100n + BigInt(paddedFraction);
  return cents === 0n ? 0n : sign * cents;
}

function parseCentsBigInt(cents: string | number | bigint): bigint | null {
  if (typeof cents === "bigint") {
    return cents;
  }
  if (typeof cents === "number") {
    if (!Number.isSafeInteger(cents)) return null;
    return BigInt(cents);
  }
  if (typeof cents !== "string") return null;
  const cleaned = cents.trim().replace(/[,\s]/gu, "");
  if (!/^[+-]?\d+$/.test(cleaned)) return null;
  return BigInt(cleaned);
}

function convertFourDigitGroup(groupText: string): string {
  let result = "";
  let pendingZero = false;
  const length = groupText.length;

  for (let index = 0; index < length; index += 1) {
    const digit = Number(groupText[index]);
    const place = length - index - 1;
    if (digit === 0) {
      if (result) pendingZero = true;
      continue;
    }
    if (pendingZero) {
      result += DIGITS[0];
      pendingZero = false;
    }
    result += `${DIGITS[digit]}${PLACE_UNITS[place]}`;
  }

  return result;
}

function formatIntegerChinese(wholeText: string): string {
  const groups: string[] = [];
  for (let end = wholeText.length; end > 0; end -= 4) {
    const start = Math.max(0, end - 4);
    groups.unshift(wholeText.slice(start, end));
  }

  let integerChinese = "";
  let needZeroBeforeNextGroup = false;

  for (let index = 0; index < groups.length; index += 1) {
    const groupText = groups[index];
    const groupValue = Number(groupText);
    const unitIndex = groups.length - index - 1;

    if (groupValue === 0) {
      if (integerChinese) {
        needZeroBeforeNextGroup = true;
      }
      continue;
    }

    if (integerChinese && (needZeroBeforeNextGroup || groupValue < 1000)) {
      integerChinese += DIGITS[0];
    }
    integerChinese += `${convertFourDigitGroup(groupText)}${GROUP_UNITS[unitIndex]}`;
    needZeroBeforeNextGroup = false;
  }

  return integerChinese;
}

function formatFractionChinese(
  digits: readonly [number, number, number, number],
  hasYuan: boolean
): string {
  const units = ["角", "分", "厘", "毫"] as const;
  let lastNonZero = -1;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    if (digits[i] > 0) {
      lastNonZero = i;
      break;
    }
  }
  if (lastNonZero === -1) {
    return "整";
  }

  let result = "";
  let started = hasYuan;
  let pendingZero = false;

  for (let i = 0; i <= lastNonZero; i += 1) {
    const digit = digits[i];
    if (digit === 0) {
      if (started) {
        pendingZero = true;
      }
      continue;
    }
    if (pendingZero && started) {
      result += DIGITS[0];
      pendingZero = false;
    }
    result += `${DIGITS[digit]}${units[i]}`;
    started = true;
  }

  if (lastNonZero === 0) {
    return hasYuan ? result : `${result}整`;
  }
  return result;
}

/**
 * 将以「毫」（1/10000 元）表示的整数金额转换为中文大写，支持角/分/厘/毫四位小数。
 */
export function formatRmbUppercaseFromTenThousandths(
  unitsInput: string | number | bigint
): string | null {
  const units = parseCentsBigInt(unitsInput);
  if (units === null) return null;

  const negative = units < 0n;
  const absUnits = negative ? -units : units;
  const yuan = absUnits / 10_000n;
  const wholeText = yuan.toString();
  if (wholeText.length > MAX_INTEGER_DIGITS) return null;

  if (absUnits === 0n) {
    return "零元整";
  }

  const jiao = Number((absUnits / 1000n) % 10n);
  const fen = Number((absUnits / 100n) % 10n);
  const li = Number((absUnits / 10n) % 10n);
  const hao = Number(absUnits % 10n);
  const prefix = negative ? "负" : "";

  if (yuan === 0n) {
    return `${prefix}${formatFractionChinese([jiao, fen, li, hao], false)}`;
  }

  const integerChinese = formatIntegerChinese(wholeText);
  const fractionLabel = formatFractionChinese([jiao, fen, li, hao], true);
  return `${prefix}${integerChinese}元${fractionLabel}`;
}

/**
 * 将以「分」表示的整数金额转换为中文大写（如：壹拾贰万伍仟元整）。
 */
export function formatRmbUppercaseFromCents(centsInput: string | number | bigint): string | null {
  const cents = parseCentsBigInt(centsInput);
  if (cents === null) return null;
  return formatRmbUppercaseFromTenThousandths(cents * 100n);
}

/**
 * 将以「元」表示的金额转换为中文大写（零浮点漂移，支持最多 4 位小数：角/分/厘/毫）。
 */
export function formatRmbUppercase(amount: string | number | bigint): string | null {
  const units = parseYuanToTenThousandthsBigInt(amount);
  if (units === null) return null;
  return formatRmbUppercaseFromTenThousandths(units);
}

function formatScaledUnits(absCents: bigint, divisorToHundredths: bigint, unitLabel: string, negative: boolean): string {
  const half = divisorToHundredths / 2n;
  const hundredths = (absCents + half) / divisorToHundredths;
  const whole = hundredths / 100n;
  const frac = (hundredths % 100n).toString().padStart(2, "0");
  const wholeWithCommas = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${wholeWithCommas}.${frac} ${unitLabel}`;
}

export function formatMoneyScaleHintFromCents(centsInput: string | number | bigint): string {
  const cents = parseCentsBigInt(centsInput);
  if (cents === null) return "";
  const negative = cents < 0n;
  const absCents = negative ? -cents : cents;

  // >= 1 亿元 (10,000,000,000 分)
  if (absCents >= 10_000_000_000n) {
    return `约 ${formatScaledUnits(absCents, 100_000_000n, "亿元", negative)}`;
  }
  // >= 1 万元 (1,000,000 分)
  if (absCents >= 1_000_000n) {
    return `约 ${formatScaledUnits(absCents, 10_000n, "万元", negative)}`;
  }
  return "";
}

/**
 * 公共金额输入框的克制中文大写提示：
 * 默认仅在金额绝对值 >= 1000 元时展示，减少小额表单视觉噪音；
 * 达到万元 / 亿元量级时追加「约 XX 万元 / 亿元」辅助核对，防多打或少打 0。
 */
export function formatMoneyInputRmbHint(
  amount: string | number | bigint | null | undefined,
  options: { minAbsYuan?: number; unit?: "yuan" | "cents" } = {}
): string {
  if (amount === null || amount === undefined || amount === "") return "";
  const unit = options.unit ?? "yuan";
  const units =
    unit === "cents"
      ? (() => {
          const parsed = parseCentsBigInt(amount);
          return parsed === null ? null : parsed * 100n;
        })()
      : parseYuanToTenThousandthsBigInt(amount);
  if (units === null) return "";

  const minAbsYuan = options.minAbsYuan ?? 1000;
  const absUnits = units < 0n ? -units : units;
  if (absUnits < BigInt(Math.max(0, Math.floor(minAbsYuan))) * 10_000n) {
    return "";
  }

  const uppercase = formatRmbUppercaseFromTenThousandths(units);
  if (!uppercase) return "";
  const scaleHint = formatMoneyScaleHintFromCents(units / 100n);
  return scaleHint ? `人民币大写：${uppercase} · ${scaleHint}` : `人民币大写：${uppercase}`;
}
