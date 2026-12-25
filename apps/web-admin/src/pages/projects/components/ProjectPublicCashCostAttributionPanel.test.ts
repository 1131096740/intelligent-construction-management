import { readFileSync } from "node:fs";
import { effectScope, nextTick, type Ref } from "vue";
import { createStoreRegistry, setActiveStoreRegistry } from "../../../stores/reactive-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../../auth/auth.store";
import ProjectPublicCashCostAttributionPanel from "./ProjectPublicCashCostAttributionPanel.vue";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  messageSuccess: vi.fn(),
  messageError: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("../../../api/api-fetch", () => ({
  apiFetch: mocks.apiFetch
}));

vi.mock("../../../api/project-operating-profile.api", () => ({
  fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: mocks.messageSuccess,
    error: mocks.messageError
  }
}));

import {
  abandonCostAttribution,
  resubmitCostAttribution,
  updateCostAttributionDraft,
  withdrawCostAttribution,
  type CostAttributionConfirmation,
  type CostAttributionPage
} from "../../../api/cost-attribution.api";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

function makeConfirmation(
  overrides: Partial<CostAttributionConfirmation> = {}
): CostAttributionConfirmation {
  return {
    id: "confirm-1",
    factId: "fact-1",
    expenseCashCostLinkId: "link-1",
    attributedAmountCents: "50000",
    factCode: "BX-2026-001",
    status: "pending_review",
    statusLabel: "待财务主管确认",
    companyEntityId: "company-a",
    companyEntityVersionId: "company-a-v1",
    companyName: "甲公司",
    reason: "初次归属甲公司",
    requestedByUserId: "user-requester",
    requestedAt: "2026-12-20T08:00:00.000Z",
    reviewedByUserId: null,
    reviewedAt: null,
    reviewReason: null,
    revision: 1,
    canWithdraw: true,
    canEditDraft: false,
    canResubmit: false,
    canAbandon: false,
    ...overrides
  };
}

interface PanelBindings {
  withdrawVisible: Ref<boolean>;
  draftDialogVisible: Ref<boolean>;
  draftForm: { companyEntityId: string; reason: string };
  canWithdrawRow: (row: CostAttributionConfirmation) => boolean;
  canEditDraftRow: (row: CostAttributionConfirmation) => boolean;
  canResubmitRow: (row: CostAttributionConfirmation) => boolean;
  canAbandonRow: (row: CostAttributionConfirmation) => boolean;
  openWithdrawDialog: (row: CostAttributionConfirmation) => void;
  handleConfirmWithdraw: (reason: string) => Promise<void>;
  openEditDraftDialog: (row: CostAttributionConfirmation) => Promise<void>;
  handleSaveDraft: () => Promise<void>;
  handleSaveAndResubmit: () => Promise<void>;
  handleAbandonDraft: (row: CostAttributionConfirmation) => Promise<void>;
}

describe("cost-attribution API & ProjectPublicCashCostAttributionPanel Wave 3 lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    const auth = useAuthStore();
    auth.user = {
      id: "user-requester",
      username: "req",
      name: "发起人",
      roleKeys: ["comprehensive_director"],
      globalRoleKeys: ["comprehensive_director"],
      projectRoleKeys: {}
    } as never;
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "project-1",
      participatingCompanies: [
        { companyEntityId: "company-a", companyName: "甲公司", status: "active" },
        { companyEntityId: "company-b", companyName: "乙公司", status: "active" }
      ]
    });
  });

  it("calls withdraw, draft PATCH, resubmit, and abandon endpoints in cost-attribution.api.ts", async () => {
    mocks.apiFetch.mockImplementation(async () => jsonResponse(makeConfirmation()));

    await withdrawCostAttribution("project-1", "confirm-1", { revision: 1, reason: "选错公司" });
    await updateCostAttributionDraft("project-1", "confirm-1", {
      companyEntityId: "company-b",
      reason: "改归属乙公司",
      revision: 2
    });
    await resubmitCostAttribution("project-1", "confirm-1", {
      companyEntityId: "company-b",
      reason: "改归属乙公司",
      revision: 3
    });
    await abandonCostAttribution("project-1", "confirm-1", { revision: 4, reason: "取消归属" });

    expect(mocks.apiFetch).toHaveBeenNthCalledWith(
      1,
      "/projects/project-1/cost-attributions/confirm-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );
    expect(mocks.apiFetch).toHaveBeenNthCalledWith(
      2,
      "/projects/project-1/cost-attributions/confirm-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );
    expect(mocks.apiFetch).toHaveBeenNthCalledWith(
      3,
      "/projects/project-1/cost-attributions/confirm-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );
    expect(mocks.apiFetch).toHaveBeenNthCalledWith(
      4,
      "/projects/project-1/cost-attributions/confirm-1/abandon",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("wires ApprovalWithdrawDialog and draft edit/resubmit/abandon loop with TDesign controls only", () => {
    const source = readFileSync(
      new URL("./ProjectPublicCashCostAttributionPanel.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain("撤回成本归属确认");
    expect(source).toContain("编辑成本归属草稿");
    expect(source).toContain("保存草稿");
    expect(source).toContain("保存并重新提交");
    expect(source).toContain("重新提交");
    expect(source).toContain("放弃");
    expect(source).not.toMatch(/<(?:table|button|input|select|textarea|dialog)\b/i);
  });

  it("supports requester withdraw, draft edit, resubmit, and abandon interactions while hiding actions from non-owners", async () => {
    const initialRow = makeConfirmation();
    const draftRow = makeConfirmation({
      status: "draft",
      statusLabel: "草稿",
      revision: 2,
      canWithdraw: false,
      canEditDraft: true,
      canResubmit: true,
      canAbandon: true
    });
    const otherUserRow = makeConfirmation({
      id: "confirm-other",
      requestedByUserId: "someone-else",
      canWithdraw: false
    });

    let currentRow = initialRow;
    const page: CostAttributionPage = {
      candidates: [],
      confirmations: [initialRow, draftRow, otherUserRow]
    };

    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path.endsWith("/withdraw")) {
        currentRow = draftRow;
        return jsonResponse(draftRow);
      }
      if (path.endsWith("/draft")) {
        return jsonResponse({ ...draftRow, companyEntityId: "company-b", companyName: "乙公司", revision: 3 });
      }
      if (path.endsWith("/resubmit")) {
        return jsonResponse({ ...initialRow, companyEntityId: "company-b", companyName: "乙公司", revision: 4 });
      }
      if (path.endsWith("/abandon")) {
        return jsonResponse({ ...draftRow, status: "abandoned", statusLabel: "已放弃", revision: 3, canAbandon: false });
      }
      return jsonResponse({ candidates: [], confirmations: [currentRow, otherUserRow] });
    });

    const emit = vi.fn();
    const scope = effectScope();
    const setupFn = (
      ProjectPublicCashCostAttributionPanel as unknown as {
        setup: (
          props: {
            costAttribution: CostAttributionPage | null;
            needsReview: boolean;
            error: string;
            projectId?: string;
          },
          ctx: { emit: typeof emit; expose: () => void }
        ) => PanelBindings;
      }
    ).setup;
    const vm = scope.run(() =>
      setupFn(
        {
          costAttribution: page,
          needsReview: false,
          error: "",
          projectId: "project-1"
        },
        { emit, expose: () => undefined }
      )
    )!;

    expect(vm.canWithdrawRow(initialRow)).toBe(true);
    expect(vm.canWithdrawRow(otherUserRow)).toBe(false);
    expect(vm.canEditDraftRow(draftRow)).toBe(true);
    expect(vm.canResubmitRow(draftRow)).toBe(true);
    expect(vm.canAbandonRow(draftRow)).toBe(true);

    // Withdraw flow (optional reason, no password)
    vm.openWithdrawDialog(initialRow);
    expect(vm.withdrawVisible.value).toBe(true);
    await vm.handleConfirmWithdraw("改派承担公司");
    await nextTick();
    expect(vm.withdrawVisible.value).toBe(false);
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      "/projects/project-1/cost-attributions/confirm-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ revision: 1, reason: "改派承担公司" })
      })
    );

    // Edit draft & save
    await vm.openEditDraftDialog(draftRow);
    expect(vm.draftDialogVisible.value).toBe(true);
    vm.draftForm.companyEntityId = "company-b";
    vm.draftForm.reason = "改为乙公司承担";
    await vm.handleSaveDraft();
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      "/projects/project-1/cost-attributions/confirm-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ companyEntityId: "company-b", reason: "改为乙公司承担", revision: 2 })
      })
    );

    // Edit draft & save-and-resubmit
    await vm.openEditDraftDialog(draftRow);
    vm.draftForm.companyEntityId = "company-b";
    vm.draftForm.reason = "确认提交乙公司";
    await vm.handleSaveAndResubmit();
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      "/projects/project-1/cost-attributions/confirm-1/resubmit",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ companyEntityId: "company-b", reason: "确认提交乙公司", revision: 2 })
      })
    );

    // Abandon draft
    await vm.handleAbandonDraft(draftRow);
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      "/projects/project-1/cost-attributions/confirm-1/abandon",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ revision: 2 })
      })
    );

    scope.stop();
  });
});
