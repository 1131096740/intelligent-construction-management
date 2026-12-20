import { effectScope, reactive } from "vue";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  route: { query: {} as Record<string, string> },
  mounted: [] as Array<() => unknown>,
  fetchProjects: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  useSSRContext: () => ({ modules: new Set<string>() })
}));
vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));
vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: reactive({ id: "u-1" }), verifyUnlockPassword: vi.fn() })
}));
vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: runtime.fetchProjects,
  saveBlob: vi.fn()
}));

import SignedContractSettlementPage from "./SignedContractSettlementPage.vue";

const page = readFileSync(
  new URL("./SignedContractSettlementPage.vue", import.meta.url),
  "utf8"
);

type Ref<T> = { value: T };
type SignedSettlementBindings = {
  amount: Ref<string>;
  amountValidationError: Ref<string>;
};

function setupPage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      SignedContractSettlementPage as unknown as {
        setup: (p: object, c: { expose: () => void; emit: () => void }) => SignedSettlementBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("setup failed");
  return { bindings, scope };
}

describe("SignedContractSettlementPage UX polish", () => {
  beforeEach(() => {
    runtime.mounted.length = 0;
    runtime.fetchProjects.mockReset();
    runtime.fetchProjects.mockResolvedValue([]);
  });

  it("guides users clearly before a project or contract is selected", () => {
    expect(page).toContain("请先在上方选择「项目」与「合同」");
    expect(page).toContain("请先在上方选择「合同」");
    expect(page).toContain("请选择关联合同以开启「保存草稿 / 提交主管复核」操作按钮");
  });

  it("allows valid negative reversals (<= -0.01) while blocking zero and sub-cent absolute amounts", () => {
    const { bindings, scope } = setupPage();

    bindings.amount.value = "-500.00";
    expect(bindings.amountValidationError.value).toBe("");

    bindings.amount.value = "0.01";
    expect(bindings.amountValidationError.value).toBe("");

    bindings.amount.value = "-0.01";
    expect(bindings.amountValidationError.value).toBe("");

    bindings.amount.value = "0";
    expect(bindings.amountValidationError.value).toContain("不能为 0 元");

    bindings.amount.value = "0.0049";
    expect(bindings.amountValidationError.value).toContain("绝对值不能小于 0.01 元");

    bindings.amount.value = "-0.0049";
    expect(bindings.amountValidationError.value).toContain("绝对值不能小于 0.01 元");

    scope.stop();
  });

  it("provides collapsible category/deduction/retention calculation and lightweight invoice slot card", () => {
    expect(page).toContain("结算分类与扣款/质保金辅助核算（选填）");
    expect(page).toContain("进度结算");
    expect(page).toContain("完工结算");
    expect(page).toContain("扣款金额（元，选填）");
    expect(page).toContain("质保金扣留（元，选填）");
    expect(page).toContain("不影响已签结算原本的必填要求。");
    expect(page).toContain("taxRatePercent: \"\"");
    expect(page).toContain("<JgInvoiceSlotCard");
  });

  it("avoids duplicate reject reason errors and stale info alerts alongside errors", () => {
    expect(page).toContain(
      "reviewDialogDecision === 'confirm' && Boolean(selected?.selfReview) && !reason.trim()"
    );
    expect(page).toContain("rejectDialogReasonError");
    expect(page).toMatch(/catch \(failure\) \{\s*notice\.value = "";/u);
    expect(page).toContain("formatYuanDisplay(amount.value.trim() || row.amountYuan || \"0.00\")");
  });
});
