import { GLOBAL_BUSINESS_ROLE_KEYS, RoleKey } from "./roles";

/**
 * 受权限保护的业务动作。
 *
 * 命名尽量与审计日志的 action 对齐，便于「谁能做」与「谁做了」一一对应。
 * 这些是后端写接口真正要守的关口。
 */
export const BUSINESS_ACTIONS = [
  "fund_account.balance.review",
  "fund_account.principal_return.review",
  "business_party.create",
  "contract.create",
  "contract.draft.delete",
  "contract.submit",
  "contract.approve",
  "contract.seal",
  "contract.archive.upload",
  "contract.archive.final.upload",
  "contract.archive.confirm",
  "contract.takeover.file.upload",
  "contract.takeover.payment_evidence.upload",
  "contract.takeover.contract_facts.edit",
  "contract.takeover.contract_facts.confirm",
  "contract.takeover.finance_facts.edit",
  "contract.takeover.finance_facts.confirm",
  "contract.takeover.confirmation.withdraw",
  "contract.takeover.correction.submit",
  "contract.takeover.correction.review",
  "contract.tax_fact.supplement",
  "contract.tax_fact.finance_review",
  "contract.tax_fact.confirm",
  "settlement.create",
  "settlement.approve",
  "settlement.archive.upload",
  "settlement.archive.confirm",
  "project.receipt.record",
  "project.owner_settlement.record",
  "project.upstream_fund_fact.record",
  "project.upstream_fund_fact.confirm",
  "project.construction_enterprise_deduction.record",
  "project.affiliate_contract_fact.record",
  "project.affiliate_contract_fact.confirm",
  "project.affiliate_settlement_fact.record",
  "project.affiliate_settlement_fact.confirm",
  "project.affiliate_payment_fact.record",
  "project.affiliate_payment_fact.confirm",
  "project.construction_payment_correction.request",
  "project.construction_payment_correction.confirm",
  "project.affiliate_business_fact.evidence_supplement",
  "project.affiliate_company_contract.record",
  "project.affiliate_company_contract.confirm",
  "project.proxy_payment.record",
  "project.upstream_settlement.record",
  "project.upstream_settlement.confirm",
  "project.owner_contract.record",
  "project.owner_contract.confirm",
  "project.settlement_exception_quota.request",
  "project.settlement_exception_quota.approve",
  "project.financing_quota.request",
  "project.financing_quota.approve",
  "project.financing_quota.terminate",
  "project.operating_profile.manage",
  "project.basics.manage",
  "project.master_data.manage",
  "operating_projection.detail.read",
  "necessary_expense_reserve.read",
  "necessary_expense_reserve.prepare",
  "necessary_expense_reserve.submit",
  "necessary_expense_reserve.attest",
  "necessary_expense_reserve.confirm",
  "necessary_expense_reserve.return",
  "project_fund_dispute.read",
  "project_fund_dispute.prepare",
  "project_fund_dispute.submit",
  "project_fund_dispute.attest",
  "project_fund_dispute.confirm",
  "project_fund_dispute.return",
  "clearing.read",
  "clearing.prepare",
  "clearing.submit",
  "clearing.attest",
  "clearing.confirm",
  "clearing.return",
  "clearing.reopen",
  "clearing.reconciliation.reverse",
  "operating_takeover.read",
  "operating_takeover.manage",
  "operating_takeover.confirm",
  "operating_takeover.activate",
  "operating_takeover.file.upload",
  "history_expense.read",
  "history_expense.manage",
  "history_expense.verify",
  "history_expense.confirm",
  "history_expense.activate",
  "history_expense.correct",
  "payment.create",
  "payment.approve",
  "payment.execution",
  "payment.finance_record",
  "payment.pdf_archive",
  "payment_plan.read",
  "payment_plan.create",
  "payment_plan.submit",
  "payment_plan.approve",
  "payment_plan.withdraw",
  "project_expense.create",
  "project_expense.approve",
  "project_expense.purchase_execute",
  "project_expense.execution",
  "project_expense.finance_record",
  "project_expense.receipt_confirm",
  "project_expense.void",
  "expense_claim.create",
  "expense_claim.submit",
  "expense_claim.approve",
  "expense_claim.attachment.append",
  "expense_claim.disburse",
  "expense_claim.public_cash_disburse",
  "expense_claim.loan_funding_channel.adjust",
  "expense_claim.payment.execute",
  "expense_claim.public_cash_payment.execute",
  "expense_claim.repayment.record",
  "expense_claim.repayment.confirm",
  "expense_claim.repayment.reverse",
  "spot_procurement.create",
  "general_procurement.approve",
  "spot_procurement.approve",
  "spot_procurement.payment.submit",
  "spot_procurement.payment.approve",
  "spot_procurement.payment.facts.manage",
  "spot_procurement.payment.execute",
  "spot_procurement.receipt.confirm",
  "spot_procurement.receipt.review",
  "spot_procurement.receipt.review_revoke",
  "spot_procurement.discrepancy.create",
  "spot_procurement.refund.record",
  "spot_procurement.invoice.append",
  "spot_procurement.abnormal_termination.request",
  "spot_procurement.abnormal_termination.confirm",
  "spot_procurement.archive.download",
  "spot_procurement.balance.execute",
  "spot_procurement.invoice.manage",
  "spot_procurement.invoice_exception.confirm",
  "spot_procurement.vat_rate.manage",
  "spot_procurement.void",
  "operating_cost_attribution.read",
  "operating_cost_attribution.request",
  "operating_cost_attribution.review",
  "fund_flow.read",
  "temporary_contract_advance.read",
  "temporary_contract_advance.create",
  "temporary_contract_advance.approve",
  "temporary_contract_advance.execute",
  "temporary_contract_advance.bind_contract",
  "temporary_contract_advance.refund",
  "temporary_contract_advance.convert_expense"
] as const;

export type BusinessAction = (typeof BUSINESS_ACTIONS)[number];

/**
 * 合同 / 付款最终审批的「或签」岗位：董事长或总经理任一通过即可。
 * 见 AGENTS.md「Approval Rules」。
 */
export const FINAL_APPROVAL_ROLES: readonly RoleKey[] = [
  "chairman",
  "general_manager"
];

/**
 * 业主结算与业主实际付款一步登记允许的四部门九岗位（合同/预算/综合/财务）。
 * 严禁包含 super_admin。
 */
export const OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES: readonly RoleKey[] = [
  "contract_director",
  "contract_staff",
  "budget_director",
  "budget_staff",
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_accountant",
  "finance_staff"
];

/**
 * 动作 → 允许执行的岗位集合。集合内为「或」语义：持有任一岗位即可执行。
 *
 * 设计依据 AGENTS.md：
 * - 合同最终审批、付款最终节点：董事长「或」总经理（OR-sign）。
 * - 结算审批「不」经过董事长 / 总经理。
 * - 归档件上传：合同部成员；归档确认：合同部主管。
 * - 用章审批：综合部主管。
 * - 实际付款登记：财务 / 出纳。
 *
 * 注意：
 * - `super_admin` 是技术管理员，**不是业务审批岗**，因此不出现在任何业务动作里。
 * - `settlement.approve` / `payment.approve` 这里只做粗放行；具体节点顺序、会签与路由由后端审批实例校验。
 */
export const ACTION_REQUIRED_ROLES: Record<BusinessAction, readonly RoleKey[]> = {
  "fund_account.balance.review": ["finance_director"],
  "fund_account.principal_return.review": ["comprehensive_director", "project_manager", "finance_director", "general_manager", "chairman"],
  "business_party.create": ["comprehensive_director", "comprehensive_staff", "chairman"],
  "contract.create": ["contract_staff", "contract_director"],
  "contract.draft.delete": ["contract_staff", "contract_director"],
  "contract.submit": ["contract_staff", "contract_director"],
  "contract.approve": [
    "budget_director",
    "material_director",
    "comprehensive_director",
    "engineering_director",
    "project_manager",
    "finance_director",
    "contract_director",
    "deputy_general_manager",
    ...FINAL_APPROVAL_ROLES
  ],
  "contract.seal": ["comprehensive_director"],
  "contract.archive.upload": ["contract_staff"],
  "contract.archive.final.upload": ["contract_staff", "contract_director"],
  "contract.archive.confirm": ["contract_director"],
  "contract.takeover.file.upload": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director"
  ],
  "contract.takeover.payment_evidence.upload": ["finance_accountant", "finance_director"],
  "contract.takeover.contract_facts.edit": ["contract_staff", "contract_director"],
  "contract.takeover.contract_facts.confirm": ["contract_director"],
  "contract.takeover.finance_facts.edit": ["finance_accountant", "finance_director"],
  "contract.takeover.finance_facts.confirm": [
    "finance_staff",
    "finance_accountant",
    "finance_director"
  ],
  "contract.takeover.confirmation.withdraw": [
    "contract_director",
    "finance_director"
  ],
  "contract.takeover.correction.submit": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director"
  ],
  "contract.takeover.correction.review": [
    "contract_director",
    "finance_director"
  ],
  "contract.tax_fact.supplement": ["contract_staff"],
  "contract.tax_fact.finance_review": ["finance_director"],
  "contract.tax_fact.confirm": ["contract_director"],
  "settlement.create": ["contract_staff", "engineering_tech", "engineering_foreman", "engineering_director"],
  // 评审级；具体按合同类型的路由留待审批引擎，明确不含 chairman / general_manager / deputy_general_manager
  "settlement.approve": [
    "project_manager",
    "contract_director",
    "budget_director",
    "finance_director",
    "material_staff",
    "material_director",
    "engineering_foreman",
    "engineering_director",
    "engineering_tech",
  ],
  "settlement.archive.upload": ["contract_staff"],
  "settlement.archive.confirm": ["contract_director"],
  "project.receipt.record": ["finance_staff", "finance_director"],
  "project.owner_settlement.record": OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES,
  "project.upstream_fund_fact.record": OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES,
  "project.upstream_fund_fact.confirm": ["finance_accountant", "finance_director"],
  "project.construction_enterprise_deduction.record": [
    "comprehensive_director",
    "finance_accountant",
    "finance_director"
  ],
  "project.affiliate_contract_fact.record": ["contract_staff", "contract_director"],
  "project.affiliate_contract_fact.confirm": ["contract_director"],
  "project.affiliate_settlement_fact.record": ["budget_staff"],
  "project.affiliate_settlement_fact.confirm": ["budget_staff"],
  "project.affiliate_payment_fact.record": [
    "comprehensive_director",
    "finance_accountant",
    "finance_director"
  ],
  "project.affiliate_payment_fact.confirm": ["finance_accountant", "finance_director"],
  "project.construction_payment_correction.request": [
    "comprehensive_director",
    "finance_staff",
    "finance_accountant",
    "finance_director"
  ],
  "project.construction_payment_correction.confirm": ["finance_director"],
  "project.affiliate_business_fact.evidence_supplement": [
    "contract_staff",
    "contract_director",
    "budget_staff",
    "finance_accountant",
    "finance_director"
  ],
  "project.affiliate_company_contract.record": ["contract_staff", "contract_director"],
  "project.affiliate_company_contract.confirm": ["contract_director"],
  "project.proxy_payment.record": ["finance_accountant", "finance_director"],
  "project.upstream_settlement.record": ["budget_staff"],
  "project.upstream_settlement.confirm": ["budget_staff"],
  "project.owner_contract.record": ["contract_staff", "contract_director"],
  "project.owner_contract.confirm": ["contract_director"],
  "project.settlement_exception_quota.request": ["project_manager"],
  "project.settlement_exception_quota.approve": [
    "project_manager",
    "contract_director",
    "budget_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  ],
  "project.financing_quota.request": ["finance_accountant", "finance_director"],
  "project.financing_quota.approve": [
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  ],
  "project.financing_quota.terminate": ["finance_director"],
  "project.operating_profile.manage": ["finance_accountant", "finance_director"],
  "project.basics.manage": ["comprehensive_director", "chairman", "general_manager", "deputy_general_manager"],
  "project.master_data.manage": ["comprehensive_director", "chairman"],
  "operating_projection.detail.read": ["finance_staff", "finance_accountant", "finance_director", "chairman"],
  "necessary_expense_reserve.read": [
    "finance_accountant",
    "finance_director",
    "project_manager",
    "chairman"
  ],
  "necessary_expense_reserve.prepare": ["finance_accountant", "finance_director"],
  "necessary_expense_reserve.submit": ["finance_accountant", "finance_director"],
  "necessary_expense_reserve.attest": ["project_manager"],
  "necessary_expense_reserve.confirm": ["finance_director"],
  "necessary_expense_reserve.return": ["finance_director"],
  "project_fund_dispute.read": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director",
    "project_manager",
    "chairman"
  ],
  "project_fund_dispute.prepare": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director"
  ],
  "project_fund_dispute.submit": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director"
  ],
  "project_fund_dispute.attest": ["project_manager", "contract_director"],
  "project_fund_dispute.confirm": ["finance_director"],
  "project_fund_dispute.return": ["finance_director"],
  "clearing.read": ["finance_accountant", "finance_director", "chairman"],
  "clearing.prepare": ["finance_accountant", "finance_director"],
  "clearing.submit": ["finance_accountant", "finance_director"],
  "clearing.attest": ["finance_accountant", "finance_director"],
  "clearing.confirm": ["finance_director"],
  "clearing.return": ["finance_director"],
  "clearing.reopen": ["finance_director"],
  "clearing.reconciliation.reverse": ["finance_director"],
  "operating_takeover.read": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director",
    "chairman"
  ],
  "operating_takeover.manage": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director"
  ],
  "operating_takeover.confirm": ["contract_director", "finance_director"],
  "operating_takeover.activate": ["contract_director", "finance_director"],
  "operating_takeover.file.upload": [
    "contract_staff",
    "contract_director",
    "finance_accountant",
    "finance_director"
  ],
  "history_expense.read": [
    "comprehensive_director",
    "finance_accountant",
    "finance_director",
    "chairman"
  ],
  "history_expense.manage": ["comprehensive_director"],
  "history_expense.verify": ["finance_accountant", "finance_director"],
  "history_expense.confirm": ["finance_director"],
  "history_expense.activate": ["finance_director"],
  "history_expense.correct": ["finance_director"],
  "payment.create": [
    "contract_staff",
    "contract_director",
    "project_manager",
    "comprehensive_director",
    "comprehensive_staff"
  ],
  "payment.approve": [
    "comprehensive_director",
    "material_director",
    "project_manager",
    "contract_director",
    "finance_director",
    "deputy_general_manager",
    "chairman",
    "general_manager"
  ],
  "payment.execution": ["finance_staff", "finance_director"],
  "payment.finance_record": ["finance_accountant", "finance_director"],
  "payment.pdf_archive": ["finance_staff", "finance_accountant", "finance_director", "contract_staff"],
  "payment_plan.read": [
    "project_manager",
    "contract_director",
    "contract_staff",
    "comprehensive_director",
    "comprehensive_staff",
    "finance_director",
    "finance_accountant",
    "finance_staff",
    "material_director",
    "deputy_general_manager",
    "chairman",
    "general_manager"
  ],
  "payment_plan.create": [
    "project_manager",
    "contract_director",
    "contract_staff",
    "comprehensive_director",
    "comprehensive_staff",
    "finance_director"
  ],
  "payment_plan.submit": [
    "project_manager",
    "contract_director",
    "contract_staff",
    "comprehensive_director",
    "comprehensive_staff",
    "finance_director"
  ],
  "payment_plan.approve": [
    "project_manager",
    "contract_director",
    "finance_director",
    "deputy_general_manager",
    "chairman",
    "general_manager",
    "material_director",
    "comprehensive_director"
  ],
  "payment_plan.withdraw": [
    "project_manager",
    "contract_director",
    "contract_staff",
    "comprehensive_director",
    "comprehensive_staff",
    "finance_director"
  ],
  "project_expense.create": ["employee", "project_manager", "material_staff"],
  "project_expense.approve": [
    "project_manager",
    "contract_director",
    "budget_director",
    "material_director",
    "engineering_director",
    "comprehensive_director",
    "finance_director",
    "deputy_general_manager",
    "chairman",
    "general_manager"
  ],
  "project_expense.purchase_execute": ["material_staff", "material_director"],
  "project_expense.execution": ["finance_staff"],
  "project_expense.finance_record": ["finance_accountant", "finance_director"],
  "project_expense.receipt_confirm": ["employee", "material_staff", "project_manager"],
  "project_expense.void": ["finance_director", "project_manager"],
  "expense_claim.create": [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "project_manager",
  "contract_director",
  "contract_staff",
  "budget_director",
  "budget_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "material_director",
  "material_staff",
  "engineering_department_member",
  "engineering_department_director",
  "engineering_director",
  "engineering_foreman",
  "engineering_tech",
  "comprehensive_director",
  "comprehensive_staff",
  "employee",
  "super_admin"
],
  "expense_claim.submit": [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "project_manager",
  "contract_director",
  "contract_staff",
  "budget_director",
  "budget_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "material_director",
  "material_staff",
  "engineering_department_member",
  "engineering_department_director",
  "engineering_director",
  "engineering_foreman",
  "engineering_tech",
  "comprehensive_director",
  "comprehensive_staff",
  "employee",
  "super_admin"
],
  "expense_claim.approve": [
    "employee",
    "comprehensive_director",
    "project_manager",
    "finance_director",
    "deputy_general_manager",
    "chairman",
    "general_manager"
  ],
  "expense_claim.attachment.append": [
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "project_manager",
    "contract_director",
    "contract_staff",
    "budget_director",
    "budget_staff",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "material_director",
    "material_staff",
    "engineering_department_member",
    "engineering_department_director",
    "engineering_director",
    "engineering_foreman",
    "engineering_tech",
    "comprehensive_director",
    "comprehensive_staff",
    "employee"
  ],
  "expense_claim.disburse": ["finance_staff", "finance_director"],
  "expense_claim.public_cash_disburse": ["comprehensive_director"],
  "expense_claim.loan_funding_channel.adjust": ["finance_director", "comprehensive_director"],
  "expense_claim.payment.execute": ["finance_staff", "finance_director"],
  "expense_claim.public_cash_payment.execute": ["comprehensive_director"],
  "expense_claim.repayment.record": ["finance_staff", "finance_director", "comprehensive_director"],
  "expense_claim.repayment.confirm": ["finance_director"],
  "expense_claim.repayment.reverse": ["finance_director"],
  "spot_procurement.create": ["material_staff", "material_director"],
  "general_procurement.approve": ["comprehensive_director", "project_manager"],
  "spot_procurement.approve": ["material_director", "project_manager"],
  "spot_procurement.payment.submit": ["material_staff", "material_director"],
  "spot_procurement.payment.approve": [
    "material_director",
    "comprehensive_director",
    "project_manager",
    "finance_director",
    "deputy_general_manager",
    "chairman",
    "general_manager"
  ],
  "spot_procurement.payment.facts.manage": [
    "finance_staff",
    "finance_accountant",
    "comprehensive_director",
    "finance_director"
  ],
  "spot_procurement.payment.execute": ["finance_staff", "finance_director", "comprehensive_director"],
  "spot_procurement.receipt.confirm": [
    "employee",
    "material_staff",
    "material_director",
    "project_manager"
  ],
  "spot_procurement.receipt.review": ["material_director"],
  "spot_procurement.receipt.review_revoke": ["material_director"],
  "spot_procurement.discrepancy.create": ["material_staff", "material_director"],
  "spot_procurement.refund.record": ["finance_staff"],
  "spot_procurement.invoice.append": [
    "material_staff",
    "material_director",
    "finance_accountant",
    "finance_director"
  ],
  "spot_procurement.abnormal_termination.request": [
    "material_staff",
    "material_director",
    "finance_accountant"
  ],
  "spot_procurement.abnormal_termination.confirm": ["finance_director"],
  "spot_procurement.archive.download": [
    "material_staff",
    "material_director",
    "comprehensive_director",
    "project_manager",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "deputy_general_manager",
    "chairman",
    "general_manager"
  ],
  "spot_procurement.balance.execute": ["finance_director"],
  "spot_procurement.invoice.manage": [
    "material_staff",
    "material_director",
    "finance_accountant",
    "finance_director"
  ],
  "spot_procurement.invoice_exception.confirm": ["finance_director"],
  "spot_procurement.vat_rate.manage": ["finance_director"],
  "spot_procurement.void": ["project_manager", "finance_director"],
  "operating_cost_attribution.read": ["comprehensive_director", "finance_accountant", "finance_director", "chairman"],
  "operating_cost_attribution.request": ["comprehensive_director", "finance_accountant", "finance_director"],
  "operating_cost_attribution.review": ["finance_director"],
  "fund_flow.read": [
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "comprehensive_director",
    "deputy_general_manager",
    "general_manager",
    "chairman",
    "project_manager"
  ],
  "temporary_contract_advance.read": [
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "project_manager",
    "contract_director",
    "contract_staff",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "material_director",
    "material_staff",
    "engineering_director",
    "comprehensive_director",
    "comprehensive_staff"
  ],
  "temporary_contract_advance.create": [
    "contract_staff",
    "contract_director",
    "project_manager",
    "material_staff",
    "material_director",
    "engineering_director",
    "comprehensive_director",
    "comprehensive_staff"
  ],
  "temporary_contract_advance.approve": [
    "project_manager",
    "contract_director",
    "finance_director",
    "chairman",
    "general_manager"
  ],
  "temporary_contract_advance.execute": [
    "finance_staff",
    "finance_director"
  ],
  "temporary_contract_advance.bind_contract": [
    "contract_director",
    "finance_director",
    "comprehensive_director"
  ],
  "temporary_contract_advance.refund": [
    "finance_staff",
    "finance_director",
    "comprehensive_director"
  ],
  "temporary_contract_advance.convert_expense": [
    "contract_director",
    "finance_accountant",
    "finance_director",
    "comprehensive_director",
    "project_manager"
  ]
};

/**
 * 合并用户的全局岗位与项目内岗位，得到针对「某个项目」的有效岗位集合（去重）。
 *
 * - `globalRoleKeys`：用户的全局岗位（`UserPosition.projectId` 为空）。
 * - `projectRoleKeys`：用户在「当前单据所属项目」下的岗位。
 *
 * 由调用方（后端 Guard / Service）按单据所属项目查库后传入；本函数只做纯计算。
 */
export function resolveEffectiveRoleKeys(
  globalRoleKeys: readonly RoleKey[],
  projectRoleKeys: readonly RoleKey[] = []
): RoleKey[] {
  const allowedGlobalRoles = globalRoleKeys.filter((role) =>
    GLOBAL_BUSINESS_ROLE_KEYS.includes(role)
  );
  return Array.from(new Set([...allowedGlobalRoles, ...projectRoleKeys]));
}

/**
 * 判断持有 `effectiveRoleKeys` 的用户是否可执行 `action`。
 *
 * OR 语义：用户有效岗位与该动作所需岗位有任一交集即可。
 * `super_admin` 不会因此获得业务审批权（它不在任何动作的所需岗位里）。
 */
export function canPerform(
  action: BusinessAction,
  effectiveRoleKeys: readonly RoleKey[]
): boolean {
  const required = ACTION_REQUIRED_ROLES[action];
  return effectiveRoleKeys.some((role) => required.includes(role));
}

/**
 * 返回该动作所需、但用户尚不具备的岗位（用于 403 错误信息 / 调试）。
 * 若用户已可执行，返回空数组。
 */
export function missingRolesFor(
  action: BusinessAction,
  effectiveRoleKeys: readonly RoleKey[]
): RoleKey[] {
  if (canPerform(action, effectiveRoleKeys)) {
    return [];
  }
  return [...ACTION_REQUIRED_ROLES[action]];
}

/**
 * 该动作是否包含「董事长 / 总经理或签」最终节点。
 * Guard 允许增强路由中的前置岗位，Service 仍按冻结节点复校。
 */
export function isFinalApprovalAction(action: BusinessAction): boolean {
  return action === "contract.approve";
}
