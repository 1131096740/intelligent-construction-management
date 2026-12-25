import { effectScope, nextTick, reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutTemplatePreviewReadModel } from "../../api/contract-workbench.api";

const runtime = vi.hoisted(() => ({
  route: { params: { layoutTemplateId: "layout-a" }, query: {} as Record<string, string> },
  beforeUnmount: [] as Array<() => unknown>,
  getLayoutTemplate: vi.fn(),
  getLatestLayoutTemplatePreview: vi.fn(),
  queueLayoutTemplatePreview: vi.fn(),
  getLayoutSourcePositions: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onBeforeUnmount: (fn: () => unknown) => runtime.beforeUnmount.push(fn),
    onMounted: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({ replace: vi.fn(), push: vi.fn() })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { roleKeys: ["contract_director"] } })
}));

vi.mock("../../lib/use-unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    requestClose: async () => true
  })
}));

vi.mock("../../api/contract-template-mapping.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/contract-template-mapping.api")>()),
  getLayoutSourcePositions: runtime.getLayoutSourcePositions
}));

vi.mock("../../api/contract-workbench.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/contract-workbench.api")>()),
  getLayoutTemplate: runtime.getLayoutTemplate,
  getLatestLayoutTemplatePreview: runtime.getLatestLayoutTemplatePreview,
  queueLayoutTemplatePreview: runtime.queueLayoutTemplatePreview
}));

import LayoutTemplateEditorPage from "./LayoutTemplateEditorPage.vue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type MutableValue<T> = { value: T };

interface PreviewVersion {
  id: string;
  versionNo: number;
  status: string;
  draftRevision: number;
  latestPreview: LayoutTemplatePreviewReadModel | null;
  availableActions: Array<{ key: string; enabled: boolean; label: string; disabledReason: string | null }>;
}

interface LayoutEditorBindings {
  detail: MutableValue<{ template: { id: string; name: string; contractTypeKey: string }; versions: PreviewVersion[] } | null>;
  selectedVersionId: MutableValue<string>;
  timer: MutableValue<number | undefined>;
  message: MutableValue<string>;
  selectVersion: () => Promise<void>;
  queuePreview: () => Promise<void>;
  loadPreview: () => Promise<void>;
  pollPreviewIfVisible: () => void;
  handlePreviewVisibilityChange: () => void;
  refreshDetail: (preferredVersionId?: string) => Promise<boolean>;
}

function makeVersion(id: string, versionNo: number): PreviewVersion {
  return {
    id,
    versionNo,
    status: "draft",
    draftRevision: 1,
    latestPreview: null,
    availableActions: [
      { key: "preview_source", enabled: true, label: "生成样张", disabledReason: null }
    ]
  };
}

function makePreview(id: string, status: LayoutTemplatePreviewReadModel["status"]): LayoutTemplatePreviewReadModel {
  return {
    id,
    status,
    sourceRevision: 1,
    previewPdfFileId: status === "succeeded" ? `pdf-${id}` : null
  } as LayoutTemplatePreviewReadModel;
}

function setupEditor() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      LayoutTemplateEditorPage as unknown as {
        setup: (
          props: Record<string, never>,
          context: { expose: () => void }
        ) => LayoutEditorBindings;
      }
    ).setup({}, { expose: () => undefined })
  );
  if (!bindings) throw new Error("layout template editor setup failed");
  return { bindings, scope };
}

describe("LayoutTemplateEditorPage preview polling race regression", () => {
  let nextTimerId = 1;
  const activeTimers = new Map<number, () => void>();

  beforeEach(() => {
    runtime.route = reactive({
      params: { layoutTemplateId: "layout-a" },
      query: {}
    });
    runtime.beforeUnmount.length = 0;
    runtime.getLayoutTemplate.mockReset();
    runtime.getLatestLayoutTemplatePreview.mockReset();
    runtime.queueLayoutTemplatePreview.mockReset();
    runtime.getLayoutSourcePositions.mockReset().mockImplementation(async (versionId: string) => ({
      versionId,
      draftRevision: 1,
      availableActions: [{ key: "preview_source", enabled: true }]
    }));

    nextTimerId = 1;
    activeTimers.clear();
    vi.stubGlobal("window", {
      setInterval: vi.fn((fn: () => void) => {
        const id = nextTimerId++;
        activeTimers.set(id, fn);
        return id;
      }),
      clearInterval: vi.fn((id?: number) => {
        if (typeof id === "number") activeTimers.delete(id);
      })
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ignores stale loadPreview results/errors after version switch and clears timer cleanly on selectVersion", async () => {
    const versionA = makeVersion("ver-a", 1);
    const versionB = makeVersion("ver-b", 2);
    const pollA = deferred<LayoutTemplatePreviewReadModel>();
    const pollB = deferred<LayoutTemplatePreviewReadModel>();

    runtime.queueLayoutTemplatePreview
      .mockResolvedValueOnce(makePreview("job-a", "queued"))
      .mockResolvedValueOnce(makePreview("job-b", "queued"));
    runtime.getLatestLayoutTemplatePreview
      .mockReturnValueOnce(pollA.promise)
      .mockReturnValueOnce(pollB.promise);

    const { bindings, scope } = setupEditor();
    bindings.detail.value = {
      template: { id: "layout-a", name: "版式 A", contractTypeKey: "labor" },
      versions: [versionA, versionB]
    };
    bindings.selectedVersionId.value = "ver-a";

    // Queue preview on V1 and fire a poll
    await bindings.queuePreview();
    expect(bindings.timer.value).toBeDefined();
    expect(activeTimers.size).toBe(1);
    bindings.pollPreviewIfVisible();
    expect(runtime.getLatestLayoutTemplatePreview).toHaveBeenCalledWith("ver-a");

    // Switch to V2 via selectVersion() -> must clear timer AND reset timer.value = undefined
    bindings.selectedVersionId.value = "ver-b";
    await bindings.selectVersion();
    expect(bindings.timer.value).toBeUndefined();
    expect(activeTimers.size).toBe(0);

    // Visibility change while not polling on V2 MUST NOT trigger a poll
    bindings.handlePreviewVisibilityChange();
    expect(runtime.getLatestLayoutTemplatePreview).toHaveBeenCalledTimes(1);

    // Queue preview on V2 and trigger V2's first poll (must NOT be blocked by stale V1 poll!)
    await bindings.queuePreview();
    const timerForB = bindings.timer.value;
    expect(timerForB).toBeDefined();
    bindings.pollPreviewIfVisible();
    expect(runtime.getLatestLayoutTemplatePreview).toHaveBeenCalledTimes(2);
    expect(runtime.getLatestLayoutTemplatePreview).toHaveBeenLastCalledWith("ver-b");

    // Stale V1 poll resolves late with succeeded -> MUST NOT overwrite V1 or V2 or stop V2's timer
    pollA.resolve(makePreview("job-a", "succeeded"));
    await pollA.promise;
    await nextTick();

    expect(versionA.latestPreview?.status).toBe("queued");
    expect(versionB.latestPreview?.status).toBe("queued");
    expect(bindings.timer.value).toBe(timerForB);
    expect(activeTimers.has(timerForB!)).toBe(true);

    // V2 poll resolves with succeeded -> updates V2 and stops timer cleanly
    pollB.resolve(makePreview("job-b", "succeeded"));
    await pollB.promise;
    await nextTick();

    expect(versionB.latestPreview?.status).toBe("succeeded");
    expect(bindings.timer.value).toBeUndefined();
    expect(activeTimers.size).toBe(0);

    scope.stop();
  });

  it("ignores stale loadPreview rejection after layoutLoadGeneration advances via refreshDetail", async () => {
    const versionA = makeVersion("ver-a", 1);
    const stalePoll = deferred<LayoutTemplatePreviewReadModel>();
    runtime.getLatestLayoutTemplatePreview.mockReturnValueOnce(stalePoll.promise);
    runtime.getLayoutTemplate.mockResolvedValueOnce({
      template: { id: "layout-a", name: "版式 A", contractTypeKey: "labor" },
      versions: [makeVersion("ver-a", 1)]
    });

    const { bindings, scope } = setupEditor();
    bindings.detail.value = {
      template: { id: "layout-a", name: "版式 A", contractTypeKey: "labor" },
      versions: [versionA]
    };
    bindings.selectedVersionId.value = "ver-a";

    const loadPreviewPromise = bindings.loadPreview();
    await bindings.refreshDetail("ver-a");
    bindings.message.value = "";

    stalePoll.reject(new Error("旧预览请求失败"));
    await loadPreviewPromise;
    await nextTick();

    expect(bindings.message.value).toBe("");
    scope.stop();
  });
});
