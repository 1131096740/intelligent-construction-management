import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { createSSRApp, defineComponent, h, type Component, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ContractEconomicReviewPanel from "./ContractEconomicReviewPanel.vue";

const runtime = vi.hoisted(() => ({
  fetchEconomicReviews: vi.fn(),
  decideEconomicReview: vi.fn(),
  prepareEconomicReview: vi.fn(),
  prepareEconomicSettlement: vi.fn()
}));

vi.mock("../api/contract-economic-review.api", () => ({
  fetchEconomicReviews: runtime.fetchEconomicReviews,
  decideEconomicReview: runtime.decideEconomicReview,
  prepareEconomicReview: runtime.prepareEconomicReview,
  prepareEconomicSettlement: runtime.prepareEconomicSettlement
}));

vi.mock("../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { id: "user-1", roleKeys: ["contract_director"] } })
}));

interface PanelBindings {
  review: (id: string, revision: number, action: "confirm" | "return") => void;
  save: () => Promise<void>;
  reason: Ref<string>;
  password: Ref<string>;
}

describe("ContractEconomicReviewPanel payload compatibility", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.resetAllMocks();
    runtime.fetchEconomicReviews.mockResolvedValue({
      canPrepare: true,
      canReview: true,
      documents: [],
      candidates: [],
      reviews: [],
      pendingSettlements: []
    });
    runtime.decideEconomicReview.mockResolvedValue({ ok: true });
  });

  it("submits decision payload matching DecideEconomicReviewDto without leaking id into request body", async () => {
    const panel = ContractEconomicReviewPanel as unknown as Component & {
      setup: (props: object, context: object) => PanelBindings;
    };
    let bindings!: PanelBindings;
    const app = createSSRApp({
      ...panel,
      setup(props: object, context: object) {
        bindings = panel.setup(props, context);
        return bindings;
      }
    } as Component, { projectId: "project-1" });

    for (const name of [
      "TAlert",
      "TButton",
      "TFormItem",
      "TInput",
      "TTextarea",
      "TSelect",
      "TRadio",
      "TRadioGroup",
      "TDialog",
      "JgFullscreenActionPage",
      "DutySmsStatusPanel",
      "ApprovalDocumentDownload"
    ]) {
      app.component(name, defineComponent({
        setup(_, { slots }) {
          return () => h("div", slots.default?.());
        }
      }));
    }

    await renderToString(app);
    bindings.review("review-1", 3, "confirm");
    bindings.reason.value = "核对无误";
    bindings.password.value = "Secret-Pass-123!";
    await bindings.save();

    expect(runtime.decideEconomicReview).toHaveBeenCalledTimes(1);
    const [reviewId, payload] = runtime.decideEconomicReview.mock.calls[0] as [
      string,
      Record<string, unknown>
    ];
    expect(reviewId).toBe("review-1");
    expect(payload).toEqual({
      revision: 3,
      decision: "confirm",
      reason: "核对无误",
      confirmationPassword: "Secret-Pass-123!"
    });
    expect(payload).not.toHaveProperty("id");
  });
});
