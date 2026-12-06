import { readFileSync } from "node:fs";
/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, effectScope, h, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { ContractDraftAttachmentModel } from "../../../api/contract-workbench.api";
import ContractRichApprovalSubmitPanel from "./ContractRichApprovalSubmitPanel.vue";

vi.mock("vue", async (importOriginal) => {
  const vue = await importOriginal<typeof import("vue")>();
  return { ...vue, useSSRContext: () => ({ modules: new Set<string>() }) };
});
const { upload } = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("../../../components/SensitiveActionDialog.vue", () => ({
  default: defineComponent({
    props: { description: String },
    setup(props) { return () => h("p", props.description); }
  })
}));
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

function setupSubmission(attachments: ContractDraftAttachmentModel[]) {
  const submit = vi.fn<[string[]], Promise<void>>().mockResolvedValue(undefined);
  const scope = effectScope();
  const bindings = scope.run(() => (ContractRichApprovalSubmitPanel as unknown as {
    setup(props: object, context: object): {
      canSubmit: Ref<boolean>;
      confirmVisible: Ref<boolean>;
      submitScans: () => Promise<void>;
      submissionError: Ref<string>;
    };
  }).setup({ attachments, formSaved: true, pdfReady: true, bodySaved: true, disabled: false, submit },
    { emit: vi.fn(), expose: vi.fn() }))!;
  return { submit, scope, ...bindings };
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

  it("缺少乙方回传件时不提交，确认后按选定顺序发送同一组文件", async () => {
    const scan = { slotKey: "counterparty_signed", fileId: "scan-1", displayOrder: 0 };
    const missing = setupSubmission([]);
    try {
      expect(missing.canSubmit.value).toBe(false);
      await missing.submitScans();
      expect(missing.submit).not.toHaveBeenCalled();
    } finally { missing.scope.stop(); }

    const ready = setupSubmission([scan, { ...scan, fileId: "scan-2", displayOrder: 1 }]);
    try {
      expect(ready.canSubmit.value).toBe(true);
      expect(ready.submit).not.toHaveBeenCalled();
      ready.confirmVisible.value = true;
      ready.submit.mockRejectedValueOnce(new Error("编辑权已变化"));
      await ready.submitScans();
      expect(ready.submissionError.value).toContain("编辑权已变化");
      expect(ready.confirmVisible.value).toBe(true);
      await ready.submitScans();
      expect(ready.submit).toHaveBeenLastCalledWith(["scan-1", "scan-2"]);
      expect(ready.confirmVisible.value).toBe(false);
    } finally { ready.scope.stop(); }
  });
  it("工作台核对提交回执后打开同一份合同的详情", () => {
    const page = readFileSync(new URL("../ContractWorkbenchPage.vue", import.meta.url), "utf8");
    expect(page).toContain(':submit="richApprovalSupported ? submitRichApproval : undefined"');
    const handler = page.slice(page.indexOf("async function submitRichApproval"), page.indexOf("async function checkSubmissionOutcome"));
    expect(handler).toMatch(/await submitNow\([\s\S]+if \(!submitted\) throw[\s\S]+await router\.push\(`\/contracts\/\$\{current\.contract\.id\}`\)/u);
  });

});
