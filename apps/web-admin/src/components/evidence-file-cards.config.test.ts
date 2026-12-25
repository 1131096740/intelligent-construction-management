import { describe, expect, it } from "vitest";
import { toEvidenceFileCardView } from "./evidence-file-cards.config";

describe("evidence file card view helpers", () => {
  it("marks confirmed or uploaded files as downloadable evidence", () => {
    expect(
      toEvidenceFileCardView({
        statusLabel: "已确认",
        canDownload: true,
        auditHint: "下载需当前密码、下载原因和短时效链接，并记录审计"
      })
    ).toEqual({
      statusTheme: "success",
      downloadText: "可授权下载",
      downloadTheme: "success",
      auditHint: "下载需当前密码、下载原因和短时效链接，并记录审计",
      disabledReason: ""
    });

    expect(toEvidenceFileCardView({ statusLabel: "已上传", canDownload: true }).statusTheme).toBe(
      "success"
    );
  });

  it("keeps pending or blocked evidence visibly non-downloadable", () => {
    expect(
      toEvidenceFileCardView({
        statusLabel: "待确认",
        canDownload: false,
        disabledReason: "归档确认后开放下载"
      })
    ).toEqual({
      statusTheme: "warning",
      downloadText: "暂不可下载",
      downloadTheme: "warning",
      auditHint: "点击可在线预览或下载，系统会自动留存操作记录",
      disabledReason: "归档确认后开放下载"
    });
  });

  it("maps negative statuses to danger or default instead of green success", () => {
    expect(toEvidenceFileCardView({ statusLabel: "已作废", canDownload: false }).statusTheme).toBe(
      "danger"
    );
    expect(toEvidenceFileCardView({ statusLabel: "已驳回", canDownload: false }).statusTheme).toBe(
      "danger"
    );
    expect(toEvidenceFileCardView({ statusLabel: "上传失败", canDownload: false }).statusTheme).toBe(
      "danger"
    );
    expect(toEvidenceFileCardView({ statusLabel: "已撤回", canDownload: false }).statusTheme).toBe(
      "default"
    );
    expect(toEvidenceFileCardView({ statusLabel: "已失效", canDownload: false }).statusTheme).toBe(
      "default"
    );
  });
});
