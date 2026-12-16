import { computed, onBeforeUnmount, ref, watch, type Ref } from "vue";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  fetchUpwardRemittanceCompanyContext,
  type UpwardRemittanceCompanyContext
} from "../../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext
} from "../../../lib/use-fund-account-opening-treatment";

export type FundLinkageReceiptMode = "affiliate_remittance" | "owner_direct";

export interface UseUpwardRemittanceFundLinkageOptions {
  companyEntityId: Ref<string>;
  occurredAt: Ref<string>;
  openingTreatment: Ref<FundReceiptOpeningTreatment>;
  active: Ref<boolean>;
  canFetchContext: Ref<boolean>;
  mode?: Ref<FundLinkageReceiptMode>;
}

export function useUpwardRemittanceFundLinkage(
  options: UseUpwardRemittanceFundLinkageOptions
) {
  const companyContext = ref<UpwardRemittanceCompanyContext | null>(null);
  const loading = ref(false);
  const loadError = ref("");
  let requestSeq = 0;

  async function refreshContext() {
    const companyId = options.companyEntityId.value.trim();
    if (!options.active.value || !options.canFetchContext.value || !companyId) {
      requestSeq += 1;
      companyContext.value = null;
      loadError.value = "";
      loading.value = false;
      return;
    }
    const currentSeq = ++requestSeq;
    loading.value = true;
    loadError.value = "";
    try {
      const dateText = options.occurredAt.value.trim();
      const ctx = await fetchUpwardRemittanceCompanyContext(
        companyId,
        /^\d{4}-\d{2}-\d{2}$/u.test(dateText) ? dateText : undefined
      );
      if (currentSeq !== requestSeq) return;
      companyContext.value = ctx;
      if (ctx.recommendedTreatment) {
        options.openingTreatment.value = ctx.recommendedTreatment;
      }
    } catch (error) {
      if (currentSeq !== requestSeq) return;
      companyContext.value = null;
      loadError.value = formatUnknownApiError(error, "收款公司资金账户状态读取失败");
    } finally {
      if (currentSeq === requestSeq) {
        loading.value = false;
      }
    }
  }

  watch(
    [options.active, options.canFetchContext, options.companyEntityId, options.occurredAt],
    () => {
      void refreshContext();
    },
    { immediate: true }
  );

  const handleResumeRefresh = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    if (options.active.value && options.canFetchContext.value && options.companyEntityId.value.trim()) {
      void refreshContext();
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("focus", handleResumeRefresh);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleResumeRefresh);
  }

  onBeforeUnmount(() => {
    requestSeq += 1;
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", handleResumeRefresh);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleResumeRefresh);
    }
  });

  const accountContext = computed<FundAccountOpeningContext | null>(() => {
    const ctx = companyContext.value;
    if (!ctx || !ctx.hasOpening) return null;
    return {
      asOfDate: ctx.asOfDate,
      balanceYuan: ctx.balanceYuan,
      pendingReview: ctx.pendingReview,
      allowedOpeningTreatments: ctx.allowedTreatments,
      canRegisterPostOpening: ctx.canRegisterPostOpening,
      canRegisterHistorical: ctx.canRegisterHistorical,
      directConfirmForHistorical: ctx.canRegisterHistorical,
      requiresPasswordForHistorical: ctx.canRegisterHistorical
    };
  });

  const isOwnerDirect = computed(() => options.mode?.value === "owner_direct");

  const rawOpeningPolicy = useFundAccountOpeningTreatment({
    account: accountContext,
    receivedOn: options.occurredAt,
    openingTreatment: options.openingTreatment,
    receiptLabel: "施工企业工程款"
  });

  function adaptPolicyText(text: string | null): string | null {
    if (!text || !isOwnerDirect.value) return text;
    return text.replaceAll("施工企业工程款", "业主直接工程款");
  }

  const openingPolicy = {
    ...rawOpeningPolicy,
    postOpeningDisabledReason: computed(() =>
      adaptPolicyText(rawOpeningPolicy.postOpeningDisabledReason.value)
    ),
    includedInOpeningDisabledReason: computed(() =>
      adaptPolicyText(rawOpeningPolicy.includedInOpeningDisabledReason.value)
    ),
    sameDayReminder: computed(() => adaptPolicyText(rawOpeningPolicy.sameDayReminder.value)),
    datePolicyError: computed(() => adaptPolicyText(rawOpeningPolicy.datePolicyError.value)),
    openingTreatmentOptions: computed(() =>
      rawOpeningPolicy.openingTreatmentOptions.value.map((option) => ({
        ...option,
        disabledReason: adaptPolicyText(option.disabledReason)
      }))
    )
  };

  const blockingReason = computed(() => {
    if (loadError.value) return loadError.value;
    const ctx = companyContext.value;
    if (ctx && !ctx.hasOpening) {
      return (
        ctx.blockedReason ||
        (isOwnerDirect.value
          ? "我方总包收款公司尚未在「资金账户 → 各公司资金」登记期初，请先完成期初登记后再录入业主直接付款"
          : "收款公司尚未在「资金账户 → 各公司资金」登记期初，请先完成期初登记后再录入施工企业转我方")
      );
    }
    if (openingPolicy.datePolicyError.value) {
      return openingPolicy.datePolicyError.value;
    }
    if (ctx && ctx.allowedTreatments.length === 0) {
      return (
        ctx.blockedReason ||
        (isOwnerDirect.value
          ? "当前状态暂不可办理业主直接付款到我方对公账户"
          : "当前状态暂不可办理施工企业转我方")
      );
    }
    return "";
  });

  const canSubmit = computed(() => {
    if (!options.active.value || !options.canFetchContext.value) return false;
    if (!options.companyEntityId.value.trim()) return false;
    if (loading.value || Boolean(loadError.value)) return false;
    const ctx = companyContext.value;
    if (!ctx || !ctx.hasOpening) return false;
    if (ctx.allowedTreatments.length === 0) return false;
    if (openingPolicy.datePolicyError.value) return false;
    return true;
  });

  return {
    companyContext,
    loading,
    loadError,
    refreshContext,
    openingPolicy,
    blockingReason,
    canSubmit
  };
}
