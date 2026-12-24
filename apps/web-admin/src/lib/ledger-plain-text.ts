import type { RoleKey } from "@jiangkong/shared-domain";

/** 全站台账统一“当前待办人”列标题 */
export const LEDGER_PENDING_HANDLER_COLUMN_TITLE = "当前待办人" as const;

export const LEDGER_ROLE_LABELS: Readonly<Record<RoleKey, string>> = Object.freeze({
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同主管",
  contract_staff: "合同专员",
  budget_director: "预算主管",
  budget_staff: "预算专员",
  finance_director: "财务主管",
  finance_accountant: "会计",
  finance_staff: "出纳",
  material_director: "材料主管",
  material_staff: "材料专员",
  engineering_department_director: "工程部主管",
  engineering_department_member: "工程部成员",
  engineering_director: "工程主管",
  engineering_foreman: "施工员",
  engineering_tech: "技术负责人",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部职员",
  employee: "普通员工",
  super_admin: "系统管理员"
});

/** 含下划线的英文状态/流程枚举词典（可安全在任意展示句中替换，不会误伤业务编号与正常文本） */
const SNAKE_CASE_WORKFLOW_TOKEN_LABELS: Readonly<Record<string, string>> = Object.freeze({
  approval_pending: "审批中",
  pending_approval: "待审批",
  in_approval: "审批中",
  in_progress: "办理中",
  pending_review: "待审核",
  pending_finance: "待财务审核",
  pending_payment: "待付款",
  approved_pending_payment: "已审批待付款",
  approved_pending_archive: "已批待归档",
  approved_pending_seal: "已批待用印",
  approved_pending_disbursement: "已批待放款",
  approval_rejected: "审批驳回",
  in_seal: "用印中",
  seal_approved_pending_archive: "已用印待归档",
  partially_paid: "部分已付",
  partially_disbursed: "部分已放款",
  offset_completed: "已冲账结清",
  pending_seal: "待用印",
  pending_archive: "待归档",
  pending_archive_confirm: "待归档确认",
  archive_pending: "待归档确认",
  pending_generation: "签批文件生成中",
  pending_finance_review: "待财务复核",
  pending_contract_confirmation: "待主管确认",
  pending_reconciliation: "待对账核实",
  pending_confirm: "待确认",
  pending_disbursement: "待放款",
  payment_blocked: "付款已阻塞",
  returned_for_revision: "退回待修改",
  returned_to_applicant: "退回申请人修改",
  withdrawn_for_revision: "已撤回待修改",
  scheduled_active: "生效中",
  scheduled_inactive: "未生效",
  vat_special: "增值税专用发票",
  vat_general: "增值税普通发票",
  spot_purchase: "零星采购",
  return_to_applicant: "退回修改",
  transfer_approval: "转办审批",
  delegate_approval: "委托代办",
  needs_supplement: "待补充资料",
  direct_v2: "直接录入",
  real_application: "采购申请",
  real_payment: "采购付款",
  company_direct: "公司直付",
  handler_reimbursement: "经办人报销",
  public_cash: "公账现金",
  company_daily: "公司日常",
  incidental_expense: "零星费用",
  temporary_service: "临时服务",
  temporary_machinery_shift: "临时机械台班",
  sporadic_labor: "零星用工",
  other_incidental: "其他零星费用",
  signed_not_started: "已签未开工",
  not_started: "未开工",
  payment_execution: "待付款执行",
  contract_takeover: "历史合同接管",
  long_running: "办理较久"
});

/** 单词级英文状态枚举（仅当整段展示文本本身就是该枚举值时替换，避免误伤人名/文件名/业务备注） */
const EXACT_STATUS_TOKEN_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ...SNAKE_CASE_WORKFLOW_TOKEN_LABELS,
  draft: "草稿",
  submitted: "已提交",
  pending: "待处理",
  approved: "已审批",
  rejected: "已驳回",
  returned: "已退回",
  withdrawn: "已撤回",
  confirmed: "已确认",
  effective: "已生效",
  paid: "已付款",
  disbursed: "已放款",
  cancelled: "已作废",
  canceled: "已作废",
  voided: "已作废",
  abandoned: "已放弃",
  superseded: "已被新版替代",
  revoked: "已撤销",
  stopped: "已停止",
  discarded: "已丢弃",
  deleting: "删除中",
  reversed: "已红冲",
  closed: "已完成",
  completed: "已完成",
  suspended: "已暂停",
  terminated: "已终止",
  disputed: "争议中",
  performing: "履约中",
  overdue: "已超期",
  blocked: "已阻塞",
  active: "进行中",
  ended: "已结束",
  stale: "长期未推进",
  approve: "同意通过",
  reject: "驳回",
  withdraw: "撤回",
  remind: "催办提醒",
  transfer: "转办",
  delegate: "委托代办",
  reimbursement: "报销",
  loan: "借款",
  approval: "待审批",
  archive: "待归档",
  procurement: "采购处理",
  blocker: "待处理阻塞"
});

const INLINE_ENGLISH_TOKEN_MAP: Readonly<Record<string, string>> = Object.freeze({
  ...LEDGER_ROLE_LABELS,
  ...SNAKE_CASE_WORKFLOW_TOKEN_LABELS
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const INLINE_ENGLISH_TOKEN_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_-])(${Object.keys(INLINE_ENGLISH_TOKEN_MAP)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|")})(?![A-Za-z0-9_.-])`,
  "gu"
);

const TECHNICAL_JARGON_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/或签审批/gu, "任一人审批"],
  [/或签/gu, "任一人审批"],
  [/并联审批/gu, "多人审批"],
  [/并联完成/gu, "已批"],
  [/当前办理节点/gu, "当前待办人"],
  [/当前节点/gu, "当前待办人"],
  [/节点办理人/gu, "待办人"],
  [/待办工作项/gu, "待办事项"],
  [/工作项/gu, "待办事项"],
  [/事实确认/gu, "信息确认"],
  [/事实链/gu, "业务记录"],
  [/审批实例/gu, "审批单"]
];

const PLACEHOLDER_ONLY_TEXTS = new Set(["", "-", "--", "—", "暂无"]);

/** 将岗位英文标识转换为中文岗位名称 */
export function formatLedgerRoleLabel(
  roleKey: string | null | undefined,
  fallback = "—"
): string {
  if (typeof roleKey !== "string") return fallback;
  const trimmed = roleKey.trim();
  if (!trimmed) return fallback;
  const mapped = LEDGER_ROLE_LABELS[trimmed as RoleKey];
  if (mapped) return mapped;
  return sanitizeLedgerDisplayText(trimmed, fallback);
}

const RAW_ENGLISH_TECHNICAL_TOKEN = /^[a-z][a-z0-9_.-]*$/u;

/** 将英文状态/流程枚举转换为通俗中文；未知裸英文技术码统一回落为 fallback */
export function formatLedgerStatusToken(
  token: string | null | undefined,
  fallback = "—"
): string {
  if (typeof token !== "string") return fallback;
  const trimmed = token.trim();
  if (!trimmed) return fallback;
  const exact = EXACT_STATUS_TOKEN_LABELS[trimmed.toLowerCase()];
  if (exact) return exact;
  const sanitized = sanitizeLedgerDisplayText(trimmed, fallback);
  if (RAW_ENGLISH_TECHNICAL_TOKEN.test(sanitized)) return fallback;
  return sanitized;
}

/**
 * 清洗台账单元格展示文案：
 * - 将残留英文岗位键（如 general_manager / chairman）映射为中文岗位名；
 * - 将残留英文流程/状态枚举（如 approval_pending、in_progress、pending_review、direct_v2）映射为通俗中文；
 * - 将技术/系统术语（如 或签、并联审批、并联完成、当前节点）规范为通俗中文；
 * - 完整保留合法业务编号（如 BX-20261215-007、CJ20261216-001）、金额符号 ¥、数字与用户输入内容。
 */
export function sanitizeLedgerDisplayText(
  text: string | null | undefined,
  fallback = ""
): string {
  if (typeof text !== "string") return fallback;
  const trimmed = text.trim();
  if (!trimmed) return fallback;

  const exactStatus = EXACT_STATUS_TOKEN_LABELS[trimmed.toLowerCase()];
  if (exactStatus) {
    return exactStatus;
  }

  let result = trimmed.replace(INLINE_ENGLISH_TOKEN_PATTERN, (matched) => {
    return INLINE_ENGLISH_TOKEN_MAP[matched] ?? matched;
  });

  for (const [pattern, replacement] of TECHNICAL_JARGON_REPLACEMENTS) {
    result = result.replace(pattern, replacement);
  }

  result = result.replace(/\s{2,}/gu, " ").trim();
  return result || fallback;
}

/** 清洗并去重待办人姓名列表，过滤空值与占位横线 */
export function sanitizeLedgerNameList(
  names: ReadonlyArray<string | null | undefined> | null | undefined
): string[] {
  if (!Array.isArray(names) || names.length === 0) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of names) {
    const normalized = sanitizeLedgerDisplayText(raw, "");
    if (!normalized || PLACEHOLDER_ONLY_TEXTS.has(normalized)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    cleaned.push(normalized);
  }
  return cleaned;
}
