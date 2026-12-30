import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalDocumentItem } from "../../api/approval-forms.api";
import type { ApprovalProgress } from "../../api/approval-progress.api";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/审批单留存",
    query: {} as Record<string, string | string[] | undefined>,
    params: {} as Record<string, string>,
    hash: ""
  },
  user: {
    id: "u-director",
    roleKeys: ["contract_director", "finance_director"] as string[],
    globalRoleKeys: ["contract_director", "finance_director"] as string[]
  },
  mounted: [] as Array<() => unknown>,
  beforeUnmount: [] as Array<() => unknown>,
  listApprovalDocuments: vi.fn(),
  fetchRelatedApprovals: vi.fn(),
  fetchProjects: vi.fn()
}));

vi.mock("vue", async (original) => {
  const actual = await original<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (fn: () => unknown) => {
      runtime.mounted.push(fn);
    },
    onBeforeUnmount: (fn: () => unknown) => {
      runtime.beforeUnmount.push(fn);
    },
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.user
  })
}));

vi.mock("../../api/approval-forms.api", () => ({
  approvalDocumentCapability: vi.fn(),
  batchMergeApprovalDocuments: vi.fn(),
  downloadRetainedApprovalDocument: vi.fn(),
  listApprovalDocuments: runtime.listApprovalDocuments
}));

vi.mock("../../api/approval-progress.api", () => ({
  fetchRelatedApprovals: runtime.fetchRelatedApprovals
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: runtime.fetchProjects,
  saveBlob: vi.fn()
}));

import ApprovalDocumentsPage from "./ApprovalDocumentsPage.vue";

interface ArchivePageBindings {
  activeArchiveTab: { value: "approved" | "rejected_or_withdrawn" };
  approvedScope: { value: "pdf_forms" | "all_ended" };
  isPdfFormsMode: { value: boolean };
  docTypeOptions: { value: Array<{ label: string; value: string }> };
  selectedDocType: { value: string };
  selectedProjectId: { value: string };
  search: { value: string };
  nextCursor: { value: string | null };
  error: { value: string };
  items: { value: ApprovalDocumentItem[] };
  applyServerFilters: () => void;
  removeFilterChip: (key: string) => void;
  resetFilters: () => void;
  handleArchiveTabChange: (value: string) => void;
  switchApprovedScope: (scope: "pdf_forms" | "all_ended") => void;
  retryActiveArchiveLoad: () => void;
  load: (more: boolean) => Promise<void>;
}

function setupArchivePage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      ApprovalDocumentsPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => ArchivePageBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("Failed to setup ApprovalDocumentsPage");
  return { bindings, scope };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function makePdfDoc(overrides: Partial<ApprovalDocumentItem> = {}): ApprovalDocumentItem {
  return {
    id: "pdf-1",
    businessType: "settlement",
    businessId: "set-1",
    title: "结算单",
    code: "JS-2026-001",
    applicantName: "张经办",
    approvedAt: "2026-12-20T04:00:00.000Z",
    available: true,
    unavailableReason: null,
    ...overrides
  };
}

function makeEndedProgress(overrides: Partial<ApprovalProgress> = {}): ApprovalProgress {
  return {
    id: "end-1",
    businessType: "takeover_review",
    businessId: "tk-1",
    title: "历史合同接管复核",
    businessTypeLabel: "历史合同接管复核",
    summary: "一期土建合同历史接管",
    businessCode: "JG-2026-001",
    projectId: "p-1",
    projectName: "滇中示范项目",
    applicant: { id: "u-1", name: "李经办" },
    applicantName: "李经办",
    handlerName: "李经办",
    status: "approved",
    resultLabel: "已通过",
    createdAt: "2026-12-10T02:00:00.000Z",
    updatedAt: "2026-12-12T04:00:00.000Z",
    currentNodeIndex: 0,
    currentNodeName: "流程已结束",
    nodes: [],
    pendingRecipients: [],
    reminderToken: "tok",
    canRemind: false,
    reminderUnavailableReason: null,
    nextRemindAt: null,
    viewerOnly: false,
    canHandle: false,
    history: [],
    reminders: [],
    ...overrides
  };
}

describe("ApprovalDocumentsPage P1-1 & P2-4 regressions", () => {
  beforeEach(() => {
    runtime.route = reactive({
      path: "/审批单留存",
      query: {},
      params: {},
      hash: ""
    });
    runtime.user = {
      id: "u-director",
      roleKeys: ["contract_director", "finance_director"],
      globalRoleKeys: ["contract_director", "finance_director"]
    };
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.listApprovalDocuments.mockReset();
    runtime.fetchRelatedApprovals.mockReset();
    runtime.fetchProjects.mockReset().mockResolvedValue([{ id: "p-1", name: "滇中示范项目" }]);
  });

  it("isolates pdf_forms docTypeOptions from independent review types and clears unsupported docType on return (no HTTP 400)", async () => {
    runtime.listApprovalDocuments.mockResolvedValue({
      items: [
        makePdfDoc({ id: "pdf-1", businessType: "settlement", title: "结算单" }),
        makePdfDoc({ id: "pdf-2", businessType: "temporary_contract_advance", title: "待补合同暂付款审批单" })
      ],
      nextCursor: null
    });
    runtime.fetchRelatedApprovals.mockImplementation(async (params: { outcome: string }) => {
      if (params.outcome === "approved") {
        return {
          items: [
            makeEndedProgress({ id: "end-tk", businessType: "takeover_review", businessTypeLabel: "历史合同接管复核" }),
            makeEndedProgress({ id: "end-ca", businessType: "contract_archive", businessTypeLabel: "合同归档复核" }),
            makeEndedProgress({ id: "end-ss", businessType: "signed_contract_settlement", businessTypeLabel: "已签合同结算复核" })
          ],
          nextCursor: null
        };
      }
      return {
        items: [
          makeEndedProgress({
            id: "end-rej-ca",
            businessType: "contract_archive",
            businessTypeLabel: "合同归档复核",
            status: "rejected",
            resultLabel: "已驳回"
          })
        ],
        nextCursor: null
      };
    });

    const { bindings, scope } = setupArchivePage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await flush();

    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(1);
    expect(bindings.docTypeOptions.value.map((o) => o.value)).toContain("temporary_contract_advance");

    // 1. Switch to all_ended -> independent review types appear ONLY in ended mode
    bindings.switchApprovedScope("all_ended");
    await flush();
    const endedOptionValues = bindings.docTypeOptions.value.map((o) => o.value);
    expect(endedOptionValues).toContain("takeover_review");
    expect(endedOptionValues).toContain("contract_archive");
    expect(endedOptionValues).toContain("signed_contract_settlement");

    // Select an independent review type while in all_ended
    bindings.selectedDocType.value = "takeover_review";
    bindings.applyServerFilters();
    await flush();
    // Still should NOT have hit listApprovalDocuments while in all_ended
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(1);

    // 2. Switch back to pdf_forms -> independent types vanish from dropdown, selectedDocType clears, and PDF table reloads cleanly without docType=takeover_review
    bindings.switchApprovedScope("pdf_forms");
    await flush();
    const pdfOptionValues = bindings.docTypeOptions.value.map((o) => o.value);
    expect(pdfOptionValues).not.toContain("takeover_review");
    expect(pdfOptionValues).not.toContain("contract_archive");
    expect(pdfOptionValues).not.toContain("signed_contract_settlement");
    expect(bindings.selectedDocType.value).toBe("");
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(2);
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith(undefined);

    // 3. Visit rejected_or_withdrawn, select contract_archive, and return via handleArchiveTabChange("approved")
    bindings.handleArchiveTabChange("rejected_or_withdrawn");
    await flush();
    expect(bindings.docTypeOptions.value.map((o) => o.value)).toContain("contract_archive");

    bindings.selectedDocType.value = "contract_archive";
    bindings.selectedProjectId.value = "p-1";
    bindings.applyServerFilters();
    await flush();

    bindings.handleArchiveTabChange("approved");
    await flush();
    expect(bindings.isPdfFormsMode.value).toBe(true);
    expect(bindings.selectedDocType.value).toBe("");
    expect(bindings.docTypeOptions.value.map((o) => o.value)).not.toContain("contract_archive");
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(3);
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith({ projectId: "p-1" });

    scope.stop();
  });

  it("reloads stale PDF table when filters or reset changed in ended views, and skips redundant reload when clean", async () => {
    runtime.listApprovalDocuments.mockResolvedValue({
      items: [makePdfDoc()],
      nextCursor: null
    });
    runtime.fetchRelatedApprovals.mockResolvedValue({
      items: [makeEndedProgress({ id: "end-set", businessType: "settlement", businessTypeLabel: "结算单" })],
      nextCursor: null
    });

    const { bindings, scope } = setupArchivePage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(1);

    // Switch to all_ended without changing filters, then return -> no redundant reload
    bindings.switchApprovedScope("all_ended");
    await flush();
    bindings.switchApprovedScope("pdf_forms");
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(1);

    // Switch to all_ended, apply supported formal docType + keyword, return -> reloads PDF with filters
    bindings.switchApprovedScope("all_ended");
    await flush();
    bindings.selectedDocType.value = "settlement";
    bindings.search.value = "钢筋";
    bindings.applyServerFilters();
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(1);

    bindings.switchApprovedScope("pdf_forms");
    await flush();
    expect(bindings.selectedDocType.value).toBe("settlement");
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(2);
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith({
      keyword: "钢筋",
      docType: "settlement"
    });

    // Switch to rejected_or_withdrawn, resetFilters(), return via tab -> reloads unfiltered PDF list
    bindings.handleArchiveTabChange("rejected_or_withdrawn");
    await flush();
    bindings.resetFilters();
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(2);

    bindings.handleArchiveTabChange("approved");
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(3);
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith(undefined);

    scope.stop();
  });

  it("reacts to route.query.tab and route.query.scope deep-link changes and reloads PDF on return", async () => {
    runtime.listApprovalDocuments.mockResolvedValue({
      items: [makePdfDoc()],
      nextCursor: null
    });
    runtime.fetchRelatedApprovals.mockResolvedValue({
      items: [makeEndedProgress({ id: "end-tk-q", businessType: "takeover_review", businessTypeLabel: "历史合同接管复核" })],
      nextCursor: null
    });

    const { bindings, scope } = setupArchivePage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await flush();

    expect(bindings.activeArchiveTab.value).toBe("approved");
    expect(bindings.approvedScope.value).toBe("pdf_forms");

    // In-app deep link to rejected_or_withdrawn
    runtime.route.query.tab = "rejected_or_withdrawn";
    await flush();
    expect(bindings.activeArchiveTab.value).toBe("rejected_or_withdrawn");
    expect(runtime.fetchRelatedApprovals).toHaveBeenCalledWith(
      { view: "ended", outcome: "rejected_or_withdrawn" },
      expect.any(AbortSignal)
    );

    // In-app deep link to approved + all_ended
    runtime.route.query.tab = "approved";
    runtime.route.query.scope = "all_ended";
    await flush();
    expect(bindings.activeArchiveTab.value).toBe("approved");
    expect(bindings.approvedScope.value).toBe("all_ended");
    expect(runtime.fetchRelatedApprovals).toHaveBeenCalledWith(
      { view: "ended", outcome: "approved" },
      expect.any(AbortSignal)
    );

    // Pick independent review type then deep-link back to pdf_forms
    bindings.selectedDocType.value = "takeover_review";
    await flush();
    runtime.route.query.scope = "pdf_forms";
    await flush();
    expect(bindings.isPdfFormsMode.value).toBe(true);
    expect(bindings.selectedDocType.value).toBe("");
    expect(runtime.listApprovalDocuments).toHaveBeenCalledTimes(2);
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith(undefined);

    scope.stop();
  });

  it("retries failed page-1 filtered load with load(false) instead of stale nextCursor, and retries failed load-more with cursor", async () => {
    // 1. Initial page 1 succeeds with a nextCursor
    runtime.listApprovalDocuments.mockResolvedValueOnce({
      items: [makePdfDoc({ id: "pdf-p1" })],
      nextCursor: "cursor-stale-page-2"
    });

    const { bindings, scope } = setupArchivePage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await flush();
    expect(bindings.nextCursor.value).toBe("cursor-stale-page-2");

    // 2. Filtered page-1 load fails while stale nextCursor is still non-null
    runtime.listApprovalDocuments.mockRejectedValueOnce(new Error("网络波动"));
    bindings.search.value = "混凝土";
    bindings.applyServerFilters();
    await flush();
    expect(bindings.error.value).toContain("网络波动");
    expect(bindings.nextCursor.value).toBe("cursor-stale-page-2");

    // 3. Clicking retry MUST call load(false) without stale cursor
    runtime.listApprovalDocuments.mockResolvedValueOnce({
      items: [makePdfDoc({ id: "pdf-filtered-1" })],
      nextCursor: "cursor-filtered-2"
    });
    bindings.retryActiveArchiveLoad();
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith({ keyword: "混凝土" });
    expect(bindings.items.value.map((row) => row.id)).toEqual(["pdf-filtered-1"]);
    expect(bindings.nextCursor.value).toBe("cursor-filtered-2");

    // 4. Load-more fails -> clicking retry MUST call load(true) with cursor-filtered-2
    runtime.listApprovalDocuments.mockRejectedValueOnce(new Error("分页超时"));
    await bindings.load(true);
    await flush();
    expect(bindings.error.value).toContain("分页超时");

    runtime.listApprovalDocuments.mockResolvedValueOnce({
      items: [makePdfDoc({ id: "pdf-filtered-2" })],
      nextCursor: null
    });
    bindings.retryActiveArchiveLoad();
    await flush();
    expect(runtime.listApprovalDocuments).toHaveBeenLastCalledWith({
      cursor: "cursor-filtered-2",
      keyword: "混凝土"
    });
    expect(bindings.items.value.map((row) => row.id)).toEqual(["pdf-filtered-1", "pdf-filtered-2"]);

    scope.stop();
  });

  it("sends real server-side filter params to fetchRelatedApprovals in ended views instead of filtering only the first 30 rows locally", async () => {
    runtime.listApprovalDocuments.mockResolvedValue({
      items: [makePdfDoc()],
      nextCursor: null
    });
    runtime.fetchRelatedApprovals
      .mockResolvedValueOnce({
        items: [makeEndedProgress({ id: "end-page1", businessCode: "JS-001" })],
        nextCursor: "progress-cursor:p1"
      })
      .mockResolvedValueOnce({
        items: [makeEndedProgress({ id: "end-hit-beyond-30", businessCode: "HT-099", summary: "第35条历史合同" })],
        nextCursor: "progress-cursor:filtered-p2"
      })
      .mockResolvedValueOnce({
        items: [makeEndedProgress({ id: "end-hit-p2", businessCode: "HT-100", summary: "第45条历史合同" })],
        nextCursor: null
      })
      .mockResolvedValueOnce({
        items: [makeEndedProgress({ id: "end-reset", businessCode: "JS-001" })],
        nextCursor: null
      });

    const { bindings, scope } = setupArchivePage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await flush();

    // Switch to all_ended
    bindings.switchApprovedScope("all_ended");
    await flush();
    expect(runtime.fetchRelatedApprovals).toHaveBeenLastCalledWith(
      { view: "ended", outcome: "approved" },
      expect.any(AbortSignal)
    );

    // Apply filters -> triggers server fetch with all active filter params
    bindings.search.value = "HT-099";
    bindings.selectedDocType.value = "contract_version";
    bindings.selectedProjectId.value = "p-1";
    bindings.applyServerFilters();
    await flush();
    expect(runtime.fetchRelatedApprovals).toHaveBeenLastCalledWith(
      {
        view: "ended",
        outcome: "approved",
        keyword: "HT-099",
        docType: "contract_version",
        projectId: "p-1"
      },
      expect.any(AbortSignal)
    );

    // Load more in ended view preserves all server filter params alongside cursor
    await (
      bindings as unknown as { loadEndedOutcome: (outcome: "approved" | "rejected_or_withdrawn", more: boolean) => Promise<void> }
    ).loadEndedOutcome("approved", true);
    await flush();
    expect(runtime.fetchRelatedApprovals).toHaveBeenLastCalledWith(
      {
        view: "ended",
        outcome: "approved",
        cursor: "progress-cursor:filtered-p2",
        keyword: "HT-099",
        docType: "contract_version",
        projectId: "p-1"
      },
      expect.any(AbortSignal)
    );

    // Reset filters triggers fresh unfiltered server fetch
    bindings.resetFilters();
    await flush();
    expect(runtime.fetchRelatedApprovals).toHaveBeenLastCalledWith(
      { view: "ended", outcome: "approved" },
      expect.any(AbortSignal)
    );

    scope.stop();
  });
});
