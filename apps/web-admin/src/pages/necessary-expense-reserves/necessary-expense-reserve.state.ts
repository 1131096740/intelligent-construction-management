import {
  canRunNecessaryExpenseReserveAction,
  canTransitionNecessaryExpenseReserveStatus,
  type NecessaryExpenseReserveWorkflowAction
} from "@jiangkong/shared-domain";
import type {
  NecessaryExpenseReserveCapabilities,
  NecessaryExpenseReserveEntryReadModel
} from "../../api/necessary-expense-reserve.api";

export function necessaryExpenseReserveActions(
  entry: NecessaryExpenseReserveEntryReadModel,
  capabilities: NecessaryExpenseReserveCapabilities,
  currentUserId?: string | null
) {
  const canRun = (
    action: NecessaryExpenseReserveWorkflowAction,
    hasRoleCapability: boolean
  ) =>
    canRunNecessaryExpenseReserveAction({
      action,
      status: entry.status,
      actorUserId: currentUserId,
      preparedByUserId: entry.preparedByUserId,
      submittedByUserId: entry.submittedByUserId,
      attestedByUserId: entry.attestedByUserId,
      hasRoleCapability,
      allowUnknownOwner: true,
      allowMissingAttestationActor: true
    });

  return {
    edit: canRun("edit", capabilities.prepare),
    submit: canRun("submit", capabilities.submit),
    withdraw:
      entry.canWithdraw !== undefined
        ? canTransitionNecessaryExpenseReserveStatus("withdraw", entry.status) && entry.canWithdraw
        : canRun("withdraw", capabilities.prepare || capabilities.submit),
    abandon:
      entry.canAbandon !== undefined
        ? canTransitionNecessaryExpenseReserveStatus("abandon", entry.status) && entry.canAbandon
        : canRun("abandon", capabilities.prepare),
    attest: canRun("attest", capabilities.attest),
    confirm: canRun("confirm", capabilities.confirm),
    return: canRun("return", capabilities.return)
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
