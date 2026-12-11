import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import ArchiveFileActions from "./ArchiveFileActions.vue";
import type { ArchiveLedgerRow } from "./archive-list.config";

function makeStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, { "data-stub": name, ...attrs }, slots.default?.());
    }
  });
}

async function renderActions(row: ArchiveLedgerRow, busy = false) {
  const app = createSSRApp(ArchiveFileActions, { row, busy });
  app.component("TTooltip", makeStub("TTooltip"));
  app.component("TButton", makeStub("TButton", "button"));
  return renderToString(app);
}

function makeRow(overrides: Partial<ArchiveLedgerRow> = {}): ArchiveLedgerRow {
  return {
    id: "arch-1",
    fileId: "file-1",
    documentType: "双签合同归档件",
    project: "测试项目",
    businessRef: "HT-2026-001",
    fileSource: "正式合同.pdf",
    mimeType: "application/pdf",
    uploader: "张三",
    uploadedAt: "2026-12-10",
    status: "已归档确认",
    canDownload: true,
    ...overrides
  } as ArchiveLedgerRow;
}

describe("ArchiveFileActions disabledReason transparency", () => {
  it("shows clear tooltip disabled reasons when user cannot download or preview", async () => {
    const html = await renderActions(
      makeRow({ canDownload: false })
    );
    expect(html).toContain('data-stub="TTooltip"');
    expect(html).toContain("预览");
    expect(html).toContain("下载");
    expect(html).toContain("jg-disabled-btn-wrap");
    expect(html).toContain('tabindex="0"');
  });

  it("shows busy tooltip disabled reason while file download is in progress", async () => {
    const html = await renderActions(makeRow({ canDownload: true }), true);
    expect(html).toContain('data-stub="TTooltip"');
    expect(html).toContain('content="正在获取文件，请稍候"');
  });
});
