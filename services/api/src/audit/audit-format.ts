export const FILE_DOWNLOAD_AUDIT_ACTION_LABELS = {
  "file.download.ticket": "生成下载票据",
  "file.preview.ticket": "生成在线预览票据",
  "file.download": "实际下载",
  "file.preview": "在线预览文件",
  "file.package.download": "打包下载文件",
  "file.download.package": "打包下载文件",
  "approval.form.download": "审批单下载",
  "approval.form.preview": "在线预览审批单",
  "approval.form.batch_download": "批量合并审批单下载",
  "settlement.approval_pdf.download": "结算单下载",
  "settlement.attachment_template.download": "下载结算附件模板",
  "settlement.import.template.download": "下载结算导入模板",
  "settlement.import.errors.download": "下载结算导入错误明细",
  "settlement.import.result.download": "下载结算导入结果",
  "archive.bundle.download": "档案打包下载",
  "contract.rich_body.pdf.read": "读取合同正文 PDF",
  "contract.rich_body.counterparty_scan.read": "读取乙方盖章回传件",
  "contract.counterparty_statement.pdf": "导出工程款对账单 PDF",
  "contract_takeover.simple.file.read": "读取历史合同扫描件",
  "contract.simple.file.read": "读取合同附件",
  "operating_projection.export": "导出经营台账",
  "contract.ledger.export": "导出合同台账",
  "contract.bill.export": "导出合同清单",
  "contract.takeover.ledger.export": "导出历史合同接管台账",
  "contract.takeover.detail.export": "导出历史合同接管明细",
  "settlement.ledger.export": "导出结算台账",
  "settlement.signed_ledger.export": "导出已签结算台账",
  "payment.ledger.export": "导出付款台账",
  "fund_flow.export": "导出资金流水",
  "contract.relationship_ledger.export": "导出合同关联台账",
  "contract_relationship_ledger.export": "导出合同关联台账",
  "expense_claim.ledger.export": "导出费用与报销台账",
  "general_procurement.ledger.export": "导出综合采购台账",
  "spot_procurement.ledger.export": "导出零星采购台账",
  "company_transfer.export": "导出公司互转台账",
  "fund_account.ledger.export": "导出资金账户业务明细账"
} as const;

export const DRAFT_DELETION_ACTION_LABELS: Record<string, string> = {
  "expense_claim.draft.delete": "删除费用草稿",
  "general_procurement.draft.delete": "删除综合采购草稿",
  "settlement.draft.delete": "删除结算草稿",
  "contract_takeover.draft.delete": "删除历史合同接管草稿",
  "spot_procurement.draft.delete": "删除零星采购草稿",
  "spot_procurement.payment.draft.delete": "删除零采付款草稿",
  "contract.tax_fact_revision.draft.delete": "删除税务修订草稿",
  "operating_takeover.draft.delete": "删除历史经营接管草稿"
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "contract.rich_body.generate": "生成合同正文",
  "contract.rich_body.save": "保存合同正文",
  "contract.rich_body.pdf": "生成合同正文 PDF",
  "contract.pdf_archive.generate": "生成合同归档 PDF",
  "settlement.pdf_archive.generate": "生成结算归档 PDF",
  "payment.pdf_archive.record": "记录付款归档 PDF",
  "project_expense.finance_pdf.archive": "生成项目费用财务归档 PDF",
  "expense_claim.reimbursement.final_pdf.archive": "生成报销单终版归档 PDF",
  "expense_claim.loan.final_pdf.archive": "生成借款单终版归档 PDF",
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
  "fund_account.bank_fee.cancel": "作废放弃银行手续费",
  "fund_account.bank_fee.reverse": "冲销作废银行手续费",
  "fund_account.bank_fee.reverse_attached": "随原单冲销作废银行手续费",
  ...DRAFT_DELETION_ACTION_LABELS,
  ...FILE_DOWNLOAD_AUDIT_ACTION_LABELS,
  "file.access.denied": "越权下载拦截",
  "security.mass_download_alert": "异常批量下载实时告警",
  "system.write_freeze.state": "调整系统写入冻结状态",
  "auth.login": "登录系统",
  "auth.login.failed": "登录验证失败",
  "auth.login.2fa_challenged": "触发高权限陌生设备短信二次验证",
  "auth.login.2fa_verified": "通过高权限短信二次验证登录",
  "auth.session.refresh": "刷新登录会话",
  "auth.session.replay_detected": "拦截刷新令牌重放并吊销会话家族",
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
  "integration.jxc.sso_ticket": "签发建材进销存免登票据"
};

export const AUDIT_BUSINESS_TYPE_LABELS: Record<string, string> = {
  fund_account_balance: "资金余额核对",
  bank_fee_registration: "公司银行手续费",
  expense_claim: "费用申请",
  general_procurement: "综合采购",
  spot_procurement: "零星采购",
  spot_procurement_payment: "零采付款",
  contract_tax_fact_revision: "税务事实修订",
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
  operating_projection: "经营投影",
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
  operational_write_freeze: "系统写入冻结保护"
};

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

export function resolveAuditActionLabel(action: string): string {
  if (AUDIT_ACTION_LABELS[action]) return AUDIT_ACTION_LABELS[action];
  if (action.endsWith(".export")) return "导出业务台账";
  if (action.startsWith("auth.")) return "身份操作";
  if (action.includes(".approval.approve")) return "审批通过";
  if (action.includes(".approval.reject")) return "审批驳回";
  if (action.includes(".approval.return")) return "审批退回";
  if (action.includes(".approval.withdraw")) return "审批撤回";
  if (action.includes(".approval.")) return "审批操作";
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
  return "业务事项";
}

/**
 * Formats an audit row into a safe, plain-Chinese event description using ONLY
 * allowlisted business metadata fields (never exposing tokens, URLs, or object keys).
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

  const businessCode = stringFromMetadata(metadata, "businessCode") ?? stringFromMetadata(metadata, "code");
  const targetSuffix = businessCode
    ? `（${businessCode}）`
    : businessTarget && businessTarget !== "—" && businessTarget !== "相关业务"
      ? `（${businessTarget}）`
      : "";
  return `${actor} 执行「${actionLabel}」· ${businessTypeLabel}${targetSuffix}`;
}
