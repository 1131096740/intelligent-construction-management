export type EvidenceFileTagTheme = "default" | "success" | "warning" | "danger";

export interface EvidenceFileCardState {
  statusLabel: string;
  canDownload: boolean;
  disabledReason?: string | null;
  auditHint?: string;
}

export interface EvidenceFileCardView {
  statusTheme: EvidenceFileTagTheme;
  downloadText: string;
  downloadTheme: EvidenceFileTagTheme;
  auditHint: string;
  disabledReason: string;
}

export function toEvidenceFileCardView(file: EvidenceFileCardState): EvidenceFileCardView {
  return {
    statusTheme: evidenceStatusTheme(file.statusLabel),
    downloadText: file.canDownload ? "可授权下载" : "暂不可下载",
    downloadTheme: file.canDownload ? "success" : "warning",
    auditHint: file.canDownload
      ? file.auditHint ?? "点击可在线预览或下载，系统会自动留存操作记录"
      : "",
    disabledReason: file.canDownload ? "" : file.disabledReason ?? "暂不可下载"
  };
}

function evidenceStatusTheme(statusLabel: string): EvidenceFileTagTheme {
  if (/(?:作废|驳回|失败)/u.test(statusLabel)) return "danger";
  if (/(?:撤回|失效|取消|放弃)/u.test(statusLabel)) return "default";
  if (statusLabel.includes("待")) return "warning";
  if (statusLabel.includes("已")) return "success";
  return "default";
}
