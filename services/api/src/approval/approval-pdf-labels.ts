/**
 * 审批单 PDF 统一中文词典与英文泄露防护。
 *
 * 目标：所有由系统枚举/代码生成的审批单展示文案一律输出规范中文，
 * 严禁将数据库枚举（如 bank_transfer、deputy_general_manager、reimbursement）
 * 或原始 UUID 直接打印到正式审批单上。
 */

export const APPROVAL_PDF_ROLE_LABELS: Record<string, string> = {
  chairman: "董事长",
  general_manager: "总经理",
  managing_director: "董事长/总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同部主管",
  contract_staff: "合同员",
  budget_director: "预算部主管",
  budget_staff: "预算员",
  finance_director: "财务主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  material_director: "物资部主管",
  material_staff: "物资员",
  engineering_department_director: "公司工程技术部部长",
  engineering_department_member: "公司工程技术部成员",
  engineering_director: "项目总工",
  engineering_foreman: "工长",
  engineering_tech: "施工员",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  employee: "员工",
  super_admin: "系统管理员"
};

export const APPROVAL_PDF_ACTION_LABELS: Record<string, string> = {
  submit: "提交",
  approve: "通过",
  reject: "驳回",
  reject_previous: "退回上一节点",
  return_to_previous: "退回上一节点",
  return_to_applicant: "退回申请人",
  withdraw: "撤回",
  void: "作废",
  transfer: "转交",
  delegate: "委托",
  remind: "催办",
  node_skipped: "自动跳过",
  payer_changed_reapproval: "变更付款主体重审"
};

export const APPROVAL_PDF_PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank_transfer: "银行转账",
  public_bank: "对公银行转账",
  corporate_transfer: "对公银行转账",
  corporate_bank: "对公银行转账",
  personal_bank: "对私银行转账",
  personal_transfer: "对私银行转账",
  online_banking: "网银转账",
  cash: "现金",
  public_cash: "对公现金",
  wechat: "微信",
  wechat_pay: "微信支付",
  alipay: "支付宝",
  check: "支票",
  cheque: "支票",
  bill: "汇票",
  bank_acceptance: "银行承兑汇票",
  commercial_acceptance: "商业承兑汇票",
  offset: "往来抵扣",
  other: "其他方式"
};

export const APPROVAL_PDF_CONTRACT_TYPE_LABELS: Record<string, string> = {
  material_purchase: "材料采购",
  equipment_rental: "机械租赁",
  labor_subcontract: "劳务分包",
  professional_subcontract: "专业分包",
  generic_contract: "其他合同",
  general_settlement: "其他合同",
  general_direct_payment: "直接付款合同",
  direct_payment: "直接付款合同",
  other: "其他合同"
};

export const APPROVAL_PDF_INCIDENTAL_CATEGORY_LABELS: Record<string, string> = {
  temporary_service: "非材料临时服务",
  temporary_machinery_shift: "临时机械台班",
  sporadic_labor: "零星用工",
  other_incidental: "其他非材料临时费用"
};

export const APPROVAL_PDF_SPOT_PAYMENT_TYPE_LABELS: Record<string, string> = {
  company_direct: "公司直付",
  handler_reimbursement: "经办人垫付报回",
  supplier_direct: "直付供应商"
};

export const APPROVAL_PDF_CLAIM_TYPE_LABELS: Record<string, string> = {
  reimbursement: "费用报销",
  loan: "员工借款",
  incidental_expense: "零星费用支付"
};

export const APPROVAL_PDF_EXPENSE_CATEGORY_LABELS: Record<string, string> = {
  travel: "差旅费",
  accommodation: "住宿费",
  transportation: "交通费",
  fuel: "加油费",
  meal: "餐费",
  office: "办公费",
  office_supplies: "办公用品",
  communication: "通讯费",
  hospitality: "业务招待费",
  site_expense: "现场费用",
  temporary_service: "非材料临时服务",
  temporary_machinery_shift: "临时机械台班",
  sporadic_labor: "零星用工",
  other_incidental: "其他临时费用",
  other: "其他费用"
};

const ALL_ENUM_LABELS: Record<string, string> = {
  ...APPROVAL_PDF_ROLE_LABELS,
  ...APPROVAL_PDF_ACTION_LABELS,
  ...APPROVAL_PDF_PAYMENT_METHOD_LABELS,
  ...APPROVAL_PDF_CONTRACT_TYPE_LABELS,
  ...APPROVAL_PDF_INCIDENTAL_CATEGORY_LABELS,
  ...APPROVAL_PDF_SPOT_PAYMENT_TYPE_LABELS,
  ...APPROVAL_PDF_CLAIM_TYPE_LABELS,
  ...APPROVAL_PDF_EXPENSE_CATEGORY_LABELS,
  in_progress: "审批中",
  approval_pending: "审批中",
  approved: "已审批通过",
  approved_pending_payment: "已审批待付款",
  partially_paid: "部分已付款",
  paid: "已付款",
  settled: "已结清",
  returned: "已退回",
  rejected: "已驳回",
  withdrawn: "已撤回",
  voided: "已作废",
  invalidated: "已失效",
  draft: "草稿",
  confirmed: "已确认",
  effective: "已生效",
  inflow: "收入",
  outflow: "支出",
  our_company: "我方公司主体",
  affiliate: "挂靠/合作主体",
  company_daily: "公司日常",
  project: "项目支出",
  fixed: "固定合同额",
  uncapped: "无固定总价",
  unlimited: "无固定总价",
  settlement: "结算付款",
  signed_settlement: "已签结算付款",
  contract_advance: "合同预付款",
  contract_due: "合同约定付款",
  no_invoice: "无票",
  vat_special: "增值税专用发票",
  vat_normal: "增值税普通发票",
  normal_invoice: "普通发票",
  special_invoice: "专用发票"
};

const RAW_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const RAW_SNAKE_ENUM_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u;
const RAW_LOWER_WORD_PATTERN = /^[a-z]{3,}$/u;

export function approvalPdfRoleLabel(key: string | null | undefined): string {
  const normalized = key?.trim();
  if (!normalized) return "审批岗位";
  return APPROVAL_PDF_ROLE_LABELS[normalized] ?? sanitizeApprovalPdfValue(normalized, "审批岗位");
}

export function approvalPdfActionLabel(action: string | null | undefined): string {
  const normalized = action?.trim();
  if (!normalized) return "办理";
  return APPROVAL_PDF_ACTION_LABELS[normalized] ?? sanitizeApprovalPdfValue(normalized, "办理");
}

export function approvalPdfPaymentMethodLabel(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "—";
  const lower = normalized.toLowerCase();
  if (APPROVAL_PDF_PAYMENT_METHOD_LABELS[lower]) {
    return APPROVAL_PDF_PAYMENT_METHOD_LABELS[lower];
  }
  return sanitizeApprovalPdfValue(normalized, "其他方式");
}

export function approvalPdfContractTypeLabel(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "—";
  const lower = normalized.toLowerCase();
  return APPROVAL_PDF_CONTRACT_TYPE_LABELS[lower] ?? sanitizeApprovalPdfValue(normalized, "其他合同");
}

export function approvalPdfIncidentalCategoryLabel(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "";
  const lower = normalized.toLowerCase();
  return APPROVAL_PDF_INCIDENTAL_CATEGORY_LABELS[lower] ?? sanitizeApprovalPdfValue(normalized, "其他非材料临时费用");
}

export function approvalPdfSpotPaymentTypeLabel(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "未选择";
  const lower = normalized.toLowerCase();
  return APPROVAL_PDF_SPOT_PAYMENT_TYPE_LABELS[lower] ?? sanitizeApprovalPdfValue(normalized, "未选择");
}

export function approvalPdfExpenseCategoryLabel(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) return "其他费用";
  const lower = normalized.toLowerCase();
  return APPROVAL_PDF_EXPENSE_CATEGORY_LABELS[lower] ?? sanitizeApprovalPdfValue(normalized, "其他费用");
}

/**
 * 清洗系统字段值：翻译已知枚举、拦截裸露的 snake_case 代号或纯 UUID，
 * 保留中文、金额、日期以及合法的业务单号/规格型号（如 FK-2026-0418、C30）。
 */
export function sanitizeApprovalPdfValue(value: string | null | undefined, fallback = "—"): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(ALL_ENUM_LABELS, lower)) {
    return ALL_ENUM_LABELS[lower];
  }
  if (RAW_UUID_PATTERN.test(trimmed)) {
    return fallback;
  }
  if (RAW_SNAKE_ENUM_PATTERN.test(trimmed)) {
    return fallback;
  }
  if (RAW_LOWER_WORD_PATTERN.test(trimmed)) {
    return fallback;
  }
  // 替换文本中夹带的常见系统英文枚举词（例如「孙浩；bank_transfer」->「孙浩；银行转账」）。
  return trimmed
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gu, (token) => ALL_ENUM_LABELS[token] ?? fallback)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, "系统留存件");
}

const KNOWN_LEAKED_SINGLE_WORDS = new Set([
  "cash",
  "wechat",
  "alipay",
  "reimbursement",
  "loan",
  "draft",
  "approved",
  "rejected",
  "returned",
  "withdrawn",
  "voided",
  "pending",
  "effective",
  "confirmed",
  "inflow",
  "outflow",
  "chairman",
  "employee",
  "affiliate",
  "fixed",
  "uncapped",
  "settlement",
  "submit",
  "approve",
  "reject",
  "transfer",
  "delegate"
]);

/**
 * 自动化防线：检测渲染后的审批单文本中是否泄露了内部英文枚举或 UUID。
 * 合法单据编号（如 FK-2026-001）与规格型号（如 C30、HRB400）不会误报。
 */
export function detectUnexpectedEnglishTokens(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gu)) {
    found.add(match[0]);
  }
  for (const match of text.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu)) {
    found.add(match[0]);
  }
  for (const match of text.matchAll(/\b[a-z]{4,}\b/gu)) {
    if (KNOWN_LEAKED_SINGLE_WORDS.has(match[0])) {
      found.add(match[0]);
    }
  }
  return [...found];
}
