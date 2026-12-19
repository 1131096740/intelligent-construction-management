/**
 * 零外部依赖中文拼音首字母匹配工具（基于标准 Intl.Collator("zh-CN") 声母边界表）。
 * 适用于命令面板、下拉筛选及本地轻量检索场景，大小写不敏感、全中英文兼容。
 */

const PINYIN_INITIAL_BOUNDARIES: ReadonlyArray<readonly [string, string]> = [
  ["a", "阿"],
  ["b", "八"],
  ["c", "嚓"],
  ["d", "哒"],
  ["e", "妸"],
  ["f", "发"],
  ["g", "旮"],
  ["h", "哈"],
  ["j", "讥"],
  ["k", "咔"],
  ["l", "垃"],
  ["m", "妈"],
  ["n", "拿"],
  ["o", "噢"],
  ["p", "妑"],
  ["q", "七"],
  ["r", "呥"],
  ["s", "仨"],
  ["t", "他"],
  ["w", "哇"],
  ["x", "夕"],
  ["y", "丫"],
  ["z", "匝"]
];

const CJK_UNIFIED_RE = /[\u4e00-\u9fff]/u;
const ASCII_ALNUM_RE = /[a-z0-9]/iu;
const MAX_CACHE_SIZE = 2000;

let cachedCollator: Intl.Collator | null | undefined;
const initialsCache = new Map<string, string>();

function getZhCollator(): Intl.Collator | null {
  if (cachedCollator !== undefined) return cachedCollator;
  try {
    cachedCollator = new Intl.Collator("zh-CN");
  } catch {
    cachedCollator = null;
  }
  return cachedCollator;
}

/**
 * 获取单个字符的拼音首字母（ASCII 字母与数字保留小写原值，非汉字标点返回空串）。
 */
export function getCharPinyinInitial(char: string): string {
  if (!char) return "";
  if (ASCII_ALNUM_RE.test(char)) return char.toLowerCase();
  if (!CJK_UNIFIED_RE.test(char)) return "";

  const collator = getZhCollator();
  if (!collator) return "";

  for (let i = PINYIN_INITIAL_BOUNDARIES.length - 1; i >= 0; i -= 1) {
    const boundary = PINYIN_INITIAL_BOUNDARIES[i]!;
    if (collator.compare(char, boundary[1]) >= 0) {
      return boundary[0];
    }
  }
  return "";
}

/**
 * 将文本转换为紧凑小写拼音首字母串（保留英文与数字，忽略空格及标点）。
 * 例如："昆明市建设工程" -> "kmsjsgc"，"建工智管" -> "jgzg"，"HT-2026-001" -> "ht2026001"。
 */
export function toPinyinInitials(text: string | null | undefined): string {
  if (typeof text !== "string" || !text) return "";
  const hit = initialsCache.get(text);
  if (hit !== undefined) return hit;

  let result = "";
  for (const ch of text) {
    result += getCharPinyinInitial(ch);
  }

  if (initialsCache.size >= MAX_CACHE_SIZE) {
    initialsCache.clear();
  }
  initialsCache.set(text, result);
  return result;
}

function matchesMixedQueryInOrder(
  normalizedLabel: string,
  labelInitials: string,
  compactToken: string
): boolean {
  const segments = compactToken.match(/[\u4e00-\u9fff]+|[a-z0-9]+/giu);
  if (!segments || segments.length === 0) return false;
  let textCursor = 0;
  let initialCursor = 0;
  for (const segment of segments) {
    if (CJK_UNIFIED_RE.test(segment)) {
      const foundIdx = normalizedLabel.indexOf(segment, textCursor);
      if (foundIdx < 0) return false;
      const prefixThroughSegment = normalizedLabel.slice(textCursor, foundIdx + segment.length);
      textCursor = foundIdx + segment.length;
      initialCursor += toPinyinInitials(prefixThroughSegment).length;
    } else {
      const foundIdx = labelInitials.indexOf(segment, initialCursor);
      if (foundIdx < 0) return false;
      initialCursor = foundIdx + segment.length;
    }
  }
  return true;
}

function matchesSingleToken(
  normalizedLabel: string,
  compactLabel: string,
  labelInitials: string,
  token: string
): boolean {
  if (!token) return true;
  if (normalizedLabel.includes(token)) return true;
  const compactToken = token.replace(/[^a-z0-9\u4e00-\u9fff]/giu, "");
  if (!compactToken) return normalizedLabel.includes(token);
  if (compactLabel.includes(compactToken)) return true;
  if (labelInitials && labelInitials.includes(compactToken)) return true;

  // 支持中英文混合关键词（如 "昆明gc" 匹配 "昆明市工程项目"）
  if (CJK_UNIFIED_RE.test(compactToken)) {
    return matchesMixedQueryInOrder(normalizedLabel, labelInitials, compactToken);
  }

  return false;
}

/**
 * 判断候选文本是否匹配搜索词（支持中文原文、英文数字、空格多词及拼音首字母，大小写不敏感）。
 */
export function matchesPinyinQuery(
  label: string | null | undefined,
  query: string | null | undefined
): boolean {
  const normalizedQuery = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!normalizedQuery) return true;
  if (typeof label !== "string" || !label.trim()) return false;

  const normalizedLabel = label.toLowerCase();
  if (normalizedLabel.includes(normalizedQuery)) return true;

  const compactLabel = normalizedLabel.replace(/[^a-z0-9\u4e00-\u9fff]/giu, "");
  const labelInitials = toPinyinInitials(normalizedLabel);
  const tokens = normalizedQuery.split(/\s+/u).filter(Boolean);
  return tokens.every((token) =>
    matchesSingleToken(normalizedLabel, compactLabel, labelInitials, token)
  );
}

export interface PinyinSelectOptionLike {
  label?: unknown;
  text?: unknown;
  content?: unknown;
  value?: unknown;
  [key: string]: unknown;
}

export interface PinyinSelectFilterOptions {
  /** 自定义提取候选文本的方式；默认拼接 label / text / value。 */
  getText?: (option: PinyinSelectOptionLike) => string;
}

function defaultExtractOptionText(option: PinyinSelectOptionLike | null | undefined): string {
  if (!option || typeof option !== "object") return "";
  const parts: string[] = [];
  if (typeof option.label === "string") parts.push(option.label);
  if (typeof option.text === "string") parts.push(option.text);
  if (typeof option.content === "string") parts.push(option.content);
  if (parts.length === 0 && (typeof option.value === "string" || typeof option.value === "number")) {
    parts.push(String(option.value));
  }
  return parts.join(" ");
}

/**
 * 创建可直接传入 TDesign `<t-select filterable :filter="...">` 的拼音首字母筛选适配器。
 */
export function createPinyinSelectFilter(options?: PinyinSelectFilterOptions) {
  const getText = options?.getText ?? defaultExtractOptionText;
  return (filterValue: string, option: PinyinSelectOptionLike): boolean => {
    const query = typeof filterValue === "string" ? filterValue.trim() : "";
    if (!query) return true;
    try {
      const candidateText = getText(option);
      return matchesPinyinQuery(candidateText, query);
    } catch {
      return false;
    }
  };
}
