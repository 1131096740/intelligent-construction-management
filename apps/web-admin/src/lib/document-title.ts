export const APP_TITLE_SUFFIX = "建工智管";

const UUID_SEGMENT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPACT_HEX_ID_PATTERN = /^[0-9a-f]{24,64}$/i;
const OPAQUE_ID_PATTERN = /^(?=.*[a-z])(?=.*\d)[a-z0-9_-]{18,}$/i;
const LONG_NUMERIC_ID_PATTERN = /^\d{10,}$/;

const PLACEHOLDER_TITLES = new Set([
  "",
  "-",
  "—",
  "加载中",
  "加载中...",
  "正在加载",
  "暂不可用"
]);

const EXACT_ROUTE_TITLES: Readonly<Record<string, string>> = {
  "/": "首页",
  "/login": "登录",
  "/change-password": "修改密码",
  "/register": "员工注册",
  "/registration-status": "入职申请进度",
  "/forgot-password": "找回密码",
  "/合同模板库": "合同模板库",
  "/合同模板库/标准条款": "标准条款库",
  "/合同模板库/编号规则": "合同编号规则",
  "/合作单位档案": "合作单位档案",
  "/business-parties": "合作单位档案",
  "/结算工作台": "结算工作台",
  "/资料库": "资料库",
  "/审批中心": "审批中心",
  "/审批单留存": "审批单留存",
  "/委托台账": "审批委托台账",
  "/审计日志": "审计日志",
  "/系统配置": "系统配置"
};

const DETAIL_PREFIX_TITLES: ReadonlyArray<readonly [prefix: string, title: string]> = [
  ["/合同模板库/版式/", "合同版式模板"],
  ["/合同模板库/", "合同模板详情"],
  ["/合同工作台/表外对上/", "表外/对上合同审批详情"],
  ["/合同工作台/", "合同工作台"],
  ["/合同管理/", "合同详情"],
  ["/结算模板库/", "结算模板详情"],
  ["/结算模板工作台/", "结算模板治理"],
  ["/结算管理/", "结算详情"],
  ["/项目资金计划/", "项目资金计划详情"],
  ["/付款管理/", "付款详情"],
  ["/合作单位档案/", "合作单位详情"],
  ["/business-parties/", "合作单位详情"],
  ["/待补合同暂付款/", "待补合同暂付款详情"],
  ["/零星采购/", "零星采购详情"],
  ["/零星材料付款/", "零星材料付款详情"],
  ["/综合采购申请/", "综合采购申请详情"],
  ["/费用与报销/", "费用与报销详情"],
  ["/线下已付补录/", "线下已付补录详情"],
  ["/资金余额复核/", "本次余额核对复核"],
  ["/垫资本金归还/", "垫资本金归还"],
  ["/项目支出/", "项目支出审批详情"]
];

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function normalizePath(path?: string): string {
  if (!path) return "/";
  const decoded = path
    .split("/")
    .filter(Boolean)
    .map(safeDecodeSegment);
  return decoded.length ? `/${decoded.join("/")}` : "/";
}

export function isOpaqueIdentifierSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return true;
  if (/[\u4e00-\u9fff]/.test(trimmed)) return false;
  if (UUID_SEGMENT_PATTERN.test(trimmed)) return true;
  if (COMPACT_HEX_ID_PATTERN.test(trimmed)) return true;
  if (LONG_NUMERIC_ID_PATTERN.test(trimmed)) return true;
  if (!trimmed.includes("-") && OPAQUE_ID_PATTERN.test(trimmed)) return true;
  return false;
}

export function sanitizeTitleText(raw?: string | null, maxLength = 40): string {
  if (!raw) return "";
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const suffix = ` - ${APP_TITLE_SUFFIX}`;
  const withoutSuffix = cleaned.endsWith(suffix)
    ? cleaned.slice(0, -suffix.length).trim()
    : cleaned;
  if (
    PLACEHOLDER_TITLES.has(withoutSuffix) ||
    /^正在加载.+/.test(withoutSuffix) ||
    isOpaqueIdentifierSegment(withoutSuffix)
  ) {
    return "";
  }
  if (withoutSuffix.length > maxLength) {
    return `${withoutSuffix.slice(0, Math.max(1, maxLength - 1))}…`;
  }
  return withoutSuffix;
}

export function formatDocumentTitle(title?: string | null, fallback = "首页"): string {
  const resolved = sanitizeTitleText(title) || sanitizeTitleText(fallback) || "首页";
  return `${resolved} - ${APP_TITLE_SUFFIX}`;
}

export function resolveRouteTitleText(to: {
  path?: string;
  meta?: Record<string, unknown>;
}): string {
  const titleFromMeta =
    typeof to.meta?.title === "string" ? sanitizeTitleText(to.meta.title) : "";
  if (titleFromMeta) {
    return titleFromMeta;
  }

  const normalizedPath = normalizePath(to.path);
  const exactTitle = EXACT_ROUTE_TITLES[normalizedPath];
  if (exactTitle) {
    return exactTitle;
  }

  const segments = normalizedPath.split("/").filter(Boolean);
  const lastSegment = segments.at(-1) ?? "";
  if (lastSegment && !isOpaqueIdentifierSegment(lastSegment)) {
    return lastSegment;
  }

  for (const [prefix, title] of DETAIL_PREFIX_TITLES) {
    if (normalizedPath.startsWith(prefix)) {
      return title;
    }
  }

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const candidate = segments[index];
    if (candidate && !isOpaqueIdentifierSegment(candidate)) {
      return candidate;
    }
  }

  return "首页";
}

export function buildRouteDocumentTitle(to: {
  path?: string;
  meta?: Record<string, unknown>;
}): string {
  return formatDocumentTitle(resolveRouteTitleText(to), "首页");
}

export function buildRecordPageTitle(options: {
  code?: string | null;
  name?: string | null;
  fallback: string;
}): string {
  const code = sanitizeTitleText(options.code, 28);
  const name = sanitizeTitleText(options.name, 28);
  const fallback = sanitizeTitleText(options.fallback, 24) || "首页";

  if (code && name && code !== name) {
    return sanitizeTitleText(`${code} ${name}`, 44) || `${code} ${name}`;
  }
  if (code) {
    return `${fallback} · ${code}`;
  }
  if (name) {
    return name.includes(fallback) ? name : `${fallback} · ${name}`;
  }
  return fallback;
}

export function setDocumentTitle(
  title?: string | null,
  fallback = "首页",
  documentRef: Pick<Document, "title"> | undefined = typeof document === "undefined"
    ? undefined
    : document
): string {
  const formatted = formatDocumentTitle(title, fallback);
  if (documentRef) {
    documentRef.title = formatted;
  }
  return formatted;
}
