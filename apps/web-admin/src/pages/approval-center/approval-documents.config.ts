import {
  hasNavigationEntryAccess,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";

export interface StandardApprovalDocTypeOption {
  label: string;
  value: string;
  access: NavigationEntryKey;
}

export const STANDARD_APPROVAL_DOC_TYPES: readonly StandardApprovalDocTypeOption[] = [
  { label: "合同审批单", value: "contract_version", access: "ledger_contract" },
  { label: "结算单", value: "settlement", access: "ledger_settlement" },
  { label: "项目付款审批表", value: "payment_request", access: "ledger_payment" },
  { label: "项目资金计划审批单", value: "project_fund_plan", access: "project_fund_plan" },
  { label: "费用申请审批单", value: "expense_claim", access: "expense_claim_workbench" },
  { label: "项目零星材料采购申请单", value: "spot_procurement_version", access: "spot_procurement_workbench" },
  { label: "项目零星材料付款审批单", value: "spot_procurement_payment", access: "spot_procurement_workbench" }
] as const;

export function buildVisibleApprovalDocTypeOptions(
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = [],
  seenDocTypes: ReadonlyArray<{ label: string; value: string }> = []
): Array<{ label: string; value: string }> {
  const map = new Map<string, string>();
  for (const item of STANDARD_APPROVAL_DOC_TYPES) {
    if (hasNavigationEntryAccess(item.access, roleKeys, globalRoleKeys)) {
      map.set(item.value, item.label);
    }
  }
  for (const item of seenDocTypes) {
    if (!map.has(item.value)) {
      map.set(item.value, item.label);
    }
  }
  return [...map.entries()].map(([value, label]) => ({ label, value }));
}
