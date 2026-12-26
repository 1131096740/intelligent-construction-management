import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import EvidenceFileCards from "./EvidenceFileCards.vue";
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

  it("renders full-width em dash '—' when confirmedByName is missing in EvidenceFileCards", async () => {
    const app = createSSRApp(EvidenceFileCards, {
      files: [
        {
          recordId: "ev-1",
          fileName: "归档合同.pdf",
          purpose: "双方签章件",
          sizeBytes: 2048,
          statusLabel: "已确认",
          uploadedByName: "张三",
          uploadedAt: "2026-12-24T08:00:00.000Z",
          confirmedByName: null,
          confirmedAt: "2026-12-24T09:00:00.000Z",
          canDownload: false
        }
      ]
    });
    app.component(
      "TTag",
      defineComponent({
        setup(_props, { slots }) {
          return () => h("span", slots.default?.());
        }
      })
    );
    const html = await renderToString(app);
    expect(html).toContain("确认：—");
    expect(html).not.toContain("确认：- ");
  });
});
