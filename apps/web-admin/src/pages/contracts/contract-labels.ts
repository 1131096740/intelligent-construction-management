import {
  canonicalContractTypeLabel,
  isCanonicalContractTypeKey
} from "@jiangkong/shared-domain";

export function formatContractVersionLabel(value?: string | number | null): string {
  if (value === null || value === undefined) return "原合同";
  const text = String(value).trim();
  if (!text || text === "-") return "-";
  if (text === "原合同") return "原合同";
  const match = /^(?:原合同\s*|合同\s*)?[vV]?(\d+)$/u.exec(text);
  if (!match) return text;
  const num = Number(match[1]);
  if (num <= 1) return "原合同";
  return `第 ${num - 1} 次补充协议`;
}

export function isOriginalContractVersion(value?: string | number | null): boolean {
  if (value === null || value === undefined) return true;
  const text = String(value).trim();
  if (!text || text === "-" || text === "原合同") return true;
  const match = /^(?:原合同\s*|合同\s*)?[vV]?(\d+)$/u.exec(text);
  return Boolean(match && Number(match[1]) <= 1);
}

export function contractTypeLabel(
  value?: string | null,
  settlementMode?: string | null,
  relationship?: "inside" | "outside" | "upward" | null
) {
  if (!value) return "未知合同类型";
  if (value === "change_supplement") return "变更与补充协议";
  return canonicalContractTypeLabel(value, settlementMode, {
    relationship,
    fallback: "其他合同"
  });
}

export function contractVersionStatusLabel(value?: string | null) {
  return (
    {
      draft: "草稿",
      returned: "已退回待修改",
      returned_to_applicant: "已退回待修改",
      approval_rejected: "已驳回",
      rejected: "已驳回",
      withdrawn: "已撤回",
      abandoned: "已放弃",
      cancelled: "已取消",
      deleting: "删除中",
      in_approval: "审批中",
      pending_confirm: "待确认",
      pending_review: "待复核",
      approved: "待盖章",
      pending_seal: "待盖章",
      approved_pending_seal: "待盖章",
      in_seal: "用章中",
      sealed_pending_archive: "待上传双签件",
      seal_approved_pending_archive: "待上传双签件",
      approved_pending_archive: "待上传双签件",
      pending_archive_confirm: "待归档确认",
      confirmed: "已生效",
      effective: "已生效",
      superseded: "已被新版替代",
      voided: "已作废"
    }[value ?? ""] ?? "未知状态"
  );
}

export function templateStatusLabel(value?: string | null) {
  return (
    {
      draft: "草稿",
      submitted: "待发布",
      published: "已发布",
      archived: "已归档",
      stopped: "已停用",
      revoked: "已撤销",
      queued: "排队中",
      processing: "处理中",
      succeeded: "已完成",
      failed: "失败"
    }[value ?? ""] ?? "未知状态"
  );
}

export function resolveCurrentContractBusinessType(input: {
  version?: { status?: string; signingSubjectType?: string };
  parentType?: string;
  contractBasics?: unknown;
}): string | null | undefined {
  if (input.version?.status !== "draft") return input.parentType;
  const basics = input.contractBasics;
  const rawType = basics && typeof basics === "object" && !Array.isArray(basics)
    ? (basics as Record<string, unknown>).businessType : undefined;
  if (typeof rawType === "string" && isCanonicalContractTypeKey(rawType)) return rawType;
  return rawType !== undefined || input.version.signingSubjectType === "draft_unconfirmed" ? null : input.parentType;
}
