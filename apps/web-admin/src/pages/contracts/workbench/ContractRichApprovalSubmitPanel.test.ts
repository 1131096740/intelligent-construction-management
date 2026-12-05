/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { ContractDraftAttachmentModel } from "../../../api/contract-workbench.api";
import ContractRichApprovalSubmitPanel from "./ContractRichApprovalSubmitPanel.vue";

const { upload } = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("../../../api/contract-workbench.api", () => ({
  uploadContractWorkbenchPrivateFile: upload,
  fetchContractDraftOperationCapabilities: async () => ({
    version: { id: "version-1" }, draftOperationAvailableActions: ["upload_contract_workbench_private_file"]
  })
}));

async function render(formSaved: boolean, pdfReady: boolean, attachments: ContractDraftAttachmentModel[] = []) {
  const persist = vi.fn<[ContractDraftAttachmentModel[]], Promise<boolean>>().mockResolvedValue(true);
  const download = vi.fn();
  const app = createSSRApp(ContractRichApprovalSubmitPanel, {
    contractVersionId: "version-1", attachments, formSaved, bodySaved: true, pdfReady, disabled: false,
    persist, onDownloadPdf: download
  });
  let uploadDisabled = false;
  let change: (files: unknown[]) => void = () => undefined;
  const buttons = new Map<string, () => void>();
  app.component("TCard", defineComponent({ setup: (_, { slots }) => () => h("section", slots.default?.()) }));
  app.component("TAlert", defineComponent({ setup: () => () => h("div") }));
  app.component("TUpload", defineComponent({
    props: { disabled: Boolean }, emits: ["change"],
    setup(props, { emit }) {
      uploadDisabled = props.disabled;
      change = files => emit("change", files);
      return () => h("div");
    }
  }));
  app.component("TButton", defineComponent({
    emits: ["click"],
    setup(_, { slots, emit }) {
      return () => {
        const label = slots.default?.().map(node => String(node.children)).join("").trim() ?? "";
        buttons.set(label, () => emit("click"));
        return h("button", label);
      };
    }
  }));
  return { html: await renderToString(app), uploadDisabled, change: (files: unknown[]) => change(files), buttons, persist, download };
}

describe("乙方盖章回传准备", () => {
  it("确认关键信息和正文 PDF 就绪后才允许上传", async () => {
    const missingForm = await render(false, false);
    const missingPdf = await render(true, false);
    expect(missingForm.html).toContain("合同关键信息待保存");
    expect(missingForm.uploadDisabled).toBe(true);
    expect(missingPdf.html).toContain("合同正文 A4 PDF 待生成");
    expect(missingPdf.uploadDisabled).toBe(true);
    missingPdf.buttons.get("生成并下载正文 PDF")!();
    expect(missingPdf.download).toHaveBeenCalledOnce();
    expect((await render(true, true)).uploadDisabled).toBe(false);
  });

  it("上传当前版本的乙方盖章件，移除后保存更新的附件列表", async () => {
    const file = new File(["%PDF-1.7"], "乙方盖章.pdf", { type: "application/pdf" });
    upload.mockResolvedValueOnce({ id: "scan-1", originalName: file.name, sizeBytes: 2048 });
    const ready = await render(true, true);
    ready.change([{ raw: file }]);
    const scan = { slotKey: "counterparty_signed", fileId: "scan-1", originalName: file.name, sizeBytes: 2048, displayOrder: 0 };
    await vi.waitFor(() => expect(ready.persist).toHaveBeenCalledWith([scan]));
    expect(upload).toHaveBeenCalledWith("version-1", file, file.name, undefined, undefined, "counterparty_signed");
    const uploaded = await render(true, true, [scan]);
    expect(uploaded.html).toContain("乙方盖章.pdf");
    expect(uploaded.html).toContain("2 KB");
    uploaded.buttons.get("移除")!();
    await vi.waitFor(() => expect(uploaded.persist).toHaveBeenCalledWith([]));
  });
});
