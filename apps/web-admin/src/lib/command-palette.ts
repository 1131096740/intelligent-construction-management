import { hasNavigationEntryAccess, type RoleKey } from "@jiangkong/shared-domain";
import {
  businessPartyCreateRoleKeys,
  contractMaintenanceRoleKeys,
  hasAnyRole,
  visibleAdminNavigationGroups,
  type AdminNavigationItem
} from "../routes/route-records";
import type { JgNavIconName } from "../components/JgNavIcon.vue";
import { matchesPinyinQuery, toPinyinInitials } from "./pinyin-match";

export type CommandPaletteItemKind =
  | "navigation"
  | "quick_create"
  | "recent"
  | "business_record"
  | "global_search";

export interface CommandPaletteBusinessRecordInput {
  contracts?: ReadonlyArray<{
    id: string;
    contractId?: string;
    contractVersionId?: string;
    originalSignedNumberState?: "available" | "unavailable";
    contractNo: string;
    name: string;
    project: string;
    counterparty: string;
    amount: string;
    currentNode: string;
  }>;
  settlements?: ReadonlyArray<{
    id: string;
    settlementNo: string;
    contractNo: string;
    contractName?: string;
    counterparty?: string;
    project: string;
    period: string;
    amount: string;
    currentNode: string;
  }>;
  payments?: ReadonlyArray<{
    id: string;
    paymentNo: string;
    settlementNo: string;
    contractNo: string;
    contractName?: string;
    project: string;
    requestedAmount: string;
    approvalStatus: string;
    paymentStatus: string;
  }>;
}

export interface CommandPaletteItem {
  id: string;
  kind: CommandPaletteItemKind;
  title: string;
  subtitle: string;
  path: string;
  query?: Record<string, string>;
  icon: JgNavIconName;
  keywords: string;
  openInNewTab: boolean;
  externalAction?: AdminNavigationItem["externalAction"];
  navigationItem?: AdminNavigationItem;
}

export interface RecentSessionRecord {
  path: string;
  title: string;
  subtitle: string;
  visitedAt: number;
}

const RECENT_STORAGE_PREFIX = "jg:command-palette:recent:";
const MAX_RECENT_RECORDS = 8;

const PATH_KEYWORDS: Record<string, string> = {
  "/首页": "sy shouye home gongzuotai daiban 工作台 首页 待办",
  "/全局搜索": "qjss quanju search sousuo 搜索 查找",
  "/审批中心": "spzx approval shenpi shenpizhongxin daiban 待办 审批",
  "/审批单留存": "spdlc shenpidan liucun archive 留存 PDF 审批单",
  "/项目经营": "xmjy xiangmu jingying project 项目 经营 看板",
  "/业主结算与收款": "yzjsysk yezhu jiesuan shoukuan owner settlement payment 业主 结算 收款 付款 经营控制",
  "/历史经营接管": "lsjyjg lishi jingying jieguan takeover 历史 接管",
  "/历史费用核实入账": "lsfy lishi feiyong heshi ruzhang 历史 费用 入账",
  "/清分工作台": "qfgzt qingfen fenpei clearing 清分 分配",
  "/必要费用准备": "byfyzb biyaofeiyong zhunbei 必要费用 准备",
  "/一般争议资金": "ybzyzj zhengyi zijin 争议 资金",
  "/全局发票与清分分配": "fp fapiao qingfen invoice 发票 清分",
  "/合同工作台": "htgzt hetong qicao qianyue contract 合同 起草 签约",
  "/合同工作台/已签补录": "yqbl yiqian bulu hetong 补录 已签合同",
  "/历史合同接管": "lshtjg lishi hetong jieguan 历史 合同 接管",
  "/结算工作台": "jsgzt jiesuan settlement 结算",
  "/合同模板库": "htmbk hetong moban template 模板",
  "/零星采购工作台": "lxcg lingxing caigou cailiao spot 零星 材料 采购",
  "/综合采购申请": "zhcg zonghe caigou shenqing general 综合 采购",
  "/费用与报销工作台": "fybx feiyong baoxiao jiekuan expense 费用 报销 借款",
  "/财务报表中心": "cwbbzx caiwu baobiao laoban boss report 老板 财务报表 总表 供应商 对账 盈亏 矩阵 费用",
  "/资金账户/内部银行总表": "nbyh neibuyinhang zijin internal bank 内部银行 资金池 净头寸 总表",
  "/资金账户": "zjzh zijin zhanghu yue fund account 资金 账户 余额",
  "/借款总台账": "jkztz jiekuan taizhang loan 借款 总台账 对外出借 垫资",
  "/合同管理/老项目旧欠抵扣": "lxmjqdk laoxiangmu jiuqian dikou legacy debt 老项目 旧欠 抵扣 核销",
  "/资金流水": "zjls zijin liushui flow 流水 明细",
  "/项目资金计划": "xmzjjh xiangmu zijin jihua fukuan fund plan 项目 资金 计划 打包 付款",
  "/付款工作台": "fkgzt fukuan chuna payment 付款 申请 出纳",
  "/待补合同暂付款": "zfk zanfukuan fukuan hetong advance 暂付款 待补合同",
  "/统一资金办理工作台": "tyzj zijin banli fukuan 资金办理",
  "/资金执行案件": "zjzx zijin zhixing anjian 执行 案件",
  "/公司互转台账": "gshz gongsi huzhuan transfer 互转",
  "/资金移动工作台": "zjyd zijin yidong 资金移动",
  "/更正中心": "gzzx gengzheng correction 更正",
  "/合同台账": "httz hetong taizhang ledger 合同 台账",
  "/结算台账": "jstz jiesuan taizhang ledger 结算 台账",
  "/付款管理": "fkgl fktz fukuan taizhang payment 付款 台账",
  "/资料库": "zlk ziliaoku guidang archives 资料 归档",
  "/审计日志": "sjrz shenji rizhi audit 审计 日志",
  "/我方公司主体": "wfgs gongsi zhuti company 公司 主体",
  "/合作单位档案": "hzdw hezuodanwei gongyingshang counterparty 合作单位 往来单位 供应商",
  "/委托台账": "spwt weituo daili shenpi delegation 审批 委托 代理",
  "/员工管理": "yggl yuangong employee 员工",
  "/组织权限": "zzqx zuzhi quanxian bumen org 组织 权限 部门",
  "/系统配置": "xtpz xitong peizhi anquan zhanghao settings 配置 安全 账号"
};

export function iconForCommandPath(path: string): JgNavIconName {
  if (path === "/首页") return "home";
  if (path === "/全局搜索") return "search";
  if (path === "/审批中心" || path === "/委托台账") return "approval";
  if (path === "/审批单留存" || path === "/资料库") return "archive";
  if (path.startsWith("/项目") || path === "/历史经营接管") return "project";
  if (path.startsWith("/业主结算与收款")) return "settlement";
  if (path.startsWith("/合同") || path === "/历史合同接管") return "contract";
  if (path.startsWith("/结算")) return "settlement";
  if (path.startsWith("/零星采购") || path.startsWith("/综合采购")) return "procurement";
  if (path.startsWith("/费用与报销") || path.startsWith("/历史费用") || path.startsWith("/线下已付")) return "expense";
  if (path.startsWith("/项目资金计划") || path.startsWith("/付款") || path.startsWith("/待补合同暂付款")) return "payment";
  if (path.startsWith("/资金账户") || path.startsWith("/统一资金") || path.startsWith("/必要费用") || path.startsWith("/一般争议")) return "fund";
  if (path.startsWith("/财务报表中心") || path.startsWith("/资金流水") || path.startsWith("/清分")) return "flow";
  if (path.startsWith("/公司互转") || path.startsWith("/资金移动") || path.startsWith("/资金执行")) return "transfer";
  if (path.startsWith("/更正")) return "correction";
  if (path.startsWith("/审计")) return "audit";
  if (path.startsWith("/我方公司") || path.startsWith("/business-parties") || path.startsWith("/合作单位")) return "company";
  if (path.startsWith("/员工") || path.startsWith("/组织")) return "users";
  if (path.startsWith("/系统配置")) return "settings";
  return "ledger";
}

interface QuickCreateSpec {
  id: string;
  title: string;
  subtitle: string;
  path: string;
  icon: JgNavIconName;
  keywords: string;
  isAuthorized: (roleKeys: readonly RoleKey[] | undefined, globalRoleKeys: readonly RoleKey[]) => boolean;
}

const QUICK_CREATE_SPECS: readonly QuickCreateSpec[] = [
  {
    id: "quick:new-contract",
    title: "新建合同草稿",
    subtitle: "新建单据 · 合同工作台",
    path: "/合同工作台/新建",
    icon: "contract",
    keywords: "新建 合同 起草 签约 xjht hetong create contract",
    isAuthorized: (roles) => hasAnyRole(roles, contractMaintenanceRoleKeys)
  },
  {
    id: "quick:new-external-contract",
    title: "新建表外/对上合同",
    subtitle: "新建单据 · 表外与对上合同",
    path: "/合同工作台/表外对上新建",
    icon: "contract",
    keywords: "新建 表外 对上 合同 bwht dsht hetong external contract",
    isAuthorized: (roles) => hasAnyRole(roles, contractMaintenanceRoleKeys)
  },
  {
    id: "quick:signed-contract-record",
    title: "已签合同补录",
    subtitle: "新建单据 · 线下已签补录",
    path: "/合同工作台/已签补录",
    icon: "contract",
    keywords: "补录 已签 合同 yqbl hetong signed contract",
    isAuthorized: (roles, globalRoles) => hasNavigationEntryAccess("signed_contract_record", roles, globalRoles)
  },
  {
    id: "quick:signed-settlement",
    title: "登记已签结算",
    subtitle: "新建单据 · 已签结算登记",
    path: "/结算工作台/已签登记",
    icon: "settlement",
    keywords: "新建 登记 结算 djjs jiesuan settlement",
    isAuthorized: (roles) => hasAnyRole(roles, ["contract_staff", "contract_director"])
  },
  {
    id: "quick:payment-workbench",
    title: "发起付款申请",
    subtitle: "新建单据 · 付款工作台",
    path: "/付款工作台",
    icon: "payment",
    keywords: "新建 发起 付款 申请 fqfk fukuan payment",
    isAuthorized: (roles, globalRoles) => hasNavigationEntryAccess("payment_workbench", roles, globalRoles)
  },
  {
    id: "quick:new-expense-claim",
    title: "新建费用与报销申请",
    subtitle: "新建单据 · 费用与报销",
    path: "/费用与报销工作台/新建",
    icon: "expense",
    keywords: "新建 费用 报销 借款 xjbx feiyong baoxiao expense",
    isAuthorized: (roles, globalRoles) => hasNavigationEntryAccess("expense_claim_workbench", roles, globalRoles)
  },
  {
    id: "quick:new-business-party",
    title: "新建合作单位",
    subtitle: "新建单据 · 合作单位档案",
    path: "/合作单位档案/新建",
    icon: "company",
    keywords: "新建 合作单位 往来单位 供应商 xjdw hezuodanwei party",
    isAuthorized: (_roles, globalRoles) => hasAnyRole(globalRoles, businessPartyCreateRoleKeys)
  },
  {
    id: "quick:offline-paid-backfill",
    title: "补录线下已付单据",
    subtitle: "新建单据 · 线下已付补录",
    path: "/线下已付补录/新建",
    icon: "expense",
    keywords: "补录 线下 已付 xxyf fukuan backfill",
    isAuthorized: (roles) => hasAnyRole(roles, ["comprehensive_director", "finance_staff", "finance_director"])
  }
];

const STATIC_NON_RECORD_PATHS = new Set<string>([
  "/合同管理/老项目旧欠抵扣",
  "/合同管理/新建",
  "/结算管理/新建",
  "/付款管理/新建",
  "/费用与报销/合并登记实付",
  "/费用与报销/新建"
]);

const RECENT_RECORD_PATTERNS: ReadonlyArray<{ pattern: RegExp; subtitle: string }> = [
  { pattern: /^\/合同管理\/(?!老项目旧欠抵扣$|新建$)[^/]+$/u, subtitle: "合同详情" },
  { pattern: /^\/合同工作台\/(?!新建$|表外对上新建$|已签补录$)[^/]+$/u, subtitle: "合同草稿" },
  { pattern: /^\/合同工作台\/表外对上\/[^/]+$/u, subtitle: "表外/对上合同" },
  { pattern: /^\/结算管理\/(?!新建$)[^/]+$/u, subtitle: "结算详情" },
  { pattern: /^\/项目资金计划\/(?!新建$)[^/]+$/u, subtitle: "项目资金计划详情" },
  { pattern: /^\/付款管理\/(?!新建$)[^/]+$/u, subtitle: "付款详情" },
  { pattern: /^\/待补合同暂付款\/[^/]+$/u, subtitle: "暂付款详情" },
  { pattern: /^\/零星采购\/[^/]+$/u, subtitle: "零星采购详情" },
  { pattern: /^\/零星材料付款\/[^/]+$/u, subtitle: "零星材料付款" },
  { pattern: /^\/综合采购申请\/[^/]+$/u, subtitle: "综合采购详情" },
  { pattern: /^\/费用与报销\/(?!新建$|合并登记实付$)[^/]+$/u, subtitle: "费用与报销详情" },
  { pattern: /^\/线下已付补录\/(?!新建$)[^/]+$/u, subtitle: "线下已付补录" },
  { pattern: /^\/(?:合作单位档案|business-parties)\/(?!new$|新建$)[^/]+$/u, subtitle: "合作单位档案" }
];

const BUSINESS_CODE_RE = /(?:^|[^a-z0-9])([a-z]{2,6}-\d{4}-\d{2,6}(?:-[a-z0-9]+)?)(?=$|[^a-z0-9])/iu;

function normalizeRecentRecordPath(rawPath: string): string {
  const withoutHash = rawPath.split("#")[0] ?? rawPath;
  const withoutQuery = withoutHash.split("?")[0] ?? withoutHash;
  try {
    return decodeURIComponent(withoutQuery).replace(/\/+$/u, "") || "/";
  } catch {
    return withoutQuery.replace(/\/+$/u, "") || "/";
  }
}

export function extractRecentRecordBusinessKey(record: {
  path: string;
  title?: string;
  subtitle?: string;
}): string {
  const category = (record.subtitle ?? classifyRecentRecordPath(record.path) ?? "").trim();
  const normalizedPath = normalizeRecentRecordPath(record.path);
  const titleText = (record.title ?? "").replace(/\s*-\s*建工智管$/u, "").trim();

  const titleCodeMatch = titleText.match(BUSINESS_CODE_RE);
  if (titleCodeMatch?.[1]) {
    return `${category}:code:${titleCodeMatch[1].toLowerCase()}`;
  }
  const pathCodeMatch = normalizedPath.match(BUSINESS_CODE_RE);
  if (pathCodeMatch?.[1]) {
    return `${category}:code:${pathCodeMatch[1].toLowerCase()}`;
  }
  return `${category}:path:${normalizedPath.toLowerCase()}`;
}

export function dedupeRecentCommandRecords(
  records: readonly RecentSessionRecord[]
): RecentSessionRecord[] {
  const seenPaths = new Set<string>();
  const seenKeys = new Set<string>();
  const result: RecentSessionRecord[] = [];
  for (const record of records) {
    if (!classifyRecentRecordPath(record.path)) continue;
    const normalizedPath = normalizeRecentRecordPath(record.path).toLowerCase();
    const businessKey = extractRecentRecordBusinessKey(record);
    if (seenPaths.has(normalizedPath) || seenKeys.has(businessKey)) continue;
    seenPaths.add(normalizedPath);
    seenKeys.add(businessKey);
    result.push(record);
    if (result.length >= MAX_RECENT_RECORDS) break;
  }
  return result;
}

export function classifyRecentRecordPath(path: string): string | null {
  const normalized = normalizeRecentRecordPath(path);
  if (STATIC_NON_RECORD_PATHS.has(normalized)) {
    return null;
  }
  for (const rule of RECENT_RECORD_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      return rule.subtitle;
    }
  }
  return null;
}

function getStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readRecentCommandRecords(
  userId: string | null | undefined,
  storage?: Storage | null
): RecentSessionRecord[] {
  if (!userId) return [];
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(`${RECENT_STORAGE_PREFIX}${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return dedupeRecentCommandRecords(
      parsed.filter(
        (item): item is RecentSessionRecord =>
          Boolean(item) &&
          typeof item.path === "string" &&
          item.path.startsWith("/") &&
          typeof item.title === "string" &&
          item.title.trim().length > 0 &&
          typeof item.subtitle === "string" &&
          typeof item.visitedAt === "number"
      )
    );
  } catch {
    return [];
  }
}

export function recordRecentCommandRecord(
  userId: string | null | undefined,
  record: { path: string; title: string; subtitle?: string },
  storage?: Storage | null
): RecentSessionRecord[] {
  if (!userId) return [];
  const subtitle = record.subtitle ?? classifyRecentRecordPath(record.path);
  if (!subtitle) return readRecentCommandRecords(userId, storage);

  const cleanTitle = record.title.replace(/\s*-\s*建工智管$/u, "").trim();
  if (!cleanTitle) return readRecentCommandRecords(userId, storage);

  const existing = readRecentCommandRecords(userId, storage);
  const nextEntry: RecentSessionRecord = {
    path: record.path,
    title: cleanTitle,
    subtitle,
    visitedAt: Date.now()
  };
  const next = dedupeRecentCommandRecords([nextEntry, ...existing]);

  const store = getStorage(storage);
  if (store) {
    try {
      store.setItem(`${RECENT_STORAGE_PREFIX}${userId}`, JSON.stringify(next));
    } catch {
      // Ignore quota / privacy mode storage failures.
    }
  }
  return next;
}

export function clearRecentCommandRecords(
  userId?: string | null,
  storage?: Storage | null
): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    if (userId) {
      store.removeItem(`${RECENT_STORAGE_PREFIX}${userId}`);
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(RECENT_STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      store.removeItem(key);
    }
  } catch {
    // Ignore storage failures.
  }
}

export function buildBusinessRecordCommandItems(
  input: CommandPaletteBusinessRecordInput
): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = [];

  for (const row of input.contracts ?? []) {
    const directVersion =
      (row.originalSignedNumberState === "available" || row.originalSignedNumberState === "unavailable") &&
      row.contractId &&
      row.contractVersionId
        ? `${encodeURIComponent(row.contractId)}?versionId=${encodeURIComponent(row.contractVersionId)}`
        : null;
    items.push({
      id: `biz:contract:${directVersion ?? row.id}`,
      kind: "business_record",
      title: `${row.contractNo} · ${row.name}`,
      subtitle: `合同 · ${row.project} · ${row.counterparty} · ${row.amount} · ${row.currentNode}`,
      path: `/合同管理/${directVersion ?? encodeURIComponent(row.id)}`,
      icon: "contract",
      keywords: [row.contractNo, row.name, row.project, row.counterparty, row.amount, row.currentNode, "合同"].join(" "),
      openInNewTab: false
    });
  }

  for (const row of input.settlements ?? []) {
    items.push({
      id: `biz:settlement:${row.id}`,
      kind: "business_record",
      title: `${row.settlementNo} · ${row.project}`,
      subtitle: `结算 · ${row.contractNo}${row.period ? ` · ${row.period}` : ""} · ${row.amount} · ${row.currentNode}`,
      path: `/结算管理/${encodeURIComponent(row.id)}`,
      icon: "settlement",
      keywords: [
        row.settlementNo,
        row.contractNo,
        row.contractName ?? "",
        row.counterparty ?? "",
        row.project,
        row.period,
        row.amount,
        row.currentNode,
        "结算"
      ].join(" "),
      openInNewTab: false
    });
  }

  for (const row of input.payments ?? []) {
    items.push({
      id: `biz:payment:${row.id}`,
      kind: "business_record",
      title: `${row.paymentNo} · ${row.project}`,
      subtitle: `付款 · ${row.settlementNo || row.contractNo} · ${row.requestedAmount} · ${row.paymentStatus}`,
      path: `/付款管理/${encodeURIComponent(row.id)}`,
      icon: "payment",
      keywords: [
        row.paymentNo,
        row.settlementNo,
        row.contractNo,
        row.contractName ?? "",
        row.project,
        row.requestedAmount,
        row.approvalStatus,
        row.paymentStatus,
        "付款"
      ].join(" "),
      openInNewTab: false
    });
  }

  return items;
}

export function filterBusinessRecordCommandItems(
  items: readonly CommandPaletteItem[],
  rawQuery: string,
  limit = 8
): CommandPaletteItem[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  return items
    .map((item) => ({ item, score: scoreCommandMatch(item, trimmed) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function buildAuthorizedCommandItems(options: {
  roleKeys: readonly RoleKey[] | undefined;
  globalRoleKeys?: readonly RoleKey[];
  recentRecords?: readonly RecentSessionRecord[];
  businessRecords?: readonly CommandPaletteItem[];
  query?: string;
}): CommandPaletteItem[] {
  const globalRoles = options.globalRoleKeys ?? [];
  const groups = visibleAdminNavigationGroups(options.roleKeys, globalRoles);
  const seenNavPaths = new Set<string>();
  const navItems: CommandPaletteItem[] = [];

  for (const group of groups) {
    for (const item of group.items) {
      const dedupeKey = item.externalAction ? `ext:${item.path}` : item.path;
      if (seenNavPaths.has(dedupeKey)) continue;
      seenNavPaths.add(dedupeKey);
      navItems.push({
        id: `nav:${dedupeKey}`,
        kind: "navigation",
        title: item.label,
        subtitle: item.externalAction ? `${group.label} · 新窗口打开` : group.label,
        path: item.path,
        icon: iconForCommandPath(item.path),
        keywords: `${item.label} ${group.label} ${item.path} ${PATH_KEYWORDS[item.path] ?? ""}`,
        openInNewTab: false,
        externalAction: item.externalAction,
        navigationItem: item
      });
    }
  }

  if (!seenNavPaths.has("/系统配置") && Boolean(options.roleKeys?.length || globalRoles.length)) {
    seenNavPaths.add("/系统配置");
    navItems.push({
      id: "nav:/系统配置",
      kind: "navigation",
      title: "系统配置",
      subtitle: "账号与安全",
      path: "/系统配置",
      icon: iconForCommandPath("/系统配置"),
      keywords: `系统配置 账号与安全 /系统配置 ${PATH_KEYWORDS["/系统配置"] ?? ""}`,
      openInNewTab: false
    });
  }

  const quickCreateItems: CommandPaletteItem[] = QUICK_CREATE_SPECS
    .filter((spec) => spec.isAuthorized(options.roleKeys, globalRoles))
    .map((spec) => ({
      id: spec.id,
      kind: "quick_create" as const,
      title: spec.title,
      subtitle: spec.subtitle,
      path: spec.path,
      icon: spec.icon,
      keywords: `${spec.title} ${spec.subtitle} ${spec.keywords}`,
      openInNewTab: true
    }));

  const recentItems: CommandPaletteItem[] = dedupeRecentCommandRecords(options.recentRecords ?? []).map((record) => ({
    id: `recent:${record.path}`,
    kind: "recent" as const,
    title: record.title,
    subtitle: `最近访问 · ${record.subtitle}`,
    path: record.path,
    icon: iconForCommandPath(record.path),
    keywords: `${record.title} ${record.subtitle} ${record.path}`,
    openInNewTab: true
  }));

  const canGlobalSearch = navItems.some((item) => item.path === "/全局搜索");
  const trimmedQuery = (options.query ?? "").trim();

  if (!trimmedQuery) {
    return [...recentItems, ...quickCreateItems, ...navItems];
  }

  const ranked = [...recentItems, ...quickCreateItems, ...navItems]
    .map((item) => ({ item, score: scoreCommandMatch(item, trimmedQuery) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.item);

  const matchedBusinessRecords = options.businessRecords?.length
    ? filterBusinessRecordCommandItems(options.businessRecords, trimmedQuery, 8)
    : [];
  if (matchedBusinessRecords.length) {
    ranked.push(...matchedBusinessRecords);
  }

  if (canGlobalSearch) {
    ranked.push({
      id: `global-search:${trimmedQuery}`,
      kind: "global_search",
      title: `在全局搜索中查找「${trimmedQuery}」`,
      subtitle: "按回车打开全局搜索结果",
      path: "/全局搜索",
      query: { q: trimmedQuery },
      icon: "search",
      keywords: trimmedQuery,
      openInNewTab: true
    });
  }

  return ranked;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let cursor = 0;
  for (let i = 0; i < haystack.length && cursor < needle.length; i += 1) {
    if (haystack[i] === needle[cursor]) {
      cursor += 1;
    }
  }
  return cursor === needle.length;
}

export function scoreCommandMatch(item: CommandPaletteItem, rawQuery: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 1;
  const title = item.title.toLowerCase();
  const corpus = `${title} ${item.subtitle.toLowerCase()} ${item.keywords.toLowerCase()}`;
  const tokens = query.split(/\s+/u).filter(Boolean);

  if (title === query) return 120;
  if (title.startsWith(query)) return 100;
  if (title.includes(query)) return 85;
  if (corpus.includes(query)) return 70;

  const compactQuery = query.replace(/\s+/gu, "");
  const titleInitials = toPinyinInitials(item.title);
  if (compactQuery && titleInitials) {
    if (titleInitials === compactQuery) return 92;
    if (titleInitials.startsWith(compactQuery)) return 80;
    if (titleInitials.includes(compactQuery)) return 64;
  }

  if (tokens.length > 1 && tokens.every((token) => corpus.includes(token) || matchesPinyinQuery(corpus, token))) {
    return 60;
  }

  if (compactQuery.length >= 2 && matchesPinyinQuery(corpus, compactQuery)) {
    return 52;
  }

  if (compactQuery.length >= 2 && isSubsequence(compactQuery, title)) {
    return 45;
  }
  if (compactQuery.length >= 2 && isSubsequence(compactQuery, corpus)) {
    return 25;
  }

  return 0;
}

export interface CommandPaletteSection {
  kind: CommandPaletteItemKind;
  label: string;
  entries: Array<{ item: CommandPaletteItem; flatIndex: number }>;
}

const SECTION_LABELS: Record<CommandPaletteItemKind, string> = {
  recent: "最近访问单据",
  business_record: "业务单据直达",
  quick_create: "快捷新建单据",
  navigation: "业务导航",
  global_search: "全局搜索"
};

const SECTION_ORDER: readonly CommandPaletteItemKind[] = [
  "recent",
  "business_record",
  "quick_create",
  "navigation",
  "global_search"
];

/**
 * 将候选命令按固定视觉分区顺序分组，并赋予连续视觉索引 0..N-1，
 * 保证键盘上下移动顺序与界面展示顺序完全一致。
 */
export function groupCommandPaletteItems(
  items: readonly CommandPaletteItem[]
): { sections: CommandPaletteSection[]; visualItems: CommandPaletteItem[] } {
  const sections: CommandPaletteSection[] = [];
  const visualItems: CommandPaletteItem[] = [];

  for (const kind of SECTION_ORDER) {
    const entries: Array<{ item: CommandPaletteItem; flatIndex: number }> = [];
    for (const item of items) {
      if (item.kind === kind) {
        entries.push({ item, flatIndex: visualItems.length });
        visualItems.push(item);
      }
    }
    if (entries.length) {
      sections.push({ kind, label: SECTION_LABELS[kind], entries });
    }
  }

  return { sections, visualItems };
}

const RICH_TEXT_EDITOR_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .tiptap, .ProseMirror';

interface ShortcutTargetLike {
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
  parentElement?: ShortcutTargetLike | null;
}

export interface CommandPaletteShortcutEvent
  extends Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing"> {
  target?: EventTarget | null;
}

export function isRichTextEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const candidate = target as ShortcutTargetLike;
  const element =
    typeof candidate.closest === "function" || typeof candidate.isContentEditable === "boolean"
      ? candidate
      : candidate.parentElement;
  if (!element) return false;
  if (element.isContentEditable === true) return true;
  if (typeof element.closest === "function" && element.closest(RICH_TEXT_EDITOR_SELECTOR)) {
    return true;
  }
  return false;
}

export function isCommandPaletteShortcut(event: CommandPaletteShortcutEvent): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.key.toLowerCase() !== "k") return false;
  // 在富文本编辑器（如 ContractWordEditor）或 contenteditable 区域内按 Cmd+K 时，不劫持编辑快捷键
  if (isRichTextEditableTarget(event.target)) return false;
  return true;
}
