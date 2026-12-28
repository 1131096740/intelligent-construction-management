import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import type { WorkItemReadModel, WorkItemsReadModel } from "../../api/core-flow-read.api";
import type { ApprovalCenterRow, ApprovalCenterTabKey } from "./approval-center-view";

const runtime = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  user: {
    id: "applicant-1",
    name: "发起人甲",
    globalRoleKeys: ["contract_staff"],
    roleKeys: ["contract_staff"]
  },
  fetchWorkItems: vi.fn(),
  fetchRelatedApprovals: vi.fn()
}));

const reactiveRoute = reactive<{ path: string; query: Record<string, string>; params: Record<string, string> }>({
  path: "/审批中心",
  query: { view: "startedByMe" },
  params: {}
});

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
    useRoute: () => reactiveRoute,
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace,
      resolve: (to: unknown) => ({ href: String(to) }),
      back: vi.fn(),
      options: { history: { state: {} } }
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.user
  })
}));

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchWorkItems: (...args: unknown[]) => runtime.fetchWorkItems(...args)
  };
});

vi.mock("../../api/approval-progress.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/approval-progress.api")>();
  return {
    ...original,
    fetchRelatedApprovals: (...args: unknown[]) => runtime.fetchRelatedApprovals(...args)
  };
});

import ApprovalCenterPage from "./ApprovalCenterPage.vue";

function makeStartedWorkItem(index: number, overrides: Partial<WorkItemReadModel> = {}): WorkItemReadModel {
  return {
    id: `approval:inst-${index}`,
    approvalInstanceId: `inst-${index}`,
    progressInstanceId: `inst-${index}`,
    type: "approval",
    title: `付款审批 #${index}`,
    summary: `第 ${index} 笔付款申请`,
    projectName: "测试项目",
    businessCode: `FK-${String(index).padStart(3, "0")}`,
    businessType: "payment_request",
    businessId: `pay-${index}`,
    amountText: "¥1,000.00",
    currentNode: "财务主管审批",
    stayedText: "已停留 1 小时",
    submittedAt: "2026-12-20T08:00:00.000Z",
    nextAction: "等待审批",
    targetPath: `/付款管理/pay-${index}`,
    tone: "primary",
    applicantName: "发起人甲",
    handlerName: "发起人甲",
    businessStatus: "in_progress",
    canHandle: false,
    ...overrides
  };
}

function makeProgress(index: number, canWithdraw: boolean): ApprovalProgress {
  return {
    id: `inst-${index}`,
    businessType: "payment_request",
    businessId: `pay-${index}`,
    title: `付款审批 #${index}`,
    businessCode: `FK-${String(index).padStart(3, "0")}`,
    projectName: "测试项目",
    applicant: { id: "applicant-1", name: "发起人甲" },
    status: "in_progress",
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-20T09:00:00.000Z",
    currentNodeIndex: 0,
    currentNodeName: "财务主管审批",
    nodes: [],
    pendingRecipients: [],
    reminderToken: "tok",
    canRemind: false,
    reminderUnavailableReason: null,
    nextRemindAt: null,
    viewerOnly: false,
    canHandle: false,
    canWithdraw,
    withdrawHint: canWithdraw ? `可撤回 #${index}` : null,
    history: [],
    reminders: []
  };
}

function makeWorkItemsResponse(startedByMe: WorkItemReadModel[]): WorkItemsReadModel {
  return {
    generatedAt: "2026-12-28T00:00:00.000Z",
    visibleProjectCount: 1,
    queues: { pending: [], blocked: [], started: startedByMe, drafts: [] },
    approvalCenter: {
      pendingApproval: [],
      upcomingApproval: [
        makeStartedWorkItem(99, {
          id: "upcoming:inst-99",
          canHandle: false,
          myUpcomingNodeIndex: 2,
          myUpcomingNodeName: "董事长审批",
          nodesAheadCount: 1
        })
      ],
      startedByMe,
      handledByMe: []
    },
    approvalCenterMeta: {
      pendingApprovalTotal: 0,
      upcomingApprovalTotal: 1,
      startedByMeTotal: startedByMe.length,
      handledByMeTotal: 0
    }
  };
}

async function flushAll() {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function setupPage() {
  const pageComponent = ApprovalCenterPage as Component & {
    setup?: NonNullable<typeof ApprovalCenterPage.setup>;
  };
  const scope = effectScope();
  const vm = scope.run(() =>
    pageComponent.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    )
  ) as unknown as {
    activeView: Ref<ApprovalCenterTabKey>;
    activeRawRows: Ref<ApprovalCenterRow[]>;
    canWithdrawRow: (row: ApprovalCenterRow) => boolean;
  };
  return { scope, vm };
}

describe("ApprovalCenterPage startedByMe canWithdraw enrichment past 30 rows", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    reactiveRoute.query = { view: "startedByMe" };
    Object.defineProperty(globalThis, "window", {
      value: {
        history: { state: {} },
        matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout
      },
      configurable: true,
      writable: true
    });
  });

  it("uses direct GET /me/work-items canWithdraw for item 35+ without extra progress pagination", async () => {
    const started = Array.from({ length: 35 }, (_, idx) =>
      makeStartedWorkItem(idx + 1, { canWithdraw: idx + 1 === 35 })
    );
    runtime.fetchWorkItems.mockResolvedValue(makeWorkItemsResponse(started));
    runtime.fetchRelatedApprovals.mockResolvedValue({
      items: Array.from({ length: 30 }, (_, idx) => makeProgress(idx + 1, false)),
      nextCursor: "cursor-page-2"
    });

    const { scope, vm } = setupPage();
    await flushAll();

    const row35 = vm.activeRawRows.value.find((row) => row.id === "approval:inst-35");
    expect(row35?.canWithdraw).toBe(true);
    expect(vm.canWithdrawRow(row35!)).toBe(true);

    const row1 = vm.activeRawRows.value.find((row) => row.id === "approval:inst-1");
    expect(row1?.canWithdraw).toBe(false);
    expect(vm.canWithdrawRow(row1!)).toBe(false);

    // Did NOT unnecessarily paginate past page 1 because all startedByMe items already carried boolean canWithdraw
    expect(runtime.fetchRelatedApprovals).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it("auto-paginates fallback approval-progress beyond 30 rows when work-items omits canWithdraw", async () => {
    const started = Array.from({ length: 35 }, (_, idx) => makeStartedWorkItem(idx + 1));
    runtime.fetchWorkItems.mockResolvedValue(makeWorkItemsResponse(started));
    runtime.fetchRelatedApprovals.mockImplementation(
      async (input: { cursor?: string; view?: string }) => {
        if (!input?.cursor) {
          return {
            items: Array.from({ length: 30 }, (_, idx) => makeProgress(idx + 1, false)),
            nextCursor: "cursor-page-2"
          };
        }
        return {
          items: Array.from({ length: 5 }, (_, idx) => makeProgress(31 + idx, 31 + idx === 35)),
          nextCursor: null
        };
      }
    );

    const { scope, vm } = setupPage();
    await flushAll();

    expect(runtime.fetchRelatedApprovals).toHaveBeenCalledTimes(2);
    expect(runtime.fetchRelatedApprovals).toHaveBeenNthCalledWith(
      2,
      { cursor: "cursor-page-2", view: "all_active" },
      expect.any(AbortSignal)
    );

    const row35 = vm.activeRawRows.value.find((row) => row.id === "approval:inst-35");
    expect(row35?.canWithdraw).toBe(true);
    expect(row35?.withdrawHint).toBe("可撤回 #35");
    expect(vm.canWithdrawRow(row35!)).toBe(true);

    const row34 = vm.activeRawRows.value.find((row) => row.id === "approval:inst-34");
    expect(row34?.canWithdraw).toBe(false);
    expect(vm.canWithdrawRow(row34!)).toBe(false);
    scope.stop();
  });
});
