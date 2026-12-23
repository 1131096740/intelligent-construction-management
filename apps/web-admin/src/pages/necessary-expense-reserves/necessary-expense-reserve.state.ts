import type {
  NecessaryExpenseReserveCapabilities,
  NecessaryExpenseReserveEntryReadModel
} from "../../api/necessary-expense-reserve.api";

export function necessaryExpenseReserveActions(
  entry: NecessaryExpenseReserveEntryReadModel,
  capabilities: NecessaryExpenseReserveCapabilities,
  currentUserId?: string | null
) {
  const isOwner =
    currentUserId && entry.preparedByUserId
      ? entry.preparedByUserId === currentUserId
      : true;
  const isEditableStatus = entry.status === "draft" || entry.status === "returned";
  return {
    edit: capabilities.prepare && isEditableStatus && isOwner,
    submit: capabilities.submit && isEditableStatus,
    withdraw:
      entry.status === "submitted" &&
      (entry.canWithdraw !== undefined
        ? entry.canWithdraw
        : (capabilities.prepare || capabilities.submit) && isOwner),
    abandon:
      isEditableStatus &&
      (entry.canAbandon !== undefined
        ? entry.canAbandon
        : capabilities.prepare && isOwner),
    attest: capabilities.attest && entry.status === "submitted",
    confirm: capabilities.confirm && entry.status === "attested",
    return: capabilities.return && (entry.status === "submitted" || entry.status === "attested")
  };
}

export const necessaryExpenseReserveEntryKindLabels = {
  establish: "建立准备",
  increase: "增加准备",
  release: "释放准备",
  technical_reversal: "技术冲销"
} as const;

export const necessaryExpenseReserveStatusLabels = {
  draft: "未提交",
  submitted: "待项目经理核对",
  attested: "待财务部主管确认",
  confirmed: "已进入正式账",
  returned: "已退回",
  abandoned: "已放弃",
  cancelled: "已取消"
} as const;
