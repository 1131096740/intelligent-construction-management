import { effectScope, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TemporaryContractAdvanceDetailReadModel } from "@jiangkong/shared-domain";

const runtime = vi.hoisted(() => ({
  route: {
    params: { advanceId: "adv-1" } as Record<string, string>,
    path: "/待补合同暂付款/adv-1",
    query: {} as Record<string, string>,
    hash: ""
  },
  routerPush: vi.fn(),
  mounted: [] as Array<() => unknown>,
  fetchTemporaryContractAdvanceDetail: vi.fn(),
  reviewTemporaryContractAdvanceApproval: vi.fn(),
  reviewTemporaryContractAdvanceExpenseConversion: vi.fn(),
  verifyUnlockPassword: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({ push: runtime.routerPush }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    verifyUnlockPassword: runtime.verifyUnlockPassword
  })
}));

vi.mock("../../api/temporary-contract-advance.api", () => ({
  abandonTemporaryContractAdvance: vi.fn(),
  bindTemporaryContractAdvanceToContract: vi.fn(),
  fetchTemporaryContractAdvanceDetail: runtime.fetchTemporaryContractAdvanceDetail,
  recordTemporaryContractAdvanceExecution: vi.fn(),
  recordTemporaryContractAdvanceRefund: vi.fn(),
  requestTemporaryContractAdvanceExpenseConversion: vi.fn(),
  reviewTemporaryContractAdvanceApproval: runtime.reviewTemporaryContractAdvanceApproval,
  reviewTemporaryContractAdvanceExpenseConversion:
    runtime.reviewTemporaryContractAdvanceExpenseConversion,
  reviseTemporaryContractAdvance: vi.fn(),
  uploadTemporaryContractAdvanceAttachment: vi.fn(),
  uploadTemporaryContractAdvanceVoucher: vi.fn(),
  withdrawTemporaryContractAdvanceApproval: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  downloadPrivateFileByTicket: vi.fn(),
  getPrivateFileDownloadTicketCapability: vi.fn()
}));

import TemporaryContractAdvanceDetailPage from "./TemporaryContractAdvanceDetailPage.vue";

interface DetailBindings {
  isMainApprovalParallel: { value: boolean };
  mainPendingDuties: { value: Array<{ nodeIndex: number; name: string }> };
  selectedMainDutyNodeIndex: { value: number | undefined };
  canAdjustMainApprovedAmount: { value: boolean };
  mainRequiresSelfReview: { value: boolean };
  mainTargetNodeIndex: { value: number };
  approveAmountYuan: { value: string };
  approveComment: { value: string };
  approveSelfReason: { value: string };
  approveSelfPassword: { value: string };
  openMainApprovalConfirm: (decision: "approve" | "return_to_applicant" | "reject") => void;
  submitMainApproval: (values: { reason: string; password: string }) => Promise<void>;
  selectedExpenseDutyNodeIndexes: { value: Record<string, number> };
  getExpensePendingDuties: (
    conv: TemporaryContractAdvanceDetailReadModel["expenseConversions"][number]
  ) => Array<{ nodeIndex: number; name: string }>;
  expenseRequiresSelfReview: (
    conv: TemporaryContractAdvanceDetailReadModel["expenseConversions"][number]
  ) => boolean;
  openExpenseConversionApprovalConfirm: (
    conv: TemporaryContractAdvanceDetailReadModel["expenseConversions"][number],
    decision: "approve" | "reject"
  ) => void;
  submitExpenseConversionApproval: (values: { reason: string; password: string }) => Promise<void>;
}

function makeDetailFixture(
  overrides: Partial<TemporaryContractAdvanceDetailReadModel> = {}
): TemporaryContractAdvanceDetailReadModel {
  return {
    item: {
      id: "adv-1",
      code: "ZFK-20261214-0001",
      projectId: "proj-1",
      projectCode: "P001",
      projectName: "贵阳示范项目",
      status: "approval_pending",
      statusLabel: "特批审批中",
      payerCompanyEntityId: "comp-1",
      payerCompanyNameSnapshot: "贵州建工一公司",
      payeeBusinessPartyId: null,
      payeeNameSnapshot: "贵州恒兴建材",
      payeeCreditCodeSnapshot: null,
      expectedContractSummary: "抢工钢材急付",
      urgencyReason: "钢厂锁价",
      expectedSignDate: "2026-12-30",
      requestedAmountCents: "15000000",
      approvedAmountCents: null,
      paidAmountCents: "0",
      convertedAmountCents: "0",
      refundedAmountCents: "0",
      expenseConvertedAmountCents: "0",
      pendingExpenseConversionAmountCents: "0",
      openBalanceCents: "0",
      availableForClosureCents: "0",
      isOverdue: false,
      overdueDays: 0,
      applicantUserId: "u-applicant",
      applicantName: "经办人",
      createdAt: "2026-12-14T01:00:00.000Z",
      updatedAt: "2026-12-14T01:00:00.000Z",
      closedAt: null
    },
    payeeBankName: null,
    payeeBankAccount: null,
    attachments: [],
    executions: [],
    contractConversions: [],
    refunds: [],
    expenseConversions: [],
    approval: {
      instanceId: "app-1",
      status: "in_progress",
      isParallel: true,
      currentNodeIndex: 0,
      currentNodeName: "财务主管、董事长/总经理",
      updatedAt: "2026-12-14T01:00:00.000Z",
      canApprove: true,
      canReturn: true,
      canReject: true,
      canWithdraw: false,
      requiresSelfReviewConfirmation: false,
      pendingDuties: [
        {
          nodeIndex: 2,
          name: "财务主管",
          roleKeys: ["finance_director"],
          canAdjustApprovedAmount: false,
          requiresSelfReviewConfirmation: false
        },
        {
          nodeIndex: 3,
          name: "董事长/总经理",
          roleKeys: ["chairman", "general_manager"],
          canAdjustApprovedAmount: true,
          requiresSelfReviewConfirmation: true
        }
      ],
      nodes: [
        { index: 0, name: "项目经理", status: "current", roleKeys: ["project_manager"] },
        { index: 1, name: "合同部主管", status: "current", roleKeys: ["contract_director"] },
        { index: 2, name: "财务主管", status: "current", roleKeys: ["finance_director"] },
        {
          index: 3,
          name: "董事长/总经理",
          status: "current",
          roleKeys: ["chairman", "general_manager"]
        }
      ],
      logs: []
    },
    capabilities: {
      canRevise: false,
      canAbandon: false,
      canExecute: false,
      canBindContract: false,
      canRefund: false,
      canRequestExpenseConversion: false
    },
    bindableContracts: [],
    ...overrides
  };
}

function setupDetailPage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      TemporaryContractAdvanceDetailPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => DetailBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("Failed to setup TemporaryContractAdvanceDetailPage");
  return { bindings, scope };
}

describe("TemporaryContractAdvanceDetailPage parallel approval UX", () => {
  beforeEach(() => {
    runtime.route = reactive({
      params: { advanceId: "adv-1" },
      path: "/待补合同暂付款/adv-1",
      query: {},
      hash: ""
    });
    runtime.mounted.length = 0;
    runtime.routerPush.mockReset();
    runtime.fetchTemporaryContractAdvanceDetail.mockReset();
    runtime.reviewTemporaryContractAdvanceApproval.mockReset();
    runtime.reviewTemporaryContractAdvanceExpenseConversion.mockReset();
    runtime.verifyUnlockPassword.mockReset();
    runtime.reviewTemporaryContractAdvanceApproval.mockResolvedValue({
      id: "adv-1",
      code: "ZFK-20261214-0001",
      status: "approval_pending",
      approvedAmountCents: null
    });
    runtime.reviewTemporaryContractAdvanceExpenseConversion.mockResolvedValue({
      id: "conv-1",
      code: "ZFY-20261214-0001",
      status: "approval_pending",
      advanceStatus: "paid_open"
    });
    runtime.verifyUnlockPassword.mockResolvedValue(undefined);
  });

  it("gates approvedAmountCents and self-review strictly by selected parallel duty and passes expectedNodeIndex", async () => {
    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValue(makeDetailFixture());

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.isMainApprovalParallel.value).toBe(true);
    expect(bindings.mainPendingDuties.value.map((d) => d.nodeIndex)).toEqual([2, 3]);
    expect(bindings.selectedMainDutyNodeIndex.value).toBe(2);
    // Finance director duty CANNOT adjust approvedAmountCents and does NOT require self-review
    expect(bindings.canAdjustMainApprovedAmount.value).toBe(false);
    expect(bindings.mainRequiresSelfReview.value).toBe(false);

    // Submitting as finance_director sends expectedNodeIndex=2 and omits approvedAmountCents
    bindings.approveAmountYuan.value = "120000.00";
    bindings.openMainApprovalConfirm("approve");
    await bindings.submitMainApproval({ reason: "", password: "" });

    expect(runtime.reviewTemporaryContractAdvanceApproval).toHaveBeenCalledWith(
      "adv-1",
      expect.objectContaining({
        decision: "approve",
        expectedNodeIndex: 2
      })
    );
    const firstPayload = runtime.reviewTemporaryContractAdvanceApproval.mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(firstPayload.approvedAmountCents).toBeUndefined();
    expect(firstPayload.selfReviewReason).toBeUndefined();

    // Switching to executive duty (node 3) enables amount adjustment AND duty-specific self-review
    bindings.selectedMainDutyNodeIndex.value = 3;
    expect(bindings.canAdjustMainApprovedAmount.value).toBe(true);
    expect(bindings.mainRequiresSelfReview.value).toBe(true);

    bindings.approveAmountYuan.value = "120000.00";
    bindings.openMainApprovalConfirm("approve");
    await bindings.submitMainApproval({ reason: "董事长自审确认", password: "pw-1" });

    expect(runtime.reviewTemporaryContractAdvanceApproval).toHaveBeenLastCalledWith(
      "adv-1",
      expect.objectContaining({
        decision: "approve",
        expectedNodeIndex: 3,
        approvedAmountCents: "12000000",
        selfReviewReason: "董事长自审确认",
        confirmationPassword: "pw-1"
      })
    );

    scope.stop();
  });

  it("supports multi-duty selection and per-duty self-review on 2-duty parallel expense conversion", async () => {
    const conv: TemporaryContractAdvanceDetailReadModel["expenseConversions"][number] = {
      id: "conv-1",
      code: "ZFY-20261214-0001",
      amountCents: "2000000",
      costCategoryCode: "temporary_machinery_shift",
      costCategoryLabel: "临时机械台班/租赁",
      reason: "不再补签合同",
      status: "approval_pending",
      statusLabel: "待财务主管与董事长/总经理审批",
      requestedByUserId: "u-pm",
      requestedByName: "项目经理",
      approvedAt: null,
      createdAt: "2026-12-14T02:00:00.000Z",
      updatedAt: "2026-12-14T02:00:00.000Z",
      approval: {
        instanceId: "app-conv-1",
        status: "in_progress",
        isParallel: true,
        currentNodeIndex: 0,
        currentNodeName: "财务主管、董事长/总经理",
        updatedAt: "2026-12-14T02:00:00.000Z",
        canApprove: true,
        canReject: true,
        requiresSelfReviewConfirmation: false,
        pendingDuties: [
          {
            nodeIndex: 0,
            name: "财务主管",
            roleKeys: ["finance_director"],
            requiresSelfReviewConfirmation: false
          },
          {
            nodeIndex: 1,
            name: "董事长/总经理",
            roleKeys: ["chairman", "general_manager"],
            requiresSelfReviewConfirmation: true
          }
        ],
        nodes: [
          { index: 0, name: "财务主管", status: "current", roleKeys: ["finance_director"] },
          {
            index: 1,
            name: "董事长/总经理",
            status: "current",
            roleKeys: ["chairman", "general_manager"]
          }
        ],
        logs: []
      }
    };

    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValue(
      makeDetailFixture({
        expenseConversions: [conv]
      })
    );

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.getExpensePendingDuties(conv).map((d) => d.nodeIndex)).toEqual([0, 1]);
    expect(bindings.selectedExpenseDutyNodeIndexes.value["conv-1"]).toBe(0);
    expect(bindings.expenseRequiresSelfReview(conv)).toBe(false);

    // Switch to executive duty (nodeIndex=1)
    bindings.selectedExpenseDutyNodeIndexes.value["conv-1"] = 1;
    expect(bindings.expenseRequiresSelfReview(conv)).toBe(true);

    bindings.openExpenseConversionApprovalConfirm(conv, "approve");
    await bindings.submitExpenseConversionApproval({ reason: "董事长自审转费用", password: "pw-2" });

    expect(runtime.verifyUnlockPassword).not.toHaveBeenCalled();
    expect(runtime.reviewTemporaryContractAdvanceExpenseConversion).toHaveBeenCalledWith(
      "adv-1",
      "conv-1",
      expect.objectContaining({
        decision: "approve",
        expectedNodeIndex: 1,
        selfReviewReason: "董事长自审转费用",
        confirmationPassword: "pw-2"
      })
    );

    scope.stop();
  });

  it("preserves legacy serial approval behavior when isParallel and pendingDuties are absent", async () => {
    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValue(
      makeDetailFixture({
        approval: {
          instanceId: "app-legacy",
          status: "in_progress",
          currentNodeIndex: 3,
          currentNodeName: "董事长/总经理",
          updatedAt: "2026-12-14T01:00:00.000Z",
          canApprove: true,
          canReturn: true,
          canReject: true,
          canWithdraw: false,
          requiresSelfReviewConfirmation: false,
          nodes: [
            { index: 0, name: "项目经理", status: "approved", roleKeys: ["project_manager"] },
            { index: 1, name: "合同部主管", status: "approved", roleKeys: ["contract_director"] },
            { index: 2, name: "财务主管", status: "approved", roleKeys: ["finance_director"] },
            {
              index: 3,
              name: "董事长/总经理",
              status: "current",
              roleKeys: ["chairman", "general_manager"]
            }
          ],
          logs: []
        }
      })
    );

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.isMainApprovalParallel.value).toBe(false);
    expect(bindings.canAdjustMainApprovedAmount.value).toBe(true);
    expect(bindings.mainTargetNodeIndex.value).toBe(3);

    bindings.approveAmountYuan.value = "135000.00";
    bindings.openMainApprovalConfirm("approve");
    await bindings.submitMainApproval({ reason: "", password: "" });

    expect(runtime.reviewTemporaryContractAdvanceApproval).toHaveBeenCalledWith(
      "adv-1",
      expect.objectContaining({
        decision: "approve",
        expectedNodeIndex: 3,
        approvedAmountCents: "13500000"
      })
    );

    scope.stop();
  });
});
