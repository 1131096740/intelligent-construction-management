import { describe, expect, it } from "vitest";
import {
  ACTION_REQUIRED_ROLES,
  BUSINESS_ACTIONS,
  canPerform,
  FINAL_APPROVAL_ROLES,
  isFinalApprovalAction,
  missingRolesFor,
  resolveEffectiveRoleKeys
} from "./permissions";
import { ROLE_KEYS, type RoleKey } from "./roles";
import type { BusinessAction } from "./permissions";

describe("permission policy table", () => {
  it("keeps self-service expense creation and submission available to every role", () => {
    expect(ACTION_REQUIRED_ROLES["expense_claim.create"]).toEqual(ROLE_KEYS);
    expect(ACTION_REQUIRED_ROLES["expense_claim.submit"]).toEqual(ROLE_KEYS);
  });

  it("limits business-party creation to the approved company roles", () => {
    const action = "business_party.create" as BusinessAction;
    const expectedRoles = [
      "comprehensive_director",
      "comprehensive_staff",
      "chairman"
    ] as const satisfies readonly RoleKey[];

    expect(ACTION_REQUIRED_ROLES[action]).toEqual(expectedRoles);

    const allowedRoles = new Set<string>(expectedRoles);
    for (const role of ROLE_KEYS) {
      expect(canPerform(action, [role])).toBe(allowedRoles.has(role));
    }
  });

  it("keeps comprehensive_staff to delegated operational work and payment initiation without approvals, seal, or execution", () => {
    expect(canPerform("business_party.create", ["comprehensive_staff"])).toBe(true);
    expect(canPerform("expense_claim.create", ["comprehensive_staff"])).toBe(true);
    expect(canPerform("expense_claim.submit", ["comprehensive_staff"])).toBe(true);
    expect(canPerform("contract.seal", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("contract.approve", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("settlement.approve", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("payment.create", ["comprehensive_staff"])).toBe(true);
    expect(canPerform("payment.approve", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("payment.execution", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("payment.finance_record", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("expense_claim.approve", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("expense_claim.disburse", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("general_procurement.approve", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("project.master_data.manage", ["comprehensive_staff"])).toBe(false);
  });

  it("allows only the two master-data maintainers without granting finance maintenance", () => {
    for (const role of ROLE_KEYS) {
      expect(canPerform("project.master_data.manage" as BusinessAction, [role]))
        .toBe(role === "comprehensive_director" || role === "chairman");
    }
    expect(canPerform("project.operating_profile.manage", ["comprehensive_director"])).toBe(false);
    expect(canPerform("project.operating_profile.manage", ["chairman"])).toBe(false);
  });

  it("limits operating takeover work to contract and finance roles", () => {
    expect(canPerform("operating_takeover.manage", ["contract_staff"])).toBe(true);
    expect(canPerform("operating_takeover.confirm", ["contract_staff"])).toBe(false);
    expect(canPerform("operating_takeover.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("operating_takeover.activate", ["finance_director"])).toBe(true);
    expect(canPerform("operating_takeover.manage", ["super_admin"])).toBe(false);
  });
  it("reserves project operating profile maintenance for finance directors only", () => {
    expect(canPerform("project.operating_profile.manage", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.operating_profile.manage", ["finance_director"])).toBe(true);
    expect(canPerform("project.operating_profile.manage", ["finance_staff"])).toBe(false);
    expect(canPerform("project.operating_profile.manage", ["project_manager"])).toBe(false);
  });

  it("enforces strict money-account separation between finance_staff (出纳) and finance_accountant (会计)", () => {
    // 出纳独占实际付款、放款、收款、退款与暂付款执行
    for (const cashierAction of [
      "payment.execution",
      "project_expense.execution",
      "expense_claim.disburse",
      "expense_claim.payment.execute",
      "expense_claim.repayment.record",
      "spot_procurement.payment.execute",
      "spot_procurement.refund.record",
      "project.receipt.record",
      "temporary_contract_advance.execute",
      "temporary_contract_advance.refund"
    ] as const) {
      expect(canPerform(cashierAction, ["finance_staff"])).toBe(true);
      expect(canPerform(cashierAction, ["finance_accountant"])).toBe(false);
    }
    // 会计在历史接管、历史费用、外部付款/上游资金、零采票据/付款事实、成本归集与暂付转费用等业务中严禁写/确认权限（恢复 #617 全量只读底线）
    for (const strippedFromAccountant of [
      "history_expense.verify",
      "operating_takeover.manage",
      "contract.takeover.finance_facts.edit",
      "contract.takeover.finance_facts.confirm",
      "contract.takeover.payment_evidence.upload",
      "contract.takeover.correction.submit",
      "operating_cost_attribution.request",
      "project.upstream_fund_fact.record",
      "project.upstream_fund_fact.confirm",
      "project.affiliate_payment_fact.record",
      "project.affiliate_payment_fact.confirm",
      "spot_procurement.payment.facts.manage",
      "spot_procurement.invoice.manage",
      "spot_procurement.abnormal_termination.request",
      "temporary_contract_advance.convert_expense",
      "project.operating_profile.manage"
    ] as const) {
      expect(canPerform(strippedFromAccountant, ["finance_accountant"])).toBe(false);
    }
    // 历史合同接管：出纳仅能提交期初已付，不能财务主管确认
    expect(canPerform("contract.takeover.cashier.submit", ["finance_staff"])).toBe(true);
    expect(canPerform("contract.takeover.cashier.submit", ["finance_director"])).toBe(false);
    expect(canPerform("contract.takeover.cashier.submit", ["finance_accountant"])).toBe(false);
    expect(canPerform("contract.takeover.finance_facts.confirm", ["finance_director"])).toBe(true);
    expect(canPerform("contract.takeover.finance_facts.confirm", ["finance_staff"])).toBe(false);
    // 历史无合同费用：出纳与综合部主管可录入，财务主管核实确认
    expect(canPerform("history_expense.manage", ["finance_staff"])).toBe(true);
    expect(canPerform("history_expense.manage", ["comprehensive_director"])).toBe(true);
    expect(canPerform("history_expense.verify", ["finance_director"])).toBe(true);
    expect(canPerform("history_expense.verify", ["finance_staff"])).toBe(false);
    // 两者均不参与业务审批与主管复核
    for (const approvalAction of [
      "contract.approve",
      "payment.approve",
      "expense_claim.approve",
      "fund_account.balance.review",
      "clearing.confirm",
      "history_expense.confirm"
    ] as const) {
      expect(canPerform(approvalAction, ["finance_staff"])).toBe(false);
      expect(canPerform(approvalAction, ["finance_accountant"])).toBe(false);
    }
  });

  it("limits clearing preparation and confirmation to global finance roles while allowing chairman read-only access", () => {
    expect(ACTION_REQUIRED_ROLES["clearing.read"]).toEqual([
      "finance_accountant",
      "finance_director",
      "chairman"
    ]);
    for (const action of [
      "clearing.prepare",
      "clearing.submit",
      "clearing.attest"
    ] as const) {
      expect(ACTION_REQUIRED_ROLES[action]).toEqual([
        "finance_accountant",
        "finance_director"
      ]);
    }
    for (const action of [
      "clearing.confirm",
      "clearing.return",
      "clearing.reopen",
      "clearing.reconciliation.reverse"
    ] as const) {
      expect(ACTION_REQUIRED_ROLES[action]).toEqual(["finance_director"]);
    }
    expect(canPerform("clearing.prepare", ["finance_accountant"])).toBe(true);
    expect(canPerform("clearing.attest", ["finance_accountant"])).toBe(true);
    expect(canPerform("clearing.prepare", ["finance_staff"])).toBe(false);
    expect(canPerform("clearing.confirm", ["finance_accountant"])).toBe(false);
    expect(canPerform("clearing.confirm", ["finance_director"])).toBe(true);
    expect(canPerform("clearing.confirm", ["super_admin"])).toBe(false);
    expect(canPerform("clearing.reconciliation.reverse", ["finance_accountant"])).toBe(false);
    expect(canPerform("clearing.reconciliation.reverse", ["finance_director"])).toBe(true);
    expect(canPerform("clearing.reconciliation.reverse", ["super_admin"])).toBe(false);
  });

  it("reserves operating projection detail reads for finance business roles and chairman", () => {
    expect(ACTION_REQUIRED_ROLES["operating_projection.detail.read"]).toEqual([
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "chairman"
    ]);
    expect(canPerform("operating_projection.detail.read", ["finance_staff"])).toBe(true);
    expect(canPerform("operating_projection.detail.read", ["finance_accountant"])).toBe(true);
    expect(canPerform("operating_projection.detail.read", ["finance_director"])).toBe(true);
    expect(canPerform("operating_projection.detail.read", ["project_manager"])).toBe(false);
    expect(canPerform("operating_projection.detail.read", ["chairman"])).toBe(true);
    expect(canPerform("operating_projection.detail.read", ["super_admin"])).toBe(false);
  });

  it("grants chairman read-only access to operating takeover, history expense, and cost attribution without write privileges", () => {
    expect(canPerform("operating_takeover.read", ["chairman"])).toBe(true);
    expect(canPerform("operating_takeover.manage", ["chairman"])).toBe(false);
    expect(canPerform("history_expense.read", ["chairman"])).toBe(true);
    expect(canPerform("history_expense.manage", ["chairman"])).toBe(false);
    expect(canPerform("operating_cost_attribution.read", ["chairman"])).toBe(true);
    expect(canPerform("operating_cost_attribution.request", ["chairman"])).toBe(false);
    expect(canPerform("operating_cost_attribution.review", ["chairman"])).toBe(false);
    expect(canPerform("operating_takeover.read", ["super_admin"])).toBe(false);
    expect(canPerform("history_expense.read", ["super_admin"])).toBe(false);
    expect(canPerform("operating_cost_attribution.read", ["super_admin"])).toBe(false);
  });

  it("retires historical wage statement and payable settlement business actions", () => {
    for (const retiredAction of [
      "payable_settlement.read",
      "payable_settlement.allocate",
      "payable_settlement.submit",
      "payable_settlement.confirm",
      "payable_settlement.return",
      "wage_statement.prepare",
      "wage_statement.submit",
      "wage_statement.confirm",
      "wage_statement.return",
      "wage_sensitive_read",
      "wage_sensitive_download",
      "wage_sensitive_export"
    ]) {
      expect(BUSINESS_ACTIONS as readonly string[]).not.toContain(retiredAction);
      expect(Object.prototype.hasOwnProperty.call(ACTION_REQUIRED_ROLES, retiredAction)).toBe(false);
    }
  });

  it("defines required roles for every business action", () => {
    for (const action of BUSINESS_ACTIONS) {
      expect(ACTION_REQUIRED_ROLES[action].length).toBeGreaterThan(0);
    }
  });

  it("only allows super_admin to initiate their own expense claim, never approve business", () => {
    for (const action of BUSINESS_ACTIONS) {
      if (action === "expense_claim.create" || action === "expense_claim.submit") {
        expect(canPerform(action, ["super_admin"])).toBe(true);
        continue;
      }
      expect(ACTION_REQUIRED_ROLES[action]).not.toContain("super_admin");
      expect(canPerform(action, ["super_admin"])).toBe(false);
    }
  });

  it("maps spot procurement write actions to the confirmed business roles", () => {
    const expectedRoles = [
      [
        "spot_procurement.create",
        ["material_staff", "material_director"]
      ],
      [
        "spot_procurement.approve",
        ["material_director", "project_manager"]
      ],
      [
        "spot_procurement.payment.submit",
        ["material_staff", "material_director"]
      ],
      [
        "spot_procurement.payment.approve",
        [
          "material_director",
          "comprehensive_director",
          "project_manager",
          "finance_director",
          "deputy_general_manager",
          "chairman",
          "general_manager"
        ]
      ],
      [
        "spot_procurement.payment.facts.manage",
        ["finance_staff", "comprehensive_director", "finance_director"]
      ],
      ["spot_procurement.payment.execute", ["finance_staff", "finance_director", "comprehensive_director"]],
      [
        "spot_procurement.receipt.confirm",
        ["employee", "material_staff", "material_director", "project_manager"]
      ],
      ["spot_procurement.receipt.review", ["material_director"]],
      ["spot_procurement.receipt.review_revoke", ["material_director"]],
      [
        "spot_procurement.discrepancy.create",
        ["material_staff", "material_director"]
      ],
      ["spot_procurement.refund.record", ["finance_staff"]],
      [
        "spot_procurement.invoice.append",
        [
          "material_staff",
          "material_director",
          "finance_director"
        ]
      ],
      [
        "spot_procurement.abnormal_termination.request",
        ["material_staff", "material_director"]
      ],
      [
        "spot_procurement.abnormal_termination.confirm",
        ["finance_director"]
      ],
      [
        "spot_procurement.archive.download",
        [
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
        ]
      ],
      ["spot_procurement.balance.execute", ["finance_director"]],
      [
        "spot_procurement.invoice.manage",
        [
          "material_staff",
          "material_director",
          "finance_director"
        ]
      ],
      ["spot_procurement.invoice_exception.confirm", ["finance_director"]],
      ["spot_procurement.vat_rate.manage", ["finance_director"]],
      [
        "spot_procurement.void",
        ["project_manager", "finance_director"]
      ]
    ] as const;

    for (const [action, roles] of expectedRoles) {
      expect(ACTION_REQUIRED_ROLES[action]).toEqual(roles);
    }
  });

  it("keeps chairman/general_manager/deputy_general_manager out of settlement approval", () => {
    expect(ACTION_REQUIRED_ROLES["settlement.approve"]).not.toContain("chairman");
    expect(ACTION_REQUIRED_ROLES["settlement.approve"]).not.toContain(
      "general_manager"
    );
    expect(ACTION_REQUIRED_ROLES["settlement.approve"]).not.toContain(
      "deputy_general_manager"
    );
    expect(canPerform("settlement.approve", ["chairman"])).toBe(false);
    expect(canPerform("settlement.approve", ["deputy_general_manager"])).toBe(false);
  });

  it("allows settlement approval route roles before service-level node checks", () => {
    for (const role of [
      "material_staff",
      "material_director",
      "engineering_foreman",
      "engineering_director",
      "engineering_tech",
      "contract_director",
      "budget_director",
      "project_manager",
      "finance_director"
    ] as const) {
      expect(canPerform("settlement.approve", [role])).toBe(true);
    }
    expect(canPerform("settlement.approve", ["engineering_department_director"])).toBe(false);
  });
});

describe("final approval OR-sign", () => {
  it("lets either chairman or general_manager perform final contract approval and payment final node, and admits deputy_general_manager", () => {
    expect(canPerform("contract.approve", ["chairman"])).toBe(true);
    expect(canPerform("contract.approve", ["general_manager"])).toBe(true);
    expect(canPerform("contract.approve", ["deputy_general_manager"])).toBe(true);
    expect(canPerform("payment.approve", ["chairman"])).toBe(true);
    expect(canPerform("payment.approve", ["general_manager"])).toBe(true);
    expect(canPerform("payment.approve", ["deputy_general_manager"])).toBe(true);
    expect(canPerform("project_expense.approve", ["deputy_general_manager"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["deputy_general_manager"])).toBe(true);
    expect(canPerform("spot_procurement.payment.approve", ["deputy_general_manager"])).toBe(true);
    expect(canPerform("fund_flow.read", ["deputy_general_manager"])).toBe(true);
  });

  it("allows enhanced contract route roles before service-level node checks", () => {
    expect(canPerform("contract.approve", ["budget_director"])).toBe(true);
    expect(canPerform("contract.approve", ["project_manager"])).toBe(true);
    expect(canPerform("contract.approve", ["finance_director"])).toBe(true);
    expect(canPerform("contract.approve", ["contract_director"])).toBe(true);
  });

  it("allows every frozen new-contract route role through the coarse approval gate only", () => {
    for (const role of [
      "material_director",
      "comprehensive_director",
      "engineering_director"
    ] as const) {
      expect(canPerform("contract.approve", [role])).toBe(true);
      expect(canPerform("contract.create", [role])).toBe(false);
      expect(canPerform("contract.submit", [role])).toBe(false);
      expect(canPerform("contract.archive.upload", [role])).toBe(false);
      expect(canPerform("contract.tax_fact.confirm", [role])).toBe(false);
    }
  });

  it("allows payment approval route roles before service-level node checks", () => {
    for (const role of [
      "comprehensive_director",
      "project_manager",
      "contract_director",
      "finance_director",
      "chairman",
      "general_manager"
    ] as const) {
      expect(canPerform("payment.approve", [role])).toBe(true);
    }
  });

  it("keeps budget roles outside the payment approval route", () => {
    expect(canPerform("payment.approve", ["budget_director"])).toBe(false);
  });

  it("flags final approval actions and only those", () => {
    expect(isFinalApprovalAction("contract.approve")).toBe(true);
    expect(isFinalApprovalAction("payment.approve")).toBe(false);
    expect(isFinalApprovalAction("contract.seal")).toBe(false);
    expect(isFinalApprovalAction("settlement.approve")).toBe(false);
  });

  it("requires both leadership roles in the OR set", () => {
    expect(FINAL_APPROVAL_ROLES).toEqual(["chairman", "general_manager"]);
  });
});

describe("role-specific gates", () => {
  it("admits the frozen non-project fact witness through the expense approval coarse gate", () => {
    expect(canPerform("expense_claim.approve", ["employee"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["contract_staff"])).toBe(false);
  });

  it("separates contract tax fact supplement, finance review, and contract confirmation", () => {
    expect(canPerform("contract.tax_fact.supplement", ["contract_staff"])).toBe(true);
    expect(canPerform("contract.tax_fact.finance_review", ["finance_director"])).toBe(true);
    expect(canPerform("contract.tax_fact.confirm", ["contract_director"])).toBe(true);

    expect(canPerform("contract.tax_fact.finance_review", ["contract_staff"])).toBe(false);
    expect(canPerform("contract.tax_fact.confirm", ["finance_director"])).toBe(false);
    expect(canPerform("contract.tax_fact.supplement", ["contract_director"])).toBe(false);
    expect(canPerform("contract.tax_fact.supplement", ["super_admin"])).toBe(false);
    expect(canPerform("contract.tax_fact.finance_review", ["super_admin"])).toBe(false);
    expect(canPerform("contract.tax_fact.confirm", ["super_admin"])).toBe(false);
  });

  it("limits historical payment-voucher supplementation to finance director role (read-only accountant)", () => {
    expect(canPerform("contract.takeover.payment_evidence.upload", ["finance_accountant"])).toBe(false);
    expect(canPerform("contract.takeover.payment_evidence.upload", ["finance_director"])).toBe(true);
    expect(canPerform("contract.takeover.payment_evidence.upload", ["finance_staff"])).toBe(false);
    expect(canPerform("contract.takeover.payment_evidence.upload", ["contract_staff"])).toBe(false);
    expect(canPerform("contract.takeover.payment_evidence.upload", ["contract_director"])).toBe(false);
    expect(canPerform("contract.takeover.payment_evidence.upload", ["super_admin"])).toBe(false);
  });

  it("limits historical takeover file preparation to contract roles and finance director", () => {
    expect(ACTION_REQUIRED_ROLES["contract.takeover.file.upload"]).toEqual([
      "contract_staff",
      "contract_director",
      "finance_director"
    ]);
    expect(canPerform("contract.takeover.file.upload", ["finance_accountant"])).toBe(false);
    expect(canPerform("contract.takeover.file.upload", ["super_admin"])).toBe(false);
  });

  it("splits historical takeover contract, cashier, and finance director duties strictly", () => {
    expect(ACTION_REQUIRED_ROLES["contract.takeover.contract_facts.edit"]).toEqual([
      "contract_staff",
      "contract_director"
    ]);
    expect(ACTION_REQUIRED_ROLES["contract.takeover.contract_facts.confirm"]).toEqual([
      "contract_director"
    ]);
    expect(ACTION_REQUIRED_ROLES["contract.takeover.finance_facts.edit"]).toEqual([
      "finance_director"
    ]);
    expect(ACTION_REQUIRED_ROLES["contract.takeover.cashier.submit"]).toEqual([
      "finance_staff"
    ]);
    expect(ACTION_REQUIRED_ROLES["contract.takeover.finance_facts.confirm"]).toEqual([
      "finance_director"
    ]);

    expect(canPerform("contract.takeover.contract_facts.edit", ["finance_director"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.contract_facts.confirm", ["contract_staff"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.finance_facts.edit", ["contract_director"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.finance_facts.edit", ["finance_staff"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.finance_facts.edit", ["finance_accountant"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.cashier.submit", ["finance_staff"])).toBe(
      true
    );
    expect(canPerform("contract.takeover.cashier.submit", ["finance_director"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.finance_facts.confirm", ["finance_director"])).toBe(
      true
    );
    expect(canPerform("contract.takeover.finance_facts.confirm", ["finance_accountant"])).toBe(
      false
    );
    expect(canPerform("contract.takeover.finance_facts.confirm", ["finance_staff"])).toBe(
      false
    );
  });

  it("limits takeover confirmation withdrawal and correction review to business directors", () => {
    expect(ACTION_REQUIRED_ROLES["contract.takeover.confirmation.withdraw"]).toEqual([
      "contract_director",
      "finance_director"
    ]);
    expect(ACTION_REQUIRED_ROLES["contract.takeover.correction.submit"]).toEqual([
      "contract_staff",
      "contract_director",
      "finance_director"
    ]);
    expect(ACTION_REQUIRED_ROLES["contract.takeover.correction.review"]).toEqual([
      "contract_director",
      "finance_director"
    ]);

    for (const action of [
      "contract.takeover.contract_facts.edit",
      "contract.takeover.contract_facts.confirm",
      "contract.takeover.finance_facts.edit",
      "contract.takeover.cashier.submit",
      "contract.takeover.finance_facts.confirm",
      "contract.takeover.confirmation.withdraw",
      "contract.takeover.correction.submit",
      "contract.takeover.correction.review"
    ] as const) {
      expect(canPerform(action, ["super_admin"])).toBe(false);
    }
  });

  it("allows contract staff and directors to create and submit contract drafts", () => {
    expect(canPerform("contract.create", ["contract_staff"])).toBe(true);
    expect(canPerform("contract.submit", ["contract_staff"])).toBe(true);
    expect(canPerform("contract.create", ["contract_director"])).toBe(true);
    expect(canPerform("contract.submit", ["contract_director"])).toBe(true);
    expect(canPerform("contract.create", ["project_manager"])).toBe(false);
  });

  it("requires comprehensive_director for seal approval", () => {
    expect(canPerform("contract.seal", ["comprehensive_director"])).toBe(true);
    expect(canPerform("contract.seal", ["contract_staff"])).toBe(false);
  });

  it("requires contract_director to confirm archives", () => {
    expect(canPerform("contract.archive.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("settlement.archive.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("contract.archive.confirm", ["contract_staff"])).toBe(false);
  });

  it("keeps ordinary archive uploads limited to contract staff", () => {
    expect(canPerform("contract.archive.upload", ["contract_staff"])).toBe(true);
    expect(canPerform("settlement.archive.upload", ["contract_staff"])).toBe(true);
    expect(canPerform("contract.archive.upload", ["contract_director"])).toBe(false);
  });

  it("limits final archive uploads to contract staff or directors before the handler-scoped check", () => {
    expect(canPerform("contract.archive.final.upload", ["contract_staff"])).toBe(true);
    expect(canPerform("contract.archive.final.upload", ["contract_director"])).toBe(true);
    expect(canPerform("contract.archive.final.upload", ["super_admin"])).toBe(false);
  });

  it("only allows contract staff to create settlements", () => {
    expect(canPerform("settlement.create", ["contract_staff"])).toBe(true);
    expect(canPerform("settlement.create", ["contract_director"])).toBe(false);
    expect(canPerform("settlement.create", ["budget_staff"])).toBe(false);
    expect(canPerform("settlement.create", ["budget_director"])).toBe(false);
    expect(canPerform("settlement.create", ["project_manager"])).toBe(false);
    expect(canPerform("settlement.create", ["finance_staff"])).toBe(false);
  });

  it.each([
    "finance_staff",
    "finance_director",
    "comprehensive_director"
  ] as const)(
    "does not turn historical-contract and ledger readers into contract or settlement writers: %s",
    (role) => {
      expect(canPerform("contract.create", [role])).toBe(false);
      expect(canPerform("contract.submit", [role])).toBe(false);
      expect(canPerform("contract.archive.upload", [role])).toBe(false);
      expect(canPerform("contract.archive.confirm", [role])).toBe(false);
      expect(canPerform("contract.tax_fact.supplement", [role])).toBe(false);
      expect(canPerform("contract.tax_fact.confirm", [role])).toBe(false);
      expect(canPerform("settlement.create", [role])).toBe(false);
      expect(canPerform("settlement.archive.upload", [role])).toBe(false);
      expect(canPerform("settlement.archive.confirm", [role])).toBe(false);
    }
  );

  it("allows finance_staff (cashier) and finance_director (proxy) to enter actual payment execution while keeping finance_accountant and comprehensive_director out of company execution", () => {
    expect(canPerform("payment.execution", ["finance_staff"])).toBe(true);
    expect(canPerform("payment.execution", ["finance_director"])).toBe(true);
    expect(canPerform("payment.execution", ["finance_accountant"])).toBe(false);
    expect(canPerform("payment.execution", ["comprehensive_director"])).toBe(false);
    expect(canPerform("payment.execution", ["chairman"])).toBe(false);
    expect(canPerform("expense_claim.payment.execute", ["finance_staff"])).toBe(true);
    expect(canPerform("expense_claim.payment.execute", ["finance_director"])).toBe(true);
    expect(canPerform("expense_claim.payment.execute", ["comprehensive_director"])).toBe(false);
    expect(canPerform("expense_claim.public_cash_payment.execute", ["comprehensive_director"])).toBe(true);
    expect(canPerform("expense_claim.public_cash_payment.execute", ["finance_staff"])).toBe(false);
    expect(canPerform("expense_claim.public_cash_payment.execute", ["finance_director"])).toBe(false);
    expect(canPerform("expense_claim.disburse", ["finance_staff"])).toBe(true);
    expect(canPerform("expense_claim.disburse", ["finance_director"])).toBe(true);
    expect(canPerform("expense_claim.public_cash_disburse", ["comprehensive_director"])).toBe(true);
    expect(canPerform("expense_claim.public_cash_disburse", ["finance_director"])).toBe(false);
    expect(canPerform("temporary_contract_advance.execute", ["finance_staff"])).toBe(true);
    expect(canPerform("temporary_contract_advance.execute", ["finance_director"])).toBe(true);
    expect(canPerform("temporary_contract_advance.execute", ["comprehensive_director"])).toBe(false);
    expect(canPerform("temporary_contract_advance.execute", ["finance_accountant"])).toBe(false);
  });

  it("restricts temporary_contract_advance.void_approved to finance_director, finance_staff, and comprehensive_director", () => {
    const allowedRoles = [
      "finance_director",
      "finance_staff",
      "comprehensive_director"
    ] as const satisfies readonly RoleKey[];
    expect(ACTION_REQUIRED_ROLES["temporary_contract_advance.void_approved"]).toEqual(
      allowedRoles
    );

    const allowedSet = new Set<RoleKey>(allowedRoles);
    for (const role of ROLE_KEYS) {
      expect(canPerform("temporary_contract_advance.void_approved", [role])).toBe(
        allowedSet.has(role)
      );
    }
  });

  it("allows the exact 8 approved roles to create payment requests and rejects all others", () => {
    const allowedPaymentCreators = [
      "contract_staff",
      "contract_director",
      "project_manager",
      "comprehensive_director",
      "comprehensive_staff",
      "material_staff",
      "material_director",
      "engineering_director"
    ] as const satisfies readonly RoleKey[];

    expect(ACTION_REQUIRED_ROLES["payment.create"]).toEqual(allowedPaymentCreators);
    expect([...ACTION_REQUIRED_ROLES["payment.create"]].sort()).toEqual(
      [...ACTION_REQUIRED_ROLES["temporary_contract_advance.create"]].sort()
    );

    const allowedSet = new Set<RoleKey>(allowedPaymentCreators);
    for (const role of ROLE_KEYS) {
      expect(canPerform("payment.create", [role])).toBe(allowedSet.has(role));
    }
    for (const denied of [
      "employee",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "budget_staff",
      "super_admin"
    ] as const) {
      expect(canPerform("payment.create", [denied])).toBe(false);
    }
  });

  it("enforces project fund plan creation SoD (excluding finance_staff and finance_accountant) and 8-role approval", () => {
    const allowedCreators = [
      "project_manager",
      "contract_director",
      "contract_staff",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director"
    ] as const;
    for (const action of [
      "payment_plan.create",
      "payment_plan.submit",
      "payment_plan.withdraw"
    ] as const) {
      expect(ACTION_REQUIRED_ROLES[action]).toEqual(allowedCreators);
      for (const role of allowedCreators) {
        expect(canPerform(action, [role])).toBe(true);
      }
      // Hard SoD redline: finance_staff (出纳), finance_accountant (会计), super_admin cannot create/submit/withdraw
      expect(canPerform(action, ["finance_staff"])).toBe(false);
      expect(canPerform(action, ["finance_accountant"])).toBe(false);
      expect(canPerform(action, ["super_admin"])).toBe(false);
      expect(canPerform(action, ["material_staff"])).toBe(false);
      expect(canPerform(action, ["material_director"])).toBe(false);
      expect(canPerform(action, ["engineering_director"])).toBe(false);
      expect(canPerform(action, ["employee"])).toBe(false);
    }

    const allowedApprovers = [
      "project_manager",
      "contract_director",
      "finance_director",
      "deputy_general_manager",
      "chairman",
      "general_manager",
      "material_director",
      "comprehensive_director"
    ] as const;
    expect(ACTION_REQUIRED_ROLES["payment_plan.approve"]).toEqual(allowedApprovers);
    for (const role of allowedApprovers) {
      expect(canPerform("payment_plan.approve", [role])).toBe(true);
    }
    expect(canPerform("payment_plan.approve", ["finance_staff"])).toBe(false);
    expect(canPerform("payment_plan.approve", ["finance_accountant"])).toBe(false);
    expect(canPerform("payment_plan.approve", ["contract_staff"])).toBe(false);
    expect(canPerform("payment_plan.approve", ["comprehensive_staff"])).toBe(false);
    expect(canPerform("payment_plan.approve", ["super_admin"])).toBe(false);

    // Read includes creators + approvers + finance_staff + finance_accountant
    for (const reader of [
      ...allowedCreators,
      ...allowedApprovers,
      "finance_staff",
      "finance_accountant"
    ] as const) {
      expect(canPerform("payment_plan.read", [reader])).toBe(true);
    }
    expect(canPerform("payment_plan.read", ["super_admin"])).toBe(false);
    expect(canPerform("payment_plan.read", ["employee"])).toBe(false);
  });

  it("requires finance staff or finance director to record project receipts", () => {
    expect(canPerform("project.receipt.record", ["finance_staff"])).toBe(true);
    expect(canPerform("project.receipt.record", ["finance_director"])).toBe(true);
    expect(canPerform("project.receipt.record", ["project_manager"])).toBe(false);
    expect(canPerform("project.receipt.record", ["chairman"])).toBe(false);
  });

  it("requires non-accountant roles for upstream fund recording and finance director for confirmation", () => {
    expect(canPerform("project.upstream_fund_fact.record", ["finance_staff"])).toBe(true);
    expect(canPerform("project.upstream_fund_fact.record", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.upstream_fund_fact.record", ["finance_director"])).toBe(true);
    expect(canPerform("project.upstream_fund_fact.confirm", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.upstream_fund_fact.confirm", ["finance_director"])).toBe(true);
    expect(canPerform("project.upstream_fund_fact.confirm", ["finance_staff"])).toBe(false);
    expect(
      canPerform("project.upstream_fund_fact.record", ["comprehensive_director"])
    ).toBe(true);
    for (const role of [
      "contract_director",
      "contract_staff",
      "budget_director",
      "budget_staff",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director",
      "finance_staff"
    ] as const) {
      expect(canPerform("project.owner_settlement.record", [role])).toBe(true);
      expect(canPerform("project.upstream_fund_fact.record", [role])).toBe(true);
    }
    expect(canPerform("project.owner_settlement.record", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.owner_settlement.record", ["super_admin"])).toBe(false);
    expect(canPerform("project.upstream_fund_fact.record", ["super_admin"])).toBe(false);
    expect(canPerform("project.owner_settlement.record", ["project_manager"])).toBe(false);
    expect(canPerform("project.upstream_fund_fact.record", ["project_manager"])).toBe(false);
    expect(canPerform("project.upstream_fund_fact.confirm", ["chairman"])).toBe(false);
    expect(
      canPerform("project.construction_enterprise_deduction.record", ["comprehensive_director"])
    ).toBe(true);
    expect(
      canPerform("project.construction_enterprise_deduction.record", ["finance_accountant"])
    ).toBe(false);
    expect(
      canPerform("project.construction_enterprise_deduction.record", ["finance_director"])
    ).toBe(true);
    expect(
      canPerform("project.construction_enterprise_deduction.record", ["finance_staff"])
    ).toBe(false);
  });

  it("separates affiliate downstream recording and confirmation by business role (read-only accountant, contract roles for settlement)", () => {
    expect(canPerform("project.affiliate_contract_fact.record", ["contract_staff"])).toBe(true);
    expect(canPerform("project.affiliate_contract_fact.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("project.affiliate_contract_fact.confirm", ["contract_staff"])).toBe(false);
    expect(canPerform("project.affiliate_settlement_fact.record", ["contract_staff"])).toBe(true);
    expect(canPerform("project.affiliate_settlement_fact.record", ["contract_director"])).toBe(true);
    expect(canPerform("project.affiliate_settlement_fact.record", ["budget_staff"])).toBe(false);
    expect(canPerform("project.affiliate_settlement_fact.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("project.affiliate_settlement_fact.confirm", ["contract_staff"])).toBe(false);
    expect(canPerform("project.affiliate_settlement_fact.confirm", ["budget_staff"])).toBe(false);
    expect(canPerform("project.affiliate_payment_fact.record", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.affiliate_payment_fact.record", ["finance_director"])).toBe(true);
    expect(canPerform("project.affiliate_payment_fact.confirm", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.affiliate_payment_fact.confirm", ["finance_director"])).toBe(true);
    expect(canPerform("project.affiliate_payment_fact.confirm", ["finance_staff"])).toBe(false);
    expect(
      canPerform("project.affiliate_payment_fact.record", ["comprehensive_director"])
    ).toBe(true);
    expect(
      canPerform("project.construction_payment_correction.request", [
        "comprehensive_director"
      ])
    ).toBe(true);
    expect(
      canPerform("project.construction_payment_correction.request", [
        "finance_staff"
      ])
    ).toBe(true);
    expect(
      canPerform("project.construction_payment_correction.request", [
        "finance_accountant"
      ])
    ).toBe(false);
    expect(
      canPerform("project.construction_payment_correction.confirm", [
        "finance_accountant"
      ])
    ).toBe(false);
    expect(
      canPerform("project.construction_payment_correction.confirm", [
        "finance_director"
      ])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_business_fact.evidence_supplement", ["contract_staff"])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_business_fact.evidence_supplement", ["budget_staff"])
    ).toBe(false);
    expect(
      canPerform("project.affiliate_business_fact.evidence_supplement", ["finance_accountant"])
    ).toBe(false);
    expect(
      canPerform("project.affiliate_business_fact.evidence_supplement", ["project_manager"])
    ).toBe(false);
    expect(
      canPerform("project.affiliate_contract_fact.record", ["contract_staff"])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_contract_fact.record", ["contract_director"])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_contract_fact.record", ["finance_staff"])
    ).toBe(false);
    expect(
      canPerform("project.affiliate_company_contract.record", ["contract_staff"])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_company_contract.record", ["contract_director"])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_company_contract.record", ["finance_staff"])
    ).toBe(false);
    expect(
      canPerform("project.affiliate_company_contract.confirm", ["contract_director"])
    ).toBe(true);
    expect(
      canPerform("project.affiliate_company_contract.confirm", ["contract_staff"])
    ).toBe(false);
  });

  it("requires finance director to record project proxy payments (read-only accountant)", () => {
    expect(canPerform("project.proxy_payment.record", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.proxy_payment.record", ["finance_director"])).toBe(true);
    expect(canPerform("project.proxy_payment.record", ["finance_staff"])).toBe(false);
    expect(canPerform("project.proxy_payment.record", ["project_manager"])).toBe(false);
    expect(canPerform("project.proxy_payment.record", ["chairman"])).toBe(false);
  });

  it("uses contract roles for upstream settlement record and contract_director for confirmation", () => {
    expect(canPerform("project.upstream_settlement.record", ["contract_staff"])).toBe(true);
    expect(canPerform("project.upstream_settlement.record", ["contract_director"])).toBe(true);
    expect(canPerform("project.upstream_settlement.record", ["budget_staff"])).toBe(false);
    expect(canPerform("project.upstream_settlement.record", ["budget_director"])).toBe(false);
    expect(canPerform("project.upstream_settlement.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("project.upstream_settlement.confirm", ["contract_staff"])).toBe(false);
    expect(canPerform("project.upstream_settlement.confirm", ["budget_staff"])).toBe(false);
    expect(canPerform("project.upstream_settlement.confirm", ["budget_director"])).toBe(false);
    expect(canPerform("project.upstream_settlement.record", ["finance_staff"])).toBe(false);
    expect(canPerform("project.upstream_settlement.record", ["project_manager"])).toBe(false);
    expect(canPerform("project.upstream_settlement.record", ["chairman"])).toBe(false);
  });

  it("requires contract roles for project owner contract recording and confirmation", () => {
    expect(canPerform("project.owner_contract.record", ["contract_staff"])).toBe(true);
    expect(canPerform("project.owner_contract.record", ["contract_director"])).toBe(true);
    expect(canPerform("project.owner_contract.confirm", ["contract_director"])).toBe(true);
    expect(canPerform("project.owner_contract.confirm", ["contract_staff"])).toBe(false);
    expect(canPerform("project.owner_contract.record", ["finance_staff"])).toBe(false);
    expect(canPerform("project.owner_contract.confirm", ["chairman"])).toBe(false);
  });

  it("routes settlement exception quota request and approval through business roles", () => {
    expect(canPerform("project.settlement_exception_quota.request", ["project_manager"])).toBe(true);
    expect(canPerform("project.settlement_exception_quota.request", ["budget_director"])).toBe(false);
    expect(canPerform("project.settlement_exception_quota.approve", ["project_manager"])).toBe(true);
    expect(canPerform("project.settlement_exception_quota.approve", ["budget_director"])).toBe(true);
    expect(canPerform("project.settlement_exception_quota.approve", ["contract_director"])).toBe(true);
    expect(canPerform("project.settlement_exception_quota.approve", ["chairman"])).toBe(true);
    expect(canPerform("project.settlement_exception_quota.approve", ["general_manager"])).toBe(true);
    expect(canPerform("project.settlement_exception_quota.approve", ["finance_staff"])).toBe(false);
  });

  it("routes project financing quota lifecycle through finance accountant/director and final approval roles", () => {
    expect(canPerform("project.financing_quota.request", ["finance_accountant"])).toBe(true);
    expect(canPerform("project.financing_quota.request", ["finance_director"])).toBe(true);
    expect(canPerform("project.financing_quota.request", ["finance_staff"])).toBe(false);
    expect(canPerform("project.financing_quota.request", ["project_manager"])).toBe(false);
    expect(canPerform("project.financing_quota.approve", ["finance_director"])).toBe(true);
    expect(canPerform("project.financing_quota.approve", ["chairman"])).toBe(true);
    expect(canPerform("project.financing_quota.approve", ["general_manager"])).toBe(true);
    expect(canPerform("project.financing_quota.approve", ["finance_staff"])).toBe(false);
    expect(canPerform("project.financing_quota.approve", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.financing_quota.approve", ["project_manager"])).toBe(false);
    expect(canPerform("project.financing_quota.terminate", ["finance_director"])).toBe(true);
    expect(canPerform("project.financing_quota.terminate", ["finance_staff"])).toBe(false);
    expect(canPerform("project.financing_quota.terminate", ["finance_accountant"])).toBe(false);
    expect(canPerform("project.financing_quota.terminate", ["project_manager"])).toBe(false);
  });

  it("routes project expense actions through applicant, approval, cashier, finance, and void roles", () => {
    expect(canPerform("project_expense.create", ["employee"])).toBe(true);
    expect(canPerform("project_expense.create", ["project_manager"])).toBe(true);
    expect(canPerform("project_expense.create", ["material_staff"])).toBe(true);
    expect(canPerform("project_expense.create", ["finance_staff"])).toBe(false);
    expect(canPerform("project_expense.approve", ["project_manager"])).toBe(true);
    expect(canPerform("project_expense.approve", ["comprehensive_director"])).toBe(true);
    expect(canPerform("project_expense.approve", ["finance_director"])).toBe(true);
    expect(canPerform("project_expense.approve", ["chairman"])).toBe(true);
    expect(canPerform("project_expense.approve", ["finance_staff"])).toBe(false);
    expect(canPerform("project_expense.purchase_execute", ["material_staff"])).toBe(true);
    expect(canPerform("project_expense.purchase_execute", ["material_director"])).toBe(true);
    expect(canPerform("project_expense.purchase_execute", ["finance_staff"])).toBe(false);
    expect(canPerform("project_expense.execution", ["finance_staff"])).toBe(true);
    expect(canPerform("project_expense.execution", ["finance_director"])).toBe(false);
    expect(canPerform("project_expense.finance_record", ["finance_director"])).toBe(true);
    expect(canPerform("project_expense.receipt_confirm", ["material_staff"])).toBe(true);
    expect(canPerform("project_expense.receipt_confirm", ["finance_staff"])).toBe(false);
    expect(canPerform("project_expense.void", ["project_manager"])).toBe(true);
    expect(canPerform("project_expense.void", ["employee"])).toBe(false);
  });

  it("routes new expense claims through the real applicant, comprehensive office and frozen approval roles", () => {
    expect(canPerform("expense_claim.create", ["employee"])).toBe(true);
    expect(canPerform("expense_claim.create", ["comprehensive_director"])).toBe(true);
    expect(canPerform("expense_claim.create", ["finance_staff"])).toBe(true);
    expect(canPerform("expense_claim.submit", ["employee"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["comprehensive_director"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["project_manager"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["finance_director"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["chairman"])).toBe(true);
    expect(canPerform("expense_claim.approve", ["finance_staff"])).toBe(false);
  });
});

describe("effective role resolution", () => {
  it("merges allowed global and project roles without duplicates", () => {
    const result = resolveEffectiveRoleKeys(
      ["finance_staff", "engineering_tech"],
      ["contract_staff", "employee"]
    );
    expect(result).toEqual(
      expect.arrayContaining(["finance_staff", "employee", "contract_staff"])
    );
    expect(result).toHaveLength(3);
  });

  it("does not let erroneous global project roles become effective", () => {
    expect(
      resolveEffectiveRoleKeys(["engineering_department_member", "project_manager"], [])
    ).toEqual([]);
    expect(
      resolveEffectiveRoleKeys([], ["engineering_department_member", "project_manager"])
    ).toEqual(["engineering_department_member", "project_manager"]);
  });

  it("works with only global roles", () => {
    expect(resolveEffectiveRoleKeys(["chairman"])).toEqual(["chairman"]);
  });

  it("grants access only when a project role supplies the needed position", () => {
    const globalOnly = resolveEffectiveRoleKeys(["engineering_tech"], []);
    expect(canPerform("contract.archive.confirm", globalOnly)).toBe(false);

    const withProjectRole = resolveEffectiveRoleKeys(
      ["engineering_tech"],
      ["contract_director"]
    );
    expect(canPerform("contract.archive.confirm", withProjectRole)).toBe(true);
  });
});

describe("missingRolesFor", () => {
  it("returns empty when the user can already perform the action", () => {
    expect(missingRolesFor("payment.execution", ["finance_staff"])).toEqual([]);
  });

  it("lists the accepted roles when the user lacks permission", () => {
    expect(missingRolesFor("contract.approve", ["employee"])).toEqual([
      "budget_director",
      "material_director",
      "comprehensive_director",
      "engineering_director",
      "project_manager",
      "finance_director",
      "contract_director",
      "deputy_general_manager",
      "chairman",
      "general_manager"
    ]);
  });
});
