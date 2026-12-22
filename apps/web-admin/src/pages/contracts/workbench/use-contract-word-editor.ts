import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useEditor } from "@tiptap/vue-3";
import { history } from "@tiptap/pm/history";
import type { ContractHtmlTemplateKey, ContractRichBodyDocument } from "../../../api/contract-workbench.api";
import { getRichBody, readRichBodyPdf, generateRichBody, generateRichBodyPdf, saveRichBody } from "../../../api/simple-contract-workbench.api";
import { saveBlob } from "../../../api/core-flow-read.api";
import { contractWordExtensions, contractWordToolbar } from "./contract-word-editor-extensions";

type ContractWordEditorProps = {
  contractVersionId: string;
  formRevision: number;
  disabled?: boolean;
  prepareForm?: () => Promise<boolean>;
};
type ContractWordEditorEmit = {
  (event: "dirty-change", dirty: boolean): void;
  (event: "saved", document: ContractRichBodyDocument, formChanged: boolean): void;
};

async function generateRichBodyWithCapability(
  contractVersionId: string,
  templateKey: ContractHtmlTemplateKey,
  previousContentSha256: string | undefined
) {
  const capability = await getRichBody(contractVersionId);
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前合同正文不可编辑，请刷新后核对。");
  const document = capability.document;
  if (document === null && previousContentSha256 !== undefined) {
    throw new Error("合同正文已变化，请重新读取并核对后再生成。");
  }
  if (document === null) return generateRichBody(contractVersionId, { templateKey, expectedRevision: 0 });
  const contentSha256 = document.contentSha256;
  if (contentSha256 !== previousContentSha256) {
    throw new Error("合同正文已变化，请重新读取并核对后再生成。");
  }
  return generateRichBody(contractVersionId, { templateKey, expectedRevision: document.revision });
}

async function saveRichBodyWithCapability(contractVersionId: string, html: string, previousContentSha256: string) {
  const capability = await getRichBody(contractVersionId);
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前合同正文不可编辑，请刷新后核对。");
  const document = capability.document;
  if (document === null) throw new Error("当前合同没有已保存的正文，请刷新后核对。");
  const contentSha256 = document.contentSha256;
  if (contentSha256 !== previousContentSha256) {
    throw new Error("合同正文已变化，当前修改已保留，请核对后再保存。");
  }
  return saveRichBody(contractVersionId, { html, expectedRevision: document.revision });
}

async function generateRichBodyPdfWithCapability(contractVersionId: string) {
  const capability = await getRichBody(contractVersionId);
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前合同正文不可编辑，请刷新后查看 PDF。");
  return generateRichBodyPdf(contractVersionId);
}

export function useContractWordEditor(props: Readonly<ContractWordEditorProps>, emit: ContractWordEditorEmit) {
  const templates = [
    { value: "material_purchase", label: "材料采购合同" },
    { value: "equipment_rental", label: "机械设备租赁合同" },
    { value: "labor_subcontract", label: "劳务分包合同" },
    { value: "professional_subcontract", label: "专业分包合同" },
    { value: "generic", label: "其他/直接付款合同" },
    { value: "change_supplement", label: "合同补充协议" }
  ];
  const headings = [
    { value: 0, label: "正文" }, { value: 1, label: "一级标题" },
    { value: 2, label: "二级标题" }, { value: 3, label: "三级标题" }, { value: 4, label: "四级标题" }
  ];
  const body = shallowRef<ContractRichBodyDocument | null>(null);
  const templateKey = ref<ContractHtmlTemplateKey>("generic");
  const formChanged = ref(false);
  const canEdit = ref(false);
  const loading = ref(true);
  const loadFailed = ref(false);
  const dirty = ref(false);
  const error = ref("");
  const operation = ref<"generate" | "save" | "preview" | "download" | null>(null);
  const confirmGenerate = ref(false);
  const previewUrl = ref("");
  const previewBlob = shallowRef<Blob | null>(null);
  const previewFileName = ref("合同正文.pdf");
  const pdfDownloaded = ref(false);
  const selection = ref(0);
  const editable = computed(() => !props.disabled && canEdit.value);
  const busy = computed(() => operation.value !== null || loading.value);
  let alive = true;
  let readSequence = 0;
  let pendingRefresh = false;
  let baseline = "";

  const editor = useEditor({
    extensions: contractWordExtensions(),
    content: "",
    editable: false,
    editorProps: { attributes: { "aria-label": "合同正文编辑区" } },
    onTransaction: () => { selection.value += 1; },
    onUpdate: ({ editor: instance }) => { dirty.value = instance.getHTML() !== baseline; }
  });
  const toolbar = computed(() => {
    void selection.value;
    return contractWordToolbar(editor.value);
  });
  const heading = computed(() => {
    void selection.value;
    return [1, 2, 3, 4].find((level) => editor.value?.isActive("heading", { level })) ?? 0;
  });
  const savedAt = computed(() => {
    if (!body.value) return "";
    return new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Shanghai" })
      .format(new Date(body.value.updatedAt));
  });

  function setHeading(value: unknown) {
    if (busy.value || !editable.value || !editor.value) return;
    const chain = editor.value.chain().focus();
    if (value === 0) chain.setParagraph().run();
    else if (value === 1 || value === 2 || value === 3 || value === 4) chain.setHeading({ level: value }).run();
  }

  function syncEditor() {
    if (!editor.value || dirty.value) return;
    // Replacing the entire document must also discard its old undo history.
    editor.value.commands.setContent(body.value?.html ?? "", { emitUpdate: false });
    editor.value.unregisterPlugin("history");
    editor.value.registerPlugin(history());
    selection.value += 1;
    baseline = editor.value.getHTML();
  }

  watch(editor, () => {
    syncEditor();
    editor.value?.setEditable(editable.value && !busy.value, false);
  });
  watch([editable, busy], () => editor.value?.setEditable(editable.value && !busy.value, false));
  watch(dirty, (value) => emit("dirty-change", value), { flush: "sync" });
  watch(() => props.formRevision, () => {
    if (operation.value) pendingRefresh = true;
    else void refreshBody(true);
  });
  onMounted(() => void refreshBody());
  onBeforeUnmount(() => {
    alive = false;
    closePreview();
    emit("dirty-change", false);
  });

  function applyDocument(document: ContractRichBodyDocument, changed: boolean) {
    body.value = document;
    templateKey.value = document.templateKey;
    formChanged.value = changed;
    dirty.value = false;
    syncEditor();
  }

  async function refreshBody(background = false) {
    const sequence = ++readSequence;
    if (!background) loading.value = true;
    loadFailed.value = false;
    try {
      const result = await getRichBody(props.contractVersionId);
      if (!alive || sequence !== readSequence) return;
      canEdit.value = result.canEdit;
      formChanged.value = result.formChangedSinceGenerate;
      if (dirty.value) {
        // Form saves can advance the shared revision without replacing body text.
        if (result.document && result.document.contentSha256 === body.value?.contentSha256) body.value = result.document;
        return;
      }
      if (result.document) {
        if (result.document.contentSha256 === body.value?.contentSha256) body.value = result.document;
        else applyDocument(result.document, result.formChangedSinceGenerate);
      } else {
        body.value = null;
        templateKey.value = result.recommendedTemplateKey;
        syncEditor();
      }
      if (!background) error.value = "";
    } catch (failure) {
      if (!alive || sequence !== readSequence) return;
      loadFailed.value = true;
      error.value = failure instanceof Error ? failure.message : "合同正文读取失败，请稍后重试。";
    } finally {
      if (alive && sequence === readSequence) loading.value = false;
    }
  }

  async function run(kind: NonNullable<typeof operation.value>, action: () => Promise<boolean>) {
    if (!alive || busy.value) return false;
    operation.value = kind;
    error.value = "";
    pdfDownloaded.value = false;
    ++readSequence;
    try {
      return await action();
    } catch (failure) {
      if (alive) error.value = failure instanceof Error ? failure.message : "处理合同正文失败，请稍后重试。";
      return false;
    } finally {
      operation.value = null;
      if (alive && pendingRefresh) {
        pendingRefresh = false;
        void refreshBody(true);
      }
    }
  }

  function requestGenerate() {
    if (!editable.value || busy.value) return;
    if (body.value) confirmGenerate.value = true;
    else void generateBody();
  }

  async function generateBody() {
    if (!editable.value || busy.value) return;
    confirmGenerate.value = false;
    await run("generate", async () => {
      const template = templateKey.value;
      const oldBody = body.value;
      if (props.prepareForm && !await props.prepareForm()) throw new Error("合同资料尚未保存，请核对第 1 步的信息。");
      if (!alive) return false;
      const result = await generateRichBodyWithCapability(props.contractVersionId, template, oldBody?.contentSha256);
      if (!alive) return false;
      applyDocument(result.document, result.formChangedSinceGenerate);
      emit("saved", result.document, result.formChangedSinceGenerate);
      return true;
    });
  }

  async function persistBody() {
    if (!dirty.value) return true;
    if (!editable.value || !body.value || !editor.value) return false;
    const result = await saveRichBodyWithCapability(
      props.contractVersionId, htmlWithTableHeaders(editor.value.getHTML()), body.value.contentSha256
    );
    if (!alive) return false;
    // Preserve the selection and undo history when sanitizing changed only the markup.
    body.value = result.document;
    formChanged.value = result.formChangedSinceGenerate;
    baseline = editor.value.getHTML();
    dirty.value = false;
    emit("saved", result.document, result.formChangedSinceGenerate);
    return true;
  }

  function htmlWithTableHeaders(html: string) {
    if (!html.includes("<table")) return html;
    const parsed = new DOMParser().parseFromString(html, "text/html");
    for (const table of parsed.body.querySelectorAll("table")) {
      if (table.tHead) continue;
      const rows = Array.from(table.rows);
      const firstBodyRow = rows.findIndex((row) => !row.cells.length || Array.from(row.cells).some((cell) => cell.tagName !== "TH"));
      const headers = firstBodyRow === -1 ? rows : rows.slice(0, firstBodyRow);
      if (headers.length) table.createTHead().append(...headers);
    }
    return parsed.body.innerHTML;
  }

  function saveBody() {
    if (!dirty.value) return Promise.resolve(true);
    if (!editable.value) return Promise.resolve(false);
    return run("save", persistBody);
  }

  function handleShortcut(event: KeyboardEvent) {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    void saveBody();
  }

  async function requestPdf(download: boolean) {
    if (!body.value) return;
    await run(download ? "download" : "preview", async () => {
      if (!await persistBody()) return false;
      if (editable.value) {
        const pdf = await generateRichBodyPdfWithCapability(props.contractVersionId);
        const current = body.value;
        if (current && pdf?.contentSha256 === current.contentSha256) {
          body.value = { ...current, pdfFileId: pdf.pdfFileId, pdfSha256: pdf.pdfSha256,
            pdfFileName: pdf.fileName, pdfSizeBytes: pdf.sizeBytes };
        }
      }
      if (!alive) return false;
      const file = await readRichBodyPdf(props.contractVersionId, download);
      if (!alive) return false;
      if (download) {
        saveBlob(file.blob, file.fileName);
        pdfDownloaded.value = true;
      } else {
        closePreview();
        previewBlob.value = file.blob;
        previewFileName.value = file.fileName || "合同正文.pdf";
        previewUrl.value = URL.createObjectURL(file.blob);
      }
      return true;
    });
  }

  function downloadPreviewPdf() {
    if (!previewBlob.value) return;
    saveBlob(previewBlob.value, previewFileName.value);
  }

  function closePreview() {
    if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
    previewUrl.value = "";
    previewBlob.value = null;
    previewFileName.value = "合同正文.pdf";
  }

  return {
    body, templateKey, formChanged, loading, loadFailed, dirty, error, operation, confirmGenerate, previewUrl, previewBlob,
    pdfDownloaded, editable, busy, editor, toolbar, heading, savedAt, templates, headings,
    setHeading, refreshBody, requestGenerate, generateBody, saveBody, handleShortcut, requestPdf, downloadPreviewPdf, closePreview
  };
}
