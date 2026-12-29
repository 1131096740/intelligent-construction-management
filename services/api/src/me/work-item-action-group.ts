/**
 * 首页动作分组投影（Issue #423 / UI-01）。
 *
 * 20 余个待办生产者已经在 `WorkItem.type` / `businessType` / 节点文案上
 * 表达了「这一步在办什么」。本模块只做一层集中投影，不改变任何队列契约，
 * 避免在 23 处生产者里散落分组标签而漏标。新增生产者只要沿用既有 `type`
 * 就会自动落组；新增业务类型可在 `BUSINESS_TYPE_GROUPS` 显式覆盖。
 */
export type WorkItemActionGroupKey =
  | "approval"
  | "review"
  | "procurement"
  | "payment"
  | "supplement"
  | "other";

export interface WorkItemActionGroupDefinition {
  key: Exclude<WorkItemActionGroupKey, "other">;
  title: string;
  description: string;
  targetPath: string;
}

/** 顺序即首页展示顺序：审批 → 复核 → 采购 → 付款 → 补资料。 */
export const WORK_ITEM_ACTION_GROUPS: readonly WorkItemActionGroupDefinition[] = [
  {
    key: "approval",
    title: "待审批",
    description: "等待你当前岗位审批或同意的单据。",
    targetPath: "/审批中心?view=pendingApproval"
  },
  {
    key: "review",
    title: "待复核",
    description: "需要你核对依据并确认的复核事项。",
    targetPath: "/审批中心"
  },
  {
    key: "procurement",
    title: "待采购",
    description: "审批已通过、等你按需采购或登记的申请。",
    targetPath: "/综合采购申请"
  },
  {
    key: "payment",
    title: "待付款",
    description: "已批准待实付，等你登记付款与凭证。",
    targetPath: "/付款工作台"
  },
  {
    key: "supplement",
    title: "待补资料",
    description: "缺资料、缺上传或待补录的事项。",
    targetPath: "/首页"
  }
] as const;

export interface WorkItemActionGroupInput {
  id: string;
  type: string;
  businessType?: string;
  title?: string;
  currentNode?: string;
  nextAction?: string;
  targetPath?: string;
  actionGroup?: WorkItemActionGroupKey;
}

export interface WorkItemActionGroupProjection<T extends WorkItemActionGroupInput> {
  key: Exclude<WorkItemActionGroupKey, "other">;
  title: string;
  description: string;
  count: number;
  targetPath: string;
  items: T[];
}

/**
 * 业务类型覆盖：这些类型虽然常常 `type=approval`，但实际是「复核/核验」职责，
 * 不属于审批动作。其余类型沿用 `type` 的默认分组。
 */
const BUSINESS_TYPE_GROUPS: Record<string, WorkItemActionGroupKey> = {
  contract_economic_review: "review",
  upward_contract_amount_revision: "review",
  contract_bank_verification: "review",
  contract_proxy_execution: "review",
  upward_receipt_match: "review",
  project_cash_return: "review",
  fund_advance_receipt: "review",
  non_operating_income: "review",
  company_pool_receipt: "review",
  contract_legacy_debt_offset: "review",
  offline_paid_backfill: "review",
  principal_repayment_backfill: "review",
  bank_fee_registration: "review",
  outbound_loan_backfill: "review",
  outbound_loan_repayment: "review",
  loan_bilateral_offset: "review",
  fund_account_balance_registration: "review",
  registered_fund_transfer: "review",
  company_transfer_correction: "review",
  signed_contract_settlement: "review",
  contract_signed_change: "review",
  payment_execution_correction: "review",
  public_cash_handover: "review",
  operating_cost_attribution_confirmation: "review",
  project_upstream_fund_fact: "review",
  project_affiliate_contract_fact: "review",
  project_affiliate_settlement_fact: "review",
  project_affiliate_payment_fact: "review",
  project_affiliate_company_contract: "review",
  project_upstream_settlement: "review",
  project_owner_contract: "review",
  project_owner_contract_supplement: "review",
  project_construction_payment_correction: "review",
  contract_tax_fact_revision: "review",
  contract_takeover_batch: "review",
  contract_takeover_contract_facts: "review",
  contract_takeover_finance_facts: "review",
  contract_takeover_correction: "review",
  operating_takeover_batch: "review",
  company_history_expense_batch: "review",
  spot_procurement_abnormal_termination: "review",
  no_invoice_confirmation: "review",
  invoice_exception_confirmation: "review",
  contract_business_template: "review",
  contract_layout_template: "review",
  standard_clause: "review",
  contract_seal: "approval",
  employee_registration: "approval"
};

const UPLOAD_OR_SIGNATURE = /上传|签署|盖章|补录|填写|补充/;
const SEAL = /用章/;
const RECHECK = /复核|核对|核验|确认/;
const RETURNED_REVISE = /已退回|修改重提|作废放弃|修改并重新提交/;

export function workItemActionGroup(item: WorkItemActionGroupInput): WorkItemActionGroupKey {
  if (item.actionGroup) return item.actionGroup;
  const text = `${item.title ?? ""} ${item.currentNode ?? ""} ${item.nextAction ?? ""}`;
  if (
    item.businessType &&
    [
      "project_cash_return",
      "fund_advance_receipt",
      "non_operating_income",
      "company_pool_receipt",
      "contract_legacy_debt_offset",
      "offline_paid_backfill",
      "principal_repayment_backfill",
      "bank_fee_registration",
      "outbound_loan_backfill",
      "outbound_loan_repayment",
      "loan_bilateral_offset"
    ].includes(item.businessType)
  ) {
    return item.type === "draft" || RETURNED_REVISE.test(text) ? "supplement" : "review";
  }
  const businessTypeGroup = item.businessType
    ? BUSINESS_TYPE_GROUPS[item.businessType]
    : undefined;
  if (businessTypeGroup) return businessTypeGroup;

  if (item.type === "approval") return "approval";
  if (item.type === "procurement") return "procurement";
  if (item.type === "payment_execution") return "payment";
  if (item.type === "archive") {
    if (UPLOAD_OR_SIGNATURE.test(text)) return "supplement";
    if (SEAL.test(text)) return "approval";
    return "review";
  }
  if (item.type === "contract_takeover") {
    return RECHECK.test(text) && !UPLOAD_OR_SIGNATURE.test(text) ? "review" : "supplement";
  }
  return "other";
}

/** 只返回非空分组；计数取全量，摘要最多 3 条，保持生产者顺序。 */
export function groupWorkItems<T extends WorkItemActionGroupInput>(
  items: readonly T[]
): WorkItemActionGroupProjection<T>[] {
  const grouped = new Map<Exclude<WorkItemActionGroupKey, "other">, T[]>();
  for (const item of items) {
    const key = workItemActionGroup(item);
    if (key === "other") continue;
    const bucket = grouped.get(key) ?? [];
    bucket.push(item);
    grouped.set(key, bucket);
  }
  return WORK_ITEM_ACTION_GROUPS.flatMap((definition) => {
    const bucket = grouped.get(definition.key);
    if (!bucket?.length) return [];
    const targetPath =
      definition.key === "review" &&
      bucket.every((entry) => entry.type === "contract_takeover")
        ? (bucket.length === 1 && bucket[0]?.targetPath
            ? bucket[0].targetPath
            : "/历史合同接管")
        : definition.key === "supplement"
          ? (bucket.length === 1 && bucket[0]?.targetPath
              ? bucket[0].targetPath
              : bucket.every((entry) => entry.type === "contract_takeover")
                ? "/历史合同接管"
                : bucket.every(
                      (entry) =>
                        entry.businessType === "contract_version" ||
                        entry.businessType === "external_contract_application"
                    )
                  ? "/合同工作台"
                  : definition.targetPath)
          : definition.targetPath;
    return [{
      ...definition,
      targetPath,
      count: bucket.length,
      items: bucket.slice(0, 3)
    }];
  });
}
