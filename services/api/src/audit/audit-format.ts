import {
  DRAFT_DELETION_ACTION_LABELS,
  EXTRA_AUDIT_ACTION_LABELS,
  EXTRA_AUDIT_BUSINESS_TYPE_LABELS,
  FILE_DOWNLOAD_AUDIT_ACTION_LABELS
} from "./audit-action-labels";

export { DRAFT_DELETION_ACTION_LABELS, FILE_DOWNLOAD_AUDIT_ACTION_LABELS };

export type AuditActionCategory = "all" | "login" | "approval" | "file" | "security";

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "contract.rich_body.generate": "生成合同正文",
  "contract.rich_body.save": "保存合同正文",
  "contract.rich_body.pdf": "生成合同正文 PDF",
  "contract.pdf_archive.generate": "生成合同归档 PDF",
  "settlement.pdf_archive.generate": "生成结算归档 PDF",
  "payment.pdf_archive.record": "登记付款入账凭证 PDF",
  "project_expense.finance_pdf.archive": "生成项目费用财务入账凭证 PDF",
  "expense_claim.reimbursement.final_pdf.archive": "生成报销付讫凭证 PDF",
  "expense_claim.loan.final_pdf.archive": "生成暂支放款凭证 PDF",
  "company_transfer.settled_return": "登记代还到账后退款或退回",
  "fund_account.opening.register": "登记资金期初余额",
  "fund_account.correction.request": "申请余额核对更正",
  "fund_account.correction.withdraw": "撤回余额核对更正",
  "fund_account.correction.return": "退回余额核对更正",
  "fund_account.correction.confirm": "复核余额核对更正",
  "fund_account.bank_fee.register": "登记公司银行手续费",
  "fund_account.bank_fee.register_attached": "随单登记公司银行手续费",
  "fund_account.bank_fee.confirm": "复核生效银行手续费",
  "fund_account.bank_fee.return": "退回银行手续费",
  "fund_account.bank_fee.resubmit": "重提银行手续费",
  "fund_account.bank_fee.cancel": "放弃银行手续费",
  "fund_account.bank_fee.reverse": "冲销作废银行手续费",
  "fund_account.bank_fee.reverse_attached": "随原单冲销作废银行手续费",
  ...DRAFT_DELETION_ACTION_LABELS,
  ...FILE_DOWNLOAD_AUDIT_ACTION_LABELS,
  "security.mass_download_alert": "异常批量下载实时告警",
  "system.write_freeze.state": "调整系统写入冻结状态",
  "auth.login": "登录系统",
  "auth.login.failed": "登录验证失败",
  "auth.login.2fa_challenged": "触发高权限陌生设备短信二次验证",
  "auth.login.2fa_verified": "通过高权限短信二次验证登录",
  "auth.session.refresh": "刷新登录会话",
  "auth.session.replay_detected": "检测到异常重复登录并退出相关设备",
  "auth.session.revoke": "下线指定登录设备",
  "auth.session.revoke_others": "一键下线其他所有设备",
  "auth.screen.unlock": "空闲锁屏密码解锁",
  "auth.application.login": "登录本人入职申请",
  "auth.logout": "退出登录",
  "contract.counterparty_statement.view": "查阅工程款对账单",
  "payment.capacity.recheck": "重校付款容量",
  "payment.capacity.blocked": "付款容量不足拦截",
  "payment.approval.approve": "批准付款申请",
  "payment.approval.reject": "驳回付款申请",
  "payment.execution.record": "登记实际付款",
  "contract.approval.approve": "批准合同审批",
  "contract.approval.reject": "驳回合同审批",
  "contract.archive.confirm": "确认合同归档生效",
  "settlement.approval.approve": "批准结算审批",
  "settlement.approval.reject": "驳回结算审批",
  "settlement.archive.confirm": "确认结算归档生效",
  "permission.change": "权限变更",
  "project.owner_settlement.record": "登记业主结算",
  "project.construction_payment_correction.request": "提出施工企业付款更正",
  "project.construction_payment_correction.confirm": "确认施工企业付款更正",
  "password.change": "密码变更",
  "employee.registration.submit": "提交入职申请",
  "employee.registration.resubmit": "重新提交入职申请",
  "employee.registration.approve": "批准员工入职",
  "employee.registration.refer": "转交董事长审核入职",
  "employee.registration.return": "退回入职申请",
  "employee.registration.password_reset": "重置申请人临时密码",
  "employee.registration.password_change": "申请人设置本人密码",
  "employee.registration.sms_reset": "申请人通过短信找回密码",
  "auth.password.admin_reset": "管理员重置临时密码",
  "auth.password.sms_reset": "通过短信找回密码",
  "auth.password.recovery_code": "通过恢复码找回密码",
  "auth.recovery_code.generate": "生成本人恢复码",
  "delegation.create": "创建委托",
  "delegation.revoke": "撤销委托",
  "integration.jxc.sso_ticket": "免密跳转建材进销存系统",
  ...EXTRA_AUDIT_ACTION_LABELS
};

export const AUDIT_BUSINESS_TYPE_LABELS: Record<string, string> = {
  fund_account_balance: "资金余额核对",
  bank_fee_registration: "公司银行手续费",
  expense_claim: "费用申请",
  general_procurement: "综合采购",
  spot_procurement: "零星采购",
  spot_procurement_payment: "零采付款",
  contract_tax_fact_revision: "税务修订",
  operating_takeover_batch: "历史经营接管批次",
  employee_registration: "员工入职申请",
  user: "人员账号",
  approval_instance: "审批事项",
  approval_form_batch: "审批单批量合并",
  contract: "合同",
  contract_takeover: "历史合同接管",
  contract_takeover_ledger: "历史合同接管台账",
  contract_ledger: "合同关联台账",
  contract_bill: "合同清单",
  contract_version: "合同版本",
  project: "项目档案",
  project_expense_request: "项目费用申请",
  file: "文件",
  file_object: "文件",
  file_package: "多文件打包",
  payment: "付款",
  payment_request: "付款申请",
  payment_ledger: "付款台账",
  expense_claim_ledger: "费用与报销台账",
  general_procurement_ledger: "综合采购台账",
  spot_procurement_ledger: "零星采购台账",
  operating_projection: "项目经营汇总",
  project_owner_settlement_entry: "业主结算",
  settlement: "结算",
  settlement_ledger: "结算台账",
  signed_settlement_ledger: "已签结算台账",
  settlement_import: "结算导入",
  settlement_draft: "结算草稿",
  fund_flow: "资金流水",
  fund_account_ledger: "资金账户业务明细账",
  company_transfer: "公司互转",
  jxc_integration: "建材进销存集成",
  operational_write_freeze: "系统写入冻结保护",
  ...EXTRA_AUDIT_BUSINESS_TYPE_LABELS
};

const ACTION_DOMAIN_PREFIX_LABELS: Array<[string, string]> = [
  ["contract_takeover", "历史合同接管"],
  ["contract_legacy_debt_offset", "老项目旧欠抵扣"],
  ["external_contract_application", "表外/对上合同"],
  ["contract_number_rule", "合同编号规则"],
  ["contract_layout", "合同版式模板"],
  ["contract_template", "合同模板"],
  ["contract", "合同"],
  ["settlement_template", "结算模板"],
  ["settlement", "结算"],
  ["payment_plan", "项目资金计划"],
  ["payment", "付款"],
  ["expense_claim", "费用报销/借款"],
  ["incidental_expense", "零星杂费"],
  ["spot_procurement", "零星采购"],
  ["actual_purchase_batch", "实采批次"],
  ["general_procurement", "综合采购"],
  ["temporary_contract_advance", "待补合同暂付款"],
  ["project_expense", "项目支出"],
  ["project_close", "项目收口与盈亏"],
  ["project_fund_dispute", "一般争议资金"],
  ["necessary_expense_reserve", "必要费用准备"],
  ["project", "项目"],
  ["fund_account", "资金账户"],
  ["fund_execution", "资金执行"],
  ["fund_movement", "资金移动"],
  ["company_transfer", "公司互转"],
  ["company_entity", "我方公司"],
  ["company_history_expense", "公司历史费用"],
  ["history_expense", "历史费用核实"],
  ["business_party", "合作单位"],
  ["outbound_loan_write_off", "坏账核销"],
  ["outbound_loan", "对外出借"],
  ["loan_bilateral_offset", "借款双向互抵"],
  ["offline_paid_backfill", "线下已付补录"],
  ["operating_cost_attribution", "成本归属"],
  ["operating_takeover", "历史经营接管"],
  ["clearing", "清分"],
  ["affiliate_clearing_authority", "挂靠清分"],
  ["permission", "权限管理"],
  ["personnel", "人员管理"],
  ["employee.registration", "员工入职"],
  ["approval.delegation", "审批委托"],
  ["delegation", "审批委托"],
  ["approval", "审批"],
  ["finance_reports", "财务报表"],
  ["file", "私有文件"],
  ["archive", "电子档案"],
  ["auth", "账号与登录"]
];

const ACTION_VERB_LABELS: Record<string, string> = {
  create: "新增",
  update: "修改",
  save: "保存",
  delete: "删除",
  submit: "提交",
  resubmit: "重新提交",
  approve: "批准",
  reject: "驳回",
  reject_previous: "退回上一环节",
  return: "退回",
  return_to_previous: "退回上一环节",
  return_to_applicant: "退回经办人",
  withdraw: "撤回",
  confirm: "确认",
  attest: "复核确认",
  activate: "启用",
  disable: "停用",
  enable: "启用",
  abandon: "放弃",
  void: "作废",
  cancel: "作废",
  reverse: "冲销",
  compensate: "冲销",
  record: "登记",
  execute: "执行",
  upload: "上传",
  download: "下载",
  read: "查阅",
  preview: "预览",
  export: "导出",
  attach: "补充附件",
  remove: "移除",
  release: "释放",
  reserve: "预占",
  close: "完结",
  revoke: "撤销",
  denied: "权限拦截"
};

const DENIED_REASON_LABELS: Record<string, string> = {
  access_denied: "无权访问该资料",
  package_access_denied: "打包清单含无权访问的资料",
  signed_settlement_access_denied: "无权访问该已签结算附件",
  actor_inactive: "账号已停用或不存在",
  actual_actor_inactive: "操作账号已停用",
  must_change_password: "尚未修改初始密码",
  invalid_delegation: "委托已失效或范围不符",
  global_invoice_file_not_authorized: "无权访问该全局发票附件"
};

const DENIED_OPERATION_LABELS: Record<string, string> = {
  download_ticket: "申请下载",
  ticket_capability: "检查下载权限",
  presigned_download: "申请直链下载",
  download: "下载文件",
  package_capability: "检查打包下载权限",
  package_download: "打包下载",
  signed_settlement_ticket: "申请已签结算附件下载",
  signed_settlement_download: "下载已签结算附件"
};

export const AUDIT_FILE_ACTION_TOKENS = ["file", "archive", "pdf", "voucher", "download", "export"] as const;
export const AUDIT_SECURITY_ACTION_TOKENS = [
  "permission",
  "delegation",
  "password",
  "void",
  "reject",
  "security",
  "denied",
  "freeze",
  "abandon",
  "reverse",
  "cancel",
  "delete",
  "write_off",
  "replay"
] as const;

export function jsonObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

export function stringFromMetadata(metadata: Record<string, unknown>, key: string): string | undefined {
  const value = metadata[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function numberFromMetadata(metadata: Record<string, unknown>, key: string): number | undefined {
  const value = metadata[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function exportRowCountFromMetadata(metadata: Record<string, unknown>): number | undefined {
  return (
    numberFromMetadata(metadata, "exportedRows") ??
    numberFromMetadata(metadata, "rowCount") ??
    numberFromMetadata(metadata, "rows") ??
    numberFromMetadata(metadata, "count")
  );
}

export function formatBytesReadable(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.trunc(bytes)} B`;
}

export function normalizeAuditActionCategory(raw: string | undefined | null): AuditActionCategory {
  if (raw === "login" || raw === "approval" || raw === "file" || raw === "security") {
    return raw;
  }
  return "all";
}

export function matchesAuditActionCategory(action: string, category: AuditActionCategory): boolean {
  if (category === "all") return true;
  if (category === "login") return action.startsWith("auth.");
  if (category === "approval") {
    return (
      action.includes(".approval.") ||
      action.startsWith("approval.") ||
      action.startsWith("delegation.") ||
      /\.(approve|reject|reject_previous|return|return_to_previous|return_to_applicant|withdraw|submit|resubmit|attest|confirm)$/.test(action)
    );
  }
  if (category === "file") {
    return AUDIT_FILE_ACTION_TOKENS.some((token) => action.includes(token));
  }
  return AUDIT_SECURITY_ACTION_TOKENS.some((token) => action.includes(token));
}

export function resolveAuditActionKeysByLabelOrKeyword(text: string, exact = false): string[] {
  const needle = text.trim().toLowerCase();
  if (!needle) return [];
  const matches: string[] = [];
  for (const [key, label] of Object.entries(AUDIT_ACTION_LABELS)) {
    const normalizedLabel = label.toLowerCase();
    const normalizedKey = key.toLowerCase();
    if (exact ? normalizedLabel === needle || normalizedKey === needle : normalizedLabel.includes(needle) || normalizedKey.includes(needle)) {
      matches.push(key);
    }
  }
  return matches;
}

const LEGACY_AUDIT_BUSINESS_TYPE_LABELS: Record<string, readonly string[]> = {
  contract_tax_fact_revision: ["税务事实修订"],
  operating_projection: ["经营投影"]
};

export function resolveAuditBusinessTypeKeysByLabelOrKeyword(text: string, exact = false): string[] {
  const needle = text.trim().toLowerCase();
  if (!needle) return [];
  const matches: string[] = [];
  for (const [key, label] of Object.entries(AUDIT_BUSINESS_TYPE_LABELS)) {
    const candidates = [label, ...(LEGACY_AUDIT_BUSINESS_TYPE_LABELS[key] ?? [])].map((item) =>
      item.toLowerCase()
    );
    const normalizedKey = key.toLowerCase();
    const matched = exact
      ? normalizedKey === needle || candidates.some((candidate) => candidate === needle)
      : normalizedKey.includes(needle) || candidates.some((candidate) => candidate.includes(needle));
    if (matched) {
      matches.push(key);
    }
  }
  return matches;
}

export function resolveDeniedFileReasonLabel(reasonCode: string | undefined): string {
  if (!reasonCode) return "无权访问该资料";
  return DENIED_REASON_LABELS[reasonCode] ?? "无权访问该资料";
}

export function resolveAuditActionLabel(action: string): string {
  if (AUDIT_ACTION_LABELS[action]) return AUDIT_ACTION_LABELS[action];
  if (action.endsWith(".export")) return "导出业务台账";
  if (action.startsWith("auth.")) return "身份与登录操作";
  if (action.includes(".approval.approve")) return "审批通过";
  if (action.includes(".approval.reject")) return "审批驳回";
  if (action.includes(".approval.return")) return "审批退回";
  if (action.includes(".approval.withdraw")) return "审批撤回";
  if (action.includes(".approval.")) return "审批操作";

  const segments = action.split(".").filter(Boolean);
  const lastVerb = segments.length ? ACTION_VERB_LABELS[segments[segments.length - 1]!] : undefined;
  const domainMatch = ACTION_DOMAIN_PREFIX_LABELS.find(
    ([prefix]) => action === prefix || action.startsWith(`${prefix}.`)
  );
  if (domainMatch && lastVerb) {
    return `${domainMatch[1]}${lastVerb}`;
  }
  if (domainMatch) {
    return `${domainMatch[1]}操作`;
  }
  if (/file|archive|pdf|voucher|download/.test(action)) return "文件与归档操作";
  if (/permission|password|delegation|security/.test(action)) return "权限与安全操作";
  return "业务操作";
}

export function resolveAuditBusinessTypeLabel(value: string | null): string {
  if (!value) return "业务事项";
  if (AUDIT_BUSINESS_TYPE_LABELS[value]) return AUDIT_BUSINESS_TYPE_LABELS[value];
  if (value.startsWith("contract")) return "合同业务";
  if (value.startsWith("settlement")) return "结算业务";
  if (value.startsWith("payment")) return "付款业务";
  if (value.startsWith("fund_account") || value.startsWith("fund_")) return "资金业务";
  if (value.startsWith("project")) return "项目业务";
  if (value.startsWith("expense")) return "费用报销";
  if (value.startsWith("spot_procurement")) return "零星采购";
  if (value.startsWith("general_procurement")) return "综合采购";
  if (value.startsWith("outbound_loan") || value.startsWith("loan_")) return "对外出借";
  return "业务事项";
}

/**
 * Formats an audit row into a safe, plain-Chinese event description using ONLY
 * allowlisted business metadata fields (never exposing tokens, URLs, raw phones, or object keys).
 */
export function formatAuditPlainChineseSummary(input: {
  actor: string;
  action: string;
  actionLabel: string;
  businessTypeLabel: string;
  businessTarget: string;
  ipAddress: string;
  deviceLabel: string;
  metadata: Record<string, unknown>;
}): string {
  const { actor, action, actionLabel, businessTypeLabel, businessTarget, metadata } = input;

  if (action === "security.mass_download_alert") {
    const fileCount = numberFromMetadata(metadata, "fileCount");
    const totalBytes = numberFromMetadata(metadata, "totalBytes");
    const windowMinutes = numberFromMetadata(metadata, "windowMinutes") ?? 10;
    const sizeText = formatBytesReadable(totalBytes);
    const countText = fileCount !== undefined ? `${fileCount} 份文件` : "多份文件";
    return `安全告警：${actor} 在 ${windowMinutes} 分钟内高频下载 ${countText}${sizeText ? `（累计 ${sizeText}）` : ""}，已触发实时预警`;
  }

  if (action === "file.access.denied" || action === "file.download.denied") {
    const reasonText = resolveDeniedFileReasonLabel(stringFromMetadata(metadata, "reasonCode"));
    const operation = stringFromMetadata(metadata, "operation");
    const opText = operation ? (DENIED_OPERATION_LABELS[operation] ?? "访问文件") : "访问文件";
    const fileCount = numberFromMetadata(metadata, "fileCount");
    const countText = fileCount !== undefined && fileCount > 1 ? `（涉及 ${fileCount} 份）` : "";
    return `已拦截 ${actor} 的越权${opText}请求${countText}：${reasonText}`;
  }

  if (action === "permission.user.create" || action === "permission.user.update") {
    const targetName =
      stringFromMetadata(metadata, "targetUserName") ??
      stringFromMetadata(metadata, "userName") ??
      stringFromMetadata(metadata, "name");
    const departmentName = stringFromMetadata(metadata, "departmentName");
    const details = [targetName ? `人员：${targetName}` : "", departmentName ? `部门：${departmentName}` : ""]
      .filter(Boolean)
      .join("，");
    return `${actor} ${actionLabel}${details ? `（${details}）` : ""}`;
  }

  if (action === "permission.role.add" || action === "permission.role.remove") {
    const targetName =
      stringFromMetadata(metadata, "targetUserName") ??
      stringFromMetadata(metadata, "userName");
    const roleLabel =
      stringFromMetadata(metadata, "positionName") ??
      stringFromMetadata(metadata, "roleName") ??
      stringFromMetadata(metadata, "positionKey");
    const details = [targetName ? `人员：${targetName}` : "", roleLabel ? `岗位：${roleLabel}` : ""]
      .filter(Boolean)
      .join("，");
    return `${actor} ${actionLabel}${details ? `（${details}）` : ""}`;
  }

  if (action === "permission.department.create" || action === "permission.department.update") {
    const departmentName =
      stringFromMetadata(metadata, "departmentName") ??
      stringFromMetadata(metadata, "name");
    return `${actor} ${actionLabel}${departmentName ? `（${departmentName}）` : ""}`;
  }

  if (action === "auth.password.change" || action === "password.change") {
    return `${actor} 修改了本人登录密码`;
  }

  if (action === "auth.profile.update") {
    return `${actor} 更新了个人资料`;
  }

  if (
    action === "approval.delegation.create" ||
    action === "approval.delegation.revoke" ||
    action === "delegation.create" ||
    action === "delegation.revoke"
  ) {
    const toUserName = stringFromMetadata(metadata, "toUserName") ?? stringFromMetadata(metadata, "delegateeName");
    const verb = action.endsWith(".revoke") ? "撤销" : "创建";
    return `${actor} ${verb}了审批委托${toUserName ? `（被委托人：${toUserName}）` : ""}`;
  }

  if (action === "archive.bundle.download") {
    const fileCount = numberFromMetadata(metadata, "fileCount");
    const totalBytes = numberFromMetadata(metadata, "totalBytes");
    const sizeText = formatBytesReadable(totalBytes);
    const countText = fileCount !== undefined ? `共 ${fileCount} 份` : "";
    return `${actor} 打包下载${businessTypeLabel}${countText ? `（${countText}${sizeText ? `，约 ${sizeText}` : ""}）` : ""}`;
  }

  if (action === "file.download.package" || action === "file.package.download") {
    const fileCount = numberFromMetadata(metadata, "fileCount");
    const totalBytes = numberFromMetadata(metadata, "totalBytes");
    const sizeText = formatBytesReadable(totalBytes);
    return `${actor} 打包下载文件${fileCount !== undefined ? ` ${fileCount} 份` : ""}${sizeText ? `（约 ${sizeText}）` : ""}`;
  }

  if (action === "approval.form.batch_download") {
    const count = numberFromMetadata(metadata, "count");
    return `${actor} 批量合并下载正式审批单${count !== undefined ? ` ${count} 份` : ""}`;
  }

  if (action.endsWith(".export")) {
    const exportedRows = exportRowCountFromMetadata(metadata);
    const rowText = exportedRows !== undefined ? `，共 ${exportedRows} 行` : "";
    return `${actor} 执行「${actionLabel}」${rowText}`;
  }

  if (action === "system.write_freeze.state") {
    const mode = stringFromMetadata(metadata, "mode") ?? stringFromMetadata(metadata, "state");
    const reason = stringFromMetadata(metadata, "reason");
    const stateText =
      mode === "all" || mode === "modules" || mode === "frozen" || mode === "enabled" || metadata.frozen === true
        ? "开启系统写入冻结保护"
        : mode === "off" || mode === "unfrozen" || mode === "disabled" || metadata.frozen === false
          ? "解除系统写入冻结保护"
          : "调整系统写入冻结状态";
    return `${actor} ${stateText}${reason ? `（原因：${reason}）` : ""}`;
  }

  if (
    action === "contract_takeover.simple.file.read" ||
    action === "contract.simple.file.read" ||
    action === "contract.rich_body.pdf.read" ||
    action === "contract.rich_body.counterparty_scan.read"
  ) {
    const fileName =
      stringFromMetadata(metadata, "originalName") ?? stringFromMetadata(metadata, "fileName");
    const sizeText = formatBytesReadable(numberFromMetadata(metadata, "sizeBytes"));
    const fallbackName =
      action === "contract.rich_body.pdf.read"
        ? "合同正文 PDF"
        : action === "contract.rich_body.counterparty_scan.read"
          ? "乙方盖章回传件"
          : action === "contract_takeover.simple.file.read"
            ? "历史合同扫描件"
            : "合同附件";
    return `${actor} 查阅「${fileName ?? fallbackName}」${sizeText ? `（${sizeText}）` : ""}`;
  }

  if (
    action === "file.download" ||
    action === "file.preview" ||
    action === "approval.form.download" ||
    action === "approval.form.preview" ||
    action === "settlement.approval_pdf.download" ||
    action === "settlement.attachment_template.download" ||
    action === "settlement.import.template.download" ||
    action === "settlement.import.errors.download" ||
    action === "settlement.import.result.download"
  ) {
    const fileName =
      stringFromMetadata(metadata, "originalName") ?? stringFromMetadata(metadata, "fileName");
    const businessCode = stringFromMetadata(metadata, "businessCode");
    const sizeText = formatBytesReadable(numberFromMetadata(metadata, "sizeBytes"));
    const fallbackLabel =
      action === "settlement.attachment_template.download"
        ? "结算附件模板"
        : action === "settlement.import.template.download"
          ? "本期结算导入模板.xlsx"
          : action === "settlement.import.errors.download"
            ? "结算导入错误.xlsx"
            : action === "settlement.import.result.download"
              ? "结算导入结果.xlsx"
              : "受控文件";
    const targetName =
      fileName ??
      businessCode ??
      (businessTarget !== "—" && businessTarget !== "相关业务" ? businessTarget : fallbackLabel);
    const verb = action === "file.preview" || action === "approval.form.preview" ? "在线预览" : "下载";
    return `${actor} ${verb}「${targetName}」${sizeText ? `（${sizeText}）` : ""}`;
  }

  if (DRAFT_DELETION_ACTION_LABELS[action]) {
    const code = stringFromMetadata(metadata, "code") ?? stringFromMetadata(metadata, "batchNo");
    return `${actor} ${actionLabel}${code ? `（${code}）` : ""}`;
  }

  if (action === "auth.login" || action === "auth.login.2fa_verified") {
    const suffix = action === "auth.login.2fa_verified" ? "（短信二次验证）" : "";
    return `${actor} 登录系统${suffix}${input.deviceLabel !== "—" ? `（${input.deviceLabel}）` : ""}`;
  }

  if (action === "auth.session.revoke") {
    return `${actor} 下线指定在线设备`;
  }

  if (action === "auth.session.revoke_others") {
    const count = numberFromMetadata(metadata, "revokedCount");
    return `${actor} 一键下线其他设备${count !== undefined ? `（共 ${count} 台）` : ""}`;
  }

  if (action === "auth.screen.unlock") {
    return `${actor} 通过密码解锁空闲锁定屏幕`;
  }

  if (action === "contract.counterparty_statement.pdf" || action === "contract.counterparty_statement.view") {
    const code = stringFromMetadata(metadata, "contractCode") ?? stringFromMetadata(metadata, "statementNo");
    const verb = action === "contract.counterparty_statement.pdf" ? "导出" : "查阅";
    return `${actor} ${verb}《工程款对账单》${code ? `（${code}）` : ""}`;
  }

  if (action === "auth.logout") {
    return `${actor} 退出登录`;
  }

  const businessCode =
    stringFromMetadata(metadata, "businessCode") ??
    stringFromMetadata(metadata, "code") ??
    stringFromMetadata(metadata, "contractCode") ??
    stringFromMetadata(metadata, "settlementCode") ??
    stringFromMetadata(metadata, "paymentCode");
  const targetSuffix = businessCode
    ? `（${businessCode}）`
    : businessTarget && businessTarget !== "—" && businessTarget !== "相关业务"
      ? `（${businessTarget}）`
      : "";
  return `${actor} 执行「${actionLabel}」· ${businessTypeLabel}${targetSuffix}`;
}
