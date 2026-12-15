import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectOperatingTakeoverPage from "./ProjectOperatingTakeoverPage.vue";

const runtime = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchCapability: vi.fn(),
  fetchBatches: vi.fn(),
  fetchFinancialBatches: vi.fn(),
  fetchDetail: vi.fn(),
  uploadSourceFile: vi.fn(),
  addAttachmentGroup: vi.fn(),
  route: { query: { projectId: "project-1" } as Record<string, string> }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: runtime.fetchProjects
  };
});

vi.mock("../../api/operating-takeover.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/operating-takeover.api")>();
  return {
    ...original,
    fetchOperatingTakeoverCapability: runtime.fetchCapability,
    fetchOperatingTakeoverBatches: runtime.fetchBatches,
    fetchHistoricalFinancialTakeoverBatches: runtime.fetchFinancialBatches,
    fetchOperatingTakeoverDetail: runtime.fetchDetail,
    uploadOperatingTakeoverSourceFile: runtime.uploadSourceFile,
    addOperatingTakeoverAttachmentGroup: runtime.addAttachmentGroup
  };
});

vi.mock("../../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    markSubmitted: vi.fn(),
    resetSubmitted: vi.fn()
  })
}));

runtime.route = reactive(runtime.route);

function collectVueFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) files.push(...collectVueFiles(fullPath));
    else if (entry.endsWith(".vue")) files.push(fullPath);
  }
  return files;
}

describe("ProjectOperatingTakeoverPage attachment upload UX and flow-list guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows a clear validation hint instead of silent failure when attachment purpose is blank, and displays both batch-level and row-level attachments", async () => {
    const scope = effectScope();
    const state = scope.run(() => {
      const setup = ProjectOperatingTakeoverPage.setup as (
        props: Record<string, never>,
        ctx: { expose: () => void; attrs: Record<string, never>; slots: Record<string, never>; emit: () => void }
      ) => Record<string, unknown>;
      return setup({}, { expose: () => undefined, attrs: {}, slots: {}, emit: () => undefined });
    }) as Record<string, { value: unknown } | ((...args: unknown[]) => unknown)>;

    try {
      const detailRef = state.detail as { value: unknown };
      const attachmentFilesRef = state.attachmentFiles as { value: Array<{ raw?: File; name: string }> };
      const attachmentPurposeRef = state.attachmentPurpose as { value: string };
      const attachmentValidationErrorRef = state.attachmentValidationError as { value: string };
      const attachmentErrorRef = state.attachmentError as { value: string };
      const attachedGroupsRef = state.attachedGroups as { value: Array<{ id: string; scopeLabel: string; purpose: string; fileCount: number }> };
      const attachFiles = state.attachFiles as () => Promise<void>;

      detailRef.value = {
        id: "batch-1",
        projectId: "project-1",
        batchNo: "OT-20261215-001",
        sourceFileId: null,
        sourceFileName: null,
        sceneKeys: ["owner_settlement"],
        status: "under_review",
        revision: 1,
        totalRows: 1,
        readyRows: 1,
        blockedRows: 0,
        warningRows: 0,
        createdAt: null,
        attachmentGroups: [
          { id: "batch-group-1", rowId: null, purpose: "进度款支付申请表", links: [{ id: "l-1", fileId: "f-1" }] }
        ],
        rows: [
          {
            id: "row-1",
            rowNo: 1,
            sceneKey: "owner_settlement",
            definitionVersion: 1,
            values: { businessRef: "第5期" },
            amountYuan: "53282414.08",
            evidenceLevel: "A",
            reviewStatus: "pending",
            duplicateStatus: "none",
            duplicateNote: null,
            reviewConclusion: null,
            revision: 1,
            issues: [],
            attachmentGroups: [
              { id: "row-group-1", rowId: "row-1", purpose: "第5期签证单", links: [{ id: "l-2", fileId: "f-2" }, { id: "l-3", fileId: "f-3" }] }
            ]
          }
        ],
        confirmations: [],
        activation: null
      };
      await nextTick();

      expect(attachedGroupsRef.value).toEqual([
        { id: "batch-group-1", scopeLabel: "批次附件", purpose: "进度款支付申请表", fileCount: 1 },
        { id: "row-group-1", scopeLabel: "第 1 行", purpose: "第5期签证单", fileCount: 2 }
      ]);

      attachmentFilesRef.value = [{ name: "进度款支付申请表6.30.png", raw: new File(["png"], "进度款支付申请表6.30.png", { type: "image/png" }) }];
      attachmentPurposeRef.value = "   ";

      await attachFiles();

      expect(runtime.uploadSourceFile).not.toHaveBeenCalled();
      expect(attachmentValidationErrorRef.value).toContain("请先填写附件用途");
      expect(attachmentErrorRef.value).toBe("");

      attachmentPurposeRef.value = "进度款支付申请表";
      await nextTick();
      expect(attachmentValidationErrorRef.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("hides built-in TDesign flow upload/cancel buttons across all deferred auto-upload=false file-flow/image-flow uploaders", () => {
    const srcRoot = fileURLToPath(new URL("../..", import.meta.url));
    const offenders: string[] = [];

    for (const filePath of collectVueFiles(srcRoot)) {
      const source = readFileSync(filePath, "utf8");
      const uploadTags = source.match(/<t-upload\b[\s\S]*?\/>/g) ?? [];
      for (const tag of uploadTags) {
        const isFlowTheme = /theme=["'](?:file-flow|image-flow)["']/.test(tag);
        const isDeferred = /:auto-upload=["']false["']/.test(tag);
        const hasOwnTransport = /\b(?:action|:action|request-method|:request-method)=/.test(tag);
        if (!isFlowTheme || !isDeferred || hasOwnTransport) continue;
        const hidesUploadButton = /:upload-button=["']null["']/.test(tag);
        const hidesCancelButton = /:cancel-upload-button=["']null["']/.test(tag);
        if (!hidesUploadButton || !hidesCancelButton) {
          offenders.push(path.relative(srcRoot, filePath));
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
