<template>
  <template v-if="context">
    <JgActionButton
      variant="outline"
      :disabled="!context.canCorrect || disabled"
      :disabled-reason="context.blockedReason ?? ''"
      data-testid="contract-type-correction-trigger"
      @click="openDialog"
    >
      纠偏合同结算口径
    </JgActionButton>

    <SensitiveActionDialog
      v-if="context.canCorrect"
      v-model="dialogVisible"
      title="纠偏合同结算口径"
      description="原合同编号与已归档签章原件保持不变，本次纠偏全程记入审计日志。"
      confirm-text="确认纠偏口径"
      confirm-theme="warning"
      :require-reason="true"
      reason-label="纠偏原因"
      :reason-min-length="2"
      :reason-max-length="500"
      reason-placeholder="请说明本次纠偏原因（2～500字），例如：建档误选口径，实际按合同约定直付"
      :require-password="true"
      :loading="submitting"
      :error="submitError"
      :error-code="submitErrorCode"
      :error-field="submitErrorField"
      @clear-error="clearSubmitError"
      @confirm="handleConfirm"
      @cancel="clearSubmitError"
    >
      <template #summary>
        <section
          v-if="currentBadges && targetBadges"
          class="type-correction-compare"
          aria-label="合同结算口径对照"
          data-testid="contract-type-correction-compare"
        >
          <div class="type-correction-compare__cards">
            <article class="type-correction-compare__card">
              <span class="type-correction-compare__eyebrow">当前口径</span>
              <div class="type-correction-compare__badges">
                <span class="type-correction-compare__category">{{ currentBadges.categoryLabel }}</span>
                <JgStatusTag
                  v-if="currentBadges.settlementBadge"
                  :label="currentBadges.settlementBadge.label"
                  :tone="currentBadges.settlementBadge.tone"
                  size="small"
                />
              </div>
              <p class="type-correction-compare__note">
                {{ settlementModeCostNote(context.currentSettlementMode) }}
              </p>
            </article>

            <span
              class="type-correction-compare__arrow"
              aria-hidden="true"
            >
              →
            </span>

            <article class="type-correction-compare__card type-correction-compare__card--target">
              <span class="type-correction-compare__eyebrow">纠偏后口径</span>
              <div class="type-correction-compare__badges">
                <span class="type-correction-compare__category">{{ targetBadges.categoryLabel }}</span>
                <JgStatusTag
                  v-if="targetBadges.settlementBadge"
                  :label="targetBadges.settlementBadge.label"
                  :tone="targetBadges.settlementBadge.tone"
                  size="small"
                />
              </div>
              <p class="type-correction-compare__note">
                {{ settlementModeCostNote(context.targetSettlementMode) }}
              </p>
            </article>
          </div>
          <p class="type-correction-compare__diff">
            成本入账差异：需结算口径经简易已签结算由合同主管 1 岗复核后自动计入项目成本；免结算直付口径实付不会自动入成本，须另办 3 岗履约确认方可入成本。
          </p>
        </section>
      </template>
    </SensitiveActionDialog>
  </template>
</template>

<script setup lang="ts">
import type {
  ContractEffectiveTypeCorrectionContextReadModel,
  ContractSettlementMode
} from "@jiangkong/shared-domain";
import { computed, ref, watch } from "vue";
import { fetchContractDetail } from "../../api/contract-core.api";
import {
  correctEffectiveContractType,
  type CorrectEffectiveContractTypePayload
} from "../../api/contract-detail.api";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { resolveContractTypeDisplayBadges } from "../../components/contract-type-picker.config";
import JgActionButton from "../../components/JgActionButton.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { toastSuccess } from "../../lib/feedback-toast";

const props = withDefaults(
  defineProps<{
    contractId?: string;
    versionId: string;
    context?: ContractEffectiveTypeCorrectionContextReadModel | null;
    disabled?: boolean;
  }>(),
  {
    contractId: "",
    context: null,
    disabled: false
  }
);

const emit = defineEmits<{
  corrected: [];
}>();

const dialogVisible = ref(false);
const submitting = ref(false);
const submitError = ref("");
const submitErrorCode = ref<string | null>(null);
const submitErrorField = ref<"password" | "reason" | null>(null);

const currentBadges = computed(() =>
  props.context
    ? resolveContractTypeDisplayBadges(props.context.currentContractTypeKey, {
        settlementMode: props.context.currentSettlementMode,
        relationship: "inside"
      })
    : null
);

const targetBadges = computed(() =>
  props.context
    ? resolveContractTypeDisplayBadges(props.context.targetContractTypeKey, {
        settlementMode: props.context.targetSettlementMode,
        relationship: "inside"
      })
    : null
);

function settlementModeCostNote(mode: ContractSettlementMode): string {
  if (mode === "direct_payment") {
    return "免结算按合同约定直接付款，不办结算、禁预付款；实付后须在合同详情另办 3 岗履约确认计入项目成本。";
  }
  return "先办结算再付款：登记简易已签结算由合同主管 1 岗复核即自动计入项目成本，支持合同预付款与负结算冲减。";
}

function clearSubmitError() {
  submitError.value = "";
  submitErrorCode.value = null;
  submitErrorField.value = null;
}

function openDialog() {
  if (!props.context?.canCorrect || props.disabled || submitting.value) return;
  clearSubmitError();
  dialogVisible.value = true;
}

watch(
  () => [props.versionId, props.context?.canCorrect ?? false] as const,
  ([nextVersionId, nextCanCorrect], [prevVersionId]) => {
    if (nextVersionId !== prevVersionId || !nextCanCorrect) {
      dialogVisible.value = false;
      clearSubmitError();
    }
  }
);

async function correctEffectiveContractTypeWithCapability(
  contractId: string,
  versionId: string,
  payload: CorrectEffectiveContractTypePayload
) {
  const latest = await fetchContractDetail(contractId, { versionId });
  const sameVersion = latest.contractVersionId === versionId;
  if (!sameVersion) throw new Error("当前合同版本已变化，请刷新后重试");
  const correctionContext = latest.typeCorrectionContext;
  if (!correctionContext) throw new Error("当前账号无权纠偏合同结算口径，请刷新后核对");
  const operationAllowed = correctionContext.canCorrect;
  if (!operationAllowed) throw new Error("当前合同暂不支持纠偏结算口径，请刷新后核对");
  return correctEffectiveContractType(versionId, payload);
}

async function handleConfirm(values: { reason: string; password: string }) {
  const ctx = props.context;
  if (!ctx || !ctx.canCorrect || submitting.value) return;
  const trimmedReason = values.reason.trim();
  if (trimmedReason.length < 2 || trimmedReason.length > 500) {
    submitError.value = "纠偏原因需填写 2 至 500 个字";
    submitErrorCode.value = null;
    submitErrorField.value = "reason";
    return;
  }

  submitting.value = true;
  clearSubmitError();
  try {
    await correctEffectiveContractTypeWithCapability(
      props.contractId || props.versionId,
      props.versionId,
      {
        targetContractTypeKey: ctx.targetContractTypeKey,
        reason: trimmedReason,
        confirmationPassword: values.password
      }
    );
    dialogVisible.value = false;
    toastSuccess("合同结算口径已纠偏");
    emit("corrected");
  } catch (cause) {
    submitError.value = formatUnknownApiError(cause, "纠偏合同结算口径失败，请核对后重试");
    submitErrorCode.value = extractApiErrorCode(cause);
    submitErrorField.value = null;
  } finally {
    submitting.value = false;
  }
}
</script>

<style scoped>
.type-correction-compare {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.type-correction-compare__cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: stretch;
  gap: var(--jg-space-sm);
}

.type-correction-compare__card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm-plus);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.type-correction-compare__card--target {
  background: var(--jg-color-bg-warning-soft);
  border-color: var(--jg-color-warning);
}

.type-correction-compare__eyebrow {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.type-correction-compare__badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.type-correction-compare__category {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.type-correction-compare__note {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}

.type-correction-compare__arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-card-title);
  font-weight: var(--jg-font-weight-semibold);
}

.type-correction-compare__diff {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .type-correction-compare__cards {
    grid-template-columns: minmax(0, 1fr);
  }

  .type-correction-compare__arrow {
    justify-self: center;
  }
}
</style>
