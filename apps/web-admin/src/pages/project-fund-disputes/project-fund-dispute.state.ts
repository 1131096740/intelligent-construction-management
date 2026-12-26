import {
  canRunProjectFundDisputeAction,
  canTransitionProjectFundDisputeStatus,
  type ProjectFundDisputeWorkflowAction
} from "@jiangkong/shared-domain";
import type {
  ProjectFundDisputeCapabilities,
  ProjectFundDisputeEntryReadModel
} from "../../api/project-fund-dispute.api";

export function projectFundDisputeActions(
  entry: ProjectFundDisputeEntryReadModel,
  capabilities: ProjectFundDisputeCapabilities,
  currentUserId?: string | null
) {
  const canRun = (
    action: ProjectFundDisputeWorkflowAction,
    hasRoleCapability: boolean
  ) =>
    canRunProjectFundDisputeAction({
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
        ? canTransitionProjectFundDisputeStatus("withdraw", entry.status) && entry.canWithdraw
        : canRun("withdraw", capabilities.prepare || capabilities.submit),
    abandon:
      entry.canAbandon !== undefined
        ? canTransitionProjectFundDisputeStatus("abandon", entry.status) && entry.canAbandon
        : canRun("abandon", capabilities.prepare),
    attest: canRun("attest", capabilities.attest),
    confirm: canRun("confirm", capabilities.confirm),
    return: canRun("return", capabilities.return)
  };
}

export const projectFundDisputeEntryKindLabels = {
  establish: "建立争议占用",
  increase: "增加争议占用",
  release: "解除争议占用",
  technical_reversal: "技术冲销"
} as const;

export const projectFundDisputeStatusLabels = {
  draft: "未提交",
  submitted: "待独立核对",
  attested: "待财务部主管确认",
  confirmed: "已进入正式账",
  returned: "已退回",
  abandoned: "已放弃",
  cancelled: "已取消"
} as const;
