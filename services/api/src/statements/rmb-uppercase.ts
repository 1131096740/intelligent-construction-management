const DIGITS = "零壹贰叁肆伍陆柒捌玖";
const PLACE_UNITS = ["", "拾", "佰", "仟"] as const;
const GROUP_UNITS = ["", "万", "亿", "兆"] as const;
const MAX_INTEGER_DIGITS = 16;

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

/**
 * Converts a cent-exact BigInt amount into formal Chinese RMB uppercase text
 * (e.g. `12500000n` -> `壹拾贰万伍仟元整`, `-5000n` -> `负伍拾元整`).
 */
export function formatRmbUppercaseFromCents(cents: bigint): string {
  const negative = cents < 0n;
  const absCents = negative ? -cents : cents;
  if (absCents === 0n) {
    return "零元整";
  }

  const yuan = absCents / 100n;
  const wholeText = yuan.toString();
  if (wholeText.length > MAX_INTEGER_DIGITS) {
    return `${negative ? "负" : ""}${wholeText}元`;
  }

  const jiao = Number((absCents / 10n) % 10n);
  const fen = Number(absCents % 10n);
  const prefix = negative ? "负" : "";

  if (yuan === 0n) {
    if (jiao > 0 && fen === 0) return `${prefix}${DIGITS[jiao]}角整`;
    if (jiao === 0 && fen > 0) return `${prefix}${DIGITS[fen]}分`;
    return `${prefix}${DIGITS[jiao]}角${DIGITS[fen]}分`;
  }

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
      if (integerChinese) needZeroBeforeNextGroup = true;
      continue;
    }

    if (integerChinese && (needZeroBeforeNextGroup || groupValue < 1000)) {
      integerChinese += DIGITS[0];
    }
    integerChinese += `${convertFourDigitGroup(groupText)}${GROUP_UNITS[unitIndex]}`;
    needZeroBeforeNextGroup = false;
  }

  if (jiao === 0 && fen === 0) {
    return `${prefix}${integerChinese}元整`;
  }
  if (jiao > 0 && fen === 0) {
    return `${prefix}${integerChinese}元${DIGITS[jiao]}角整`;
  }
  if (jiao === 0 && fen > 0) {
    return `${prefix}${integerChinese}元零${DIGITS[fen]}分`;
  }
  return `${prefix}${integerChinese}元${DIGITS[jiao]}角${DIGITS[fen]}分`;
}
