import type { LocationQueryRaw, RouteLocationRaw } from "vue-router";

export interface BusinessRecordRouteContext {
  projectId?: string | null;
  companyEntityId?: string | null;
  versionId?: string | null;
  tab?: string | null;
  signedChange?: boolean;
  openPayment?: boolean;
  workbench?: boolean;
  query?: Record<string, string | null | undefined>;
}

const INVALID_RECORD_ID_PLACEHOLDERS = new Set([
  "",
  "-",
  "—",
  "无",
  "暂无",
  "相关业务",
  "已删除草稿"
]);

function normalizeId(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || INVALID_RECORD_ID_PLACEHOLDERS.has(trimmed)) {
    return "";
  }
  return trimmed;
}

function normalizeText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function compactQuery(
  entries: Record<string, string | null | undefined>
): LocationQueryRaw | undefined {
  const query: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(entries)) {
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (value) {
      query[key] = value;
    }
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

function withOptionalQuery(
  path: string,
  extra?: Record<string, string | null | undefined>
): RouteLocationRaw {
  const query = extra ? compactQuery(extra) : undefined;
  return query ? { path, query } : path;
}

function mergeContextQuery(
  base: Record<string, string | null | undefined>,
  ctx?: BusinessRecordRouteContext
): Record<string, string | null | undefined> {
  return {
    ...ctx?.query,
    ...base
  };
}

/**
 * 统一解析全站所有业务单据类型到对应的完整业务原单路由（含独立详情路由与 ?recordId= 抽屉/全屏深链路由）。
 *
 * - 遇到空 ID、脱敏占位符（如“相关业务”“—”）或无对应详情路由的类型时返回 null，
 *   调用方（如 <JgBusinessRecordLink />）应优雅降级为纯文本展示。
 * - 不改变目标页面的任何 RBAC / 项目可见性 / 只读隔离判定。
 */
export function resolveBusinessRecordRoute(
  businessType: string | null | undefined,
  id: string | null | undefined,
  ctx?: BusinessRecordRouteContext
): RouteLocationRaw | null {
  const normalizedType = normalizeText(businessType);
  const recordId = normalizeId(id);
  if (!normalizedType || !recordId) {
    return null;
  }

  const encodedId = encodeURIComponent(recordId);

  switch (normalizedType) {
    case "contract":
    case "contracts":
    case "contract_version":
    case "contract_detail":
    case "合同":
    case "合同业务":
    case "合同版本":
    case "下游合同":
    case "表内合同": {
      if (ctx?.workbench) {
        return withOptionalQuery(
          `/合同工作台/${encodedId}`,
          mergeContextQuery({ versionId: ctx.versionId }, ctx)
        );
      }
      return withOptionalQuery(
        `/合同管理/${encodedId}`,
        mergeContextQuery(
          {
            versionId: ctx?.versionId,
            signedChange: ctx?.signedChange ? "1" : undefined,
            tab: ctx?.tab
          },
          ctx
        )
      );
    }

    case "contract_workbench":
    case "合同工作台":
      return withOptionalQuery(
        `/合同工作台/${encodedId}`,
        mergeContextQuery({ versionId: ctx?.versionId }, ctx)
      );

    case "external_contract":
    case "external_contract_application":
    case "表外对上合同":
    case "表外合同申请":
    case "对上合同申请":
      return withOptionalQuery(
        `/合同工作台/表外对上/${encodedId}`,
        ctx?.query
      );

    case "contract_takeover":
    case "historical_contract_takeover":
    case "历史合同接管":
      return withOptionalQuery(
        "/历史合同接管",
        mergeContextQuery(
          {
            takeoverId: recordId,
            projectId: ctx?.projectId
          },
          ctx
        )
      );

    case "settlement":
    case "settlements":
    case "signed_settlement":
    case "结算":
    case "结算业务":
    case "已签结算":
      return withOptionalQuery(
        `/结算管理/${encodedId}`,
        mergeContextQuery({ tab: ctx?.tab }, ctx)
      );

    case "settlement_draft":
    case "结算草稿":
      return withOptionalQuery(
        "/结算工作台/新建",
        mergeContextQuery(
          {
            draftId: recordId,
            project: ctx?.projectId
          },
          ctx
        )
      );

    case "project_fund_plan":
    case "payment_plan":
    case "项目资金计划":
    case "资金计划":
      return withOptionalQuery(
        `/项目资金计划/${encodedId}`,
        ctx?.query
      );

    case "payment":
    case "payments":
    case "payment_request":
    case "contract_payment":
    case "payment_execution":
    case "付款":
    case "付款申请":
    case "付款业务":
      return withOptionalQuery(
        `/付款管理/${encodedId}`,
        mergeContextQuery(
          {
            openPayment: ctx?.openPayment ? "1" : undefined,
            tab: ctx?.tab
          },
          ctx
        )
      );

    case "expense_claim":
    case "expense":
    case "reimbursement":
    case "费用与报销":
    case "费用申请":
    case "报销":
      return withOptionalQuery(
        `/费用与报销/${encodedId}`,
        mergeContextQuery(
          {
            openPayment: ctx?.openPayment ? "1" : undefined,
            tab: ctx?.tab
          },
          ctx
        )
      );

    case "offline_paid_backfill":
    case "offline_backfill":
    case "线下已付补录":
      return withOptionalQuery(
        `/线下已付补录/${encodedId}`,
        ctx?.query
      );

    case "spot_procurement":
    case "零星采购":
    case "零星材料采购":
      return withOptionalQuery(
        `/零星采购/${encodedId}`,
        mergeContextQuery({ tab: ctx?.tab }, ctx)
      );

    case "spot_procurement_payment":
    case "spot_payment":
    case "零星材料付款":
    case "零采付款":
      return withOptionalQuery(
        `/零星材料付款/${encodedId}`,
        mergeContextQuery(
          {
            tab: ctx?.tab ?? (ctx?.openPayment ? "current" : undefined),
            openPayment: ctx?.openPayment ? "1" : undefined
          },
          ctx
        )
      );

    case "general_procurement":
    case "综合采购":
    case "综合采购申请":
      return withOptionalQuery(
        `/综合采购申请/${encodedId}`,
        ctx?.query
      );

    case "temporary_contract_advance":
    case "待补合同暂付款":
      return withOptionalQuery(
        `/待补合同暂付款/${encodedId}`,
        ctx?.query
      );

    case "project_expense":
    case "project_expense_request":
    case "project_expense_approval":
    case "项目支出": {
      const projectId = normalizeId(ctx?.projectId);
      if (!projectId) {
        return null;
      }
      return withOptionalQuery(
        `/项目支出/${encodeURIComponent(projectId)}/${encodedId}`,
        ctx?.query
      );
    }

    case "fund_account_balance":
    case "fund_balance_review":
    case "资金余额复核":
    case "资金余额核对":
      return withOptionalQuery(
        `/资金余额复核/${encodedId}`,
        ctx?.query
      );

    case "fund_principal_return":
    case "principal_return":
    case "垫资本金归还":
      return withOptionalQuery(
        `/垫资本金归还/${encodedId}`,
        ctx?.query
      );

    case "business_party":
    case "counterparty":
    case "合作单位":
    case "合作单位档案":
      return withOptionalQuery(
        `/合作单位档案/${encodedId}`,
        ctx?.query
      );

    case "project":
    case "project_operating":
    case "项目":
    case "项目经营":
      return withOptionalQuery(
        "/项目经营",
        mergeContextQuery({ projectId: recordId, tab: ctx?.tab }, ctx)
      );

    // 6 类抽屉 / 全屏详情型工作台：统一 ?recordId=<id> 深链
    case "clearing":
    case "clearing_case":
    case "清分":
    case "清分工作台":
    case "清分事项":
      return withOptionalQuery(
        "/清分工作台",
        mergeContextQuery(
          {
            recordId,
            projectId: ctx?.projectId
          },
          ctx
        )
      );

    case "company_transfer":
    case "company_transfer_event":
    case "公司互转":
    case "公司互转台账":
      return withOptionalQuery(
        "/公司互转台账",
        mergeContextQuery(
          {
            recordId,
            projectId: ctx?.projectId
          },
          ctx
        )
      );

    case "project_fund_dispute":
    case "fund_dispute":
    case "一般争议资金":
    case "争议冻结资金":
      return withOptionalQuery(
        "/一般争议资金",
        mergeContextQuery(
          {
            recordId,
            projectId: ctx?.projectId
          },
          ctx
        )
      );

    case "necessary_expense_reserve":
    case "expense_reserve":
    case "必要费用准备":
    case "收尾与质保预留金":
      return withOptionalQuery(
        "/必要费用准备",
        mergeContextQuery(
          {
            recordId,
            projectId: ctx?.projectId
          },
          ctx
        )
      );

    case "history_expense":
    case "history_expense_batch":
    case "历史费用核实入账":
    case "历史费用":
      return withOptionalQuery(
        "/历史费用核实入账",
        mergeContextQuery(
          {
            recordId,
            projectId: ctx?.projectId,
            companyEntityId: ctx?.companyEntityId
          },
          ctx
        )
      );

    case "fund_execution":
    case "fund_execution_case":
    case "资金执行案件":
    case "资金执行":
      return withOptionalQuery(
        "/资金执行案件",
        mergeContextQuery(
          {
            recordId,
            projectId: ctx?.projectId
          },
          ctx
        )
      );

    default:
      return null;
  }
}

/**
 * 校验站内相对路由路径是否安全（必须以单个 "/" 开头，拒绝协议相对 "//"、外链及控制字符）。
 */
export function normalizeSafeInternalRoutePath(
  path: string | null | undefined
): string | null {
  if (typeof path !== "string") {
    return null;
  }
  const trimmed = path.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  if (/[\r\n\\]/u.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * 解析资料库归档行对应的业务原单或工作台路由。
 * - 优先使用后端返回的站内安全 targetPath（打通零采/综采/费用/项目支出/合同/结算/付款直达原单）；
 * - 兼容未返回 targetPath 的历史数据：合同/结算/合同付款直达详情页，其余安全导航至对应工作台，杜绝 403/404 死链。
 */
export function resolveArchiveBusinessRecordRoute(row: {
  targetPath?: string | null;
  documentType?: string | null;
  businessRef?: string | null;
  contractId?: string | null;
}): RouteLocationRaw | null {
  const directTargetPath = normalizeSafeInternalRoutePath(row.targetPath);
  if (directTargetPath) {
    return directTargetPath;
  }
  const docType = normalizeText(row.documentType);
  const rawRef = typeof row.businessRef === "string" ? row.businessRef.trim() : "";
  const primaryRef = rawRef.split(/\s*\/\s*/)[0]?.trim() ?? "";

  if (docType.includes("合同")) {
    const targetId = normalizeId(row.contractId) || normalizeId(primaryRef);
    return targetId ? resolveBusinessRecordRoute("contract", targetId) : null;
  }
  if (docType.includes("结算")) {
    return primaryRef ? resolveBusinessRecordRoute("settlement", primaryRef) : null;
  }
  if (
    docType.includes("项目支出") ||
    docType === "报销凭证 pdf" ||
    docType === "零星采购凭证 pdf" ||
    docType === "报销pdf留档" ||
    docType === "零星采购pdf留档"
  ) {
    return "/项目经营";
  }
  if (docType.includes("零星") && docType.includes("付款")) {
    return { path: "/零星采购工作台", query: { tab: "payments" } };
  }
  if (docType.includes("零星") || (docType.includes("采购") && primaryRef.toUpperCase().startsWith("LX"))) {
    return "/零星采购工作台";
  }
  if (docType.includes("综合采购")) {
    return "/综合采购申请";
  }
  if (docType.includes("费用") || docType.includes("报销")) {
    return "/费用与报销工作台";
  }
  if (docType.includes("付款")) {
    return primaryRef ? resolveBusinessRecordRoute("payment", primaryRef) : null;
  }
  if (row.contractId) {
    return resolveBusinessRecordRoute("contract", row.contractId);
  }
  return null;
}

const CODE_CAPABLE_AUDIT_DETAIL_TYPES = new Set([
  "contract",
  "contract_version",
  "合同",
  "合同业务",
  "合同版本",
  "settlement",
  "结算",
  "结算业务",
  "payment",
  "payment_request",
  "project_fund_plan",
  "付款",
  "付款业务",
  "项目资金计划"
]);

/**
 * 解析审计日志行的业务跳转目标：
 * - 硬删除草稿动作（记录已不存在）返回 null，保持纯文本降级；
 * - 非脱敏记录优先使用后端返回的站内安全 targetPath（直达费用/采购/资金/合同等具体原单）；
 * - 未返回 targetPath 时，仅对支持按编号/ID 双向解析的类型（合同/结算/合同付款）在存在真实对象标识时直达详情页；
 * - 其余脱敏为“相关业务”或仅持编号的业务类型，按业务类型直达对应业务工作台，登录/系统安全/未知类型返回 null。
 */
export function resolveAuditBusinessRoute(row: {
  targetPath?: string | null;
  action?: string | null;
  businessType?: string | null;
  businessTarget?: string | null;
}): RouteLocationRaw | null {
  const normalizedAction = normalizeText(row.action);
  if (normalizedAction.includes("删除") && normalizedAction.includes("草稿")) {
    return null;
  }

  const targetTrimmed = typeof row.businessTarget === "string" ? row.businessTarget.trim() : "";
  if (!targetTrimmed || targetTrimmed === "—" || targetTrimmed === "-" || targetTrimmed === "已删除草稿") {
    return null;
  }

  if (targetTrimmed !== "相关业务") {
    const directTargetPath = normalizeSafeInternalRoutePath(row.targetPath);
    if (directTargetPath) {
      return directTargetPath;
    }
  }

  const normalizedType = normalizeText(row.businessType);
  if (!normalizedType) return null;

  if (CODE_CAPABLE_AUDIT_DETAIL_TYPES.has(normalizedType)) {
    const direct = resolveBusinessRecordRoute(row.businessType, row.businessTarget);
    if (direct) {
      return direct;
    }
  }

  switch (normalizedType) {
    case "合同":
    case "合同业务":
    case "合同版本":
    case "税务事实修订":
    case "税务修订":
    case "contract_tax_fact_revision":
      return "/合同工作台";
    case "历史合同接管":
    case "历史合同接管台账":
      return "/历史合同接管";
    case "结算":
    case "结算业务":
    case "结算导入":
    case "结算草稿":
      return "/结算工作台";
    case "付款":
    case "付款业务":
      return "/付款工作台";
    case "项目资金计划":
    case "资金计划":
      return "/项目资金计划";
    case "费用申请":
    case "费用与报销":
      return "/费用与报销工作台";
    case "综合采购":
    case "综合采购申请":
      return "/综合采购申请";
    case "零星采购":
      return "/零星采购工作台";
    case "零采付款":
    case "零星材料付款":
      return { path: "/零星采购工作台", query: { tab: "payments" } };
    case "资金余额核对":
    case "资金余额复核":
      return "/资金账户";
    case "审批事项":
      return "/审批中心";
    case "历史经营接管批次":
      return "/历史经营接管";
    case "业主结算":
    case "经营投影":
    case "项目经营汇总":
    case "operating_projection":
      return "/项目经营";
    case "文件":
      return "/资料库";
    default:
      return null;
  }
}

/**
 * 将 RouteLocationRaw 转为规范的站内相对 href 字符串（用于无 router 实例或单测兜底）。
 */
export function stringifyRouteLocation(to: RouteLocationRaw): string {
  if (typeof to === "string") {
    return to;
  }
  const path = "path" in to && typeof to.path === "string" ? to.path : "";
  if (!path) {
    return "";
  }
  const params = new URLSearchParams();
  const query = "query" in to ? to.query : undefined;
  if (query && typeof query === "object") {
    for (const [key, value] of Object.entries(query)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== null && item !== undefined) {
            params.append(key, String(item));
          }
        }
      } else if (value !== null && value !== undefined && String(value) !== "") {
        params.set(key, String(value));
      }
    }
  }
  const hash = "hash" in to && typeof to.hash === "string" ? to.hash : "";
  const queryString = params.toString();
  return `${path}${queryString ? `?${queryString}` : ""}${hash}`;
}
