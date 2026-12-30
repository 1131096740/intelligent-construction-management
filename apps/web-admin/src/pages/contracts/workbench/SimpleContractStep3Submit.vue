<template>
  <div class="submit-step">
    <t-card
      title="审批前核对"
      :bordered="true"
    >
      <ul class="checklist">
        <li
          class="checklist__item--contract-type"
          data-testid="submit-contract-type-check"
        >
          <JgStatusTag
            :label="hasContractType ? '已就绪' : '待补充'"
            :tone="hasContractType ? 'success' : 'warning'"
            size="small"
          />
          <span class="checklist__title">合同类型与结算口径</span>
          <span class="checklist__badges">
            <span class="checklist__category">{{ contractTypeBadges.categoryLabel }}</span>
            <JgStatusTag
              v-if="contractTypeBadges.settlementBadge"
              :label="contractTypeBadges.settlementBadge.label"
              :tone="contractTypeBadges.settlementBadge.tone"
              size="small"
            />
          </span>
          <t-button
            size="small"
            variant="text"
            theme="primary"
            data-testid="submit-edit-contract-type-btn"
            @click="$emit('go-step', 1)"
          >
            {{ hasContractType ? "返回第 1 步修改" : "前往第 1 步选择" }}
          </t-button>
        </li>
        <li
          v-for="item in checks"
          :key="item.label"
        >
          <t-tag
            size="small"
            variant="light"
            :theme="item.ready ? 'success' : item.optional ? 'default' : 'warning'"
          >
            {{ item.ready ? "✓ 已就绪" : item.optional ? "选填" : "待补充" }}
          </t-tag>
          <span>{{ item.label }}</span>
          <t-button
            v-if="!item.ready && item.step"
            size="small"
            variant="text"
            theme="primary"
            @click="$emit('go-step', item.step)"
          >
            前往第 {{ item.step }} 步
          </t-button>
        </li>
      </ul>
    </t-card>

    <t-card
      title="审前乙方单方盖章扫描件（选填，审批并我方盖章后再在合同详情页上传双方签章原件）"
      :bordered="true"
    >
      <SimpleContractAttachments
        :version-id="versionId"
        label="上传乙方单方盖章扫描件（选填）"
        :files="scans"
        :pending="pending"
        :disabled="disabled"
        @upload="$emit('upload', $event)"
        @remove="$emit('remove', $event)"
      />
    </t-card>

    <t-card
      title="资质与参考附件（可选，非必填）"
      :bordered="true"
    >
      <SimpleContractAttachments
        :version-id="versionId"
        label="资质与参考附件"
        :files="qualifications"
        readonly
      />
      <t-button
        size="small"
        variant="text"
        theme="primary"
        @click="$emit('go-step', 1)"
      >
        前往第 1 步添加资质与参考附件
      </t-button>
    </t-card>

    <t-button
      class="submit-action"
      theme="primary"
      :disabled="!ready || disabled"
      :loading="submitting"
      @click="confirming = true"
    >
      发起合同审批
    </t-button>
    <t-dialog
      attach="body"
      v-model:visible="confirming"
      header="发起合同审批"
      :body="scans.length > 0
        ? '请核对已保存的合同正文和审前乙方单方盖章扫描件，确认后系统将在工作日 09:30 / 14:30 汇总短信提醒审批人，紧急时可在审批进度中使用【短信催办】；审批通过并完成我方盖章后，请在合同详情页上传双方签章原件。'
        : '当前未上传审前乙方单方盖章扫描件，支持免乙方件直接提审；审批通过并完成我方盖章后，再在合同详情页上传双方签章原件（支持 PDF 或图片）。确认后系统将在工作日 09:30 / 14:30 汇总短信提醒审批人，紧急时可在审批进度中使用【短信催办】。'"
      :confirm-btn="{ content: '确认发起审批', theme: 'primary', disabled: !ready || disabled }"
      @confirm="confirmSubmit"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import {
  resolveContractTypeDisplayBadges,
  type ContractPickerRelationship
} from "../../../components/contract-type-picker.config";
import SimpleContractAttachments from "./SimpleContractAttachments.vue";
import type { SimpleContractFile, SimpleContractForm } from "../../../api/simple-contract-workbench.api";

const props = defineProps<{
  versionId: string;
  contractTypeKey?: string;
  contractRelationship?: SimpleContractForm["contractRelationship"];
  hasCore: boolean;
  hasSavedBody: boolean;
  scans: SimpleContractFile[];
  qualifications: SimpleContractFile[];
  pending: Array<{ id: string; file: File }>;
  disabled: boolean;
  submitting: boolean;
}>();
const emit = defineEmits<{ "go-step": [step: number]; upload: [files: File[]]; remove: [id: string]; submit: [] }>();
const confirming = ref(false);
const pickerRelationship = computed<ContractPickerRelationship>(() => {
  if (props.contractRelationship === "upward") return "upward";
  if (props.contractRelationship === "affiliate") return "outside";
  return "inside";
});
const hasContractType = computed(() => Boolean(props.contractTypeKey?.trim()));
const contractTypeBadges = computed(() =>
  resolveContractTypeDisplayBadges(props.contractTypeKey, {
    relationship: pickerRelationship.value
  })
);
const checks = computed<Array<{ label: string; ready: boolean; step?: number; optional?: boolean }>>(() => [
  { label: "核心信息完整（项目、合同类型、合同名称、甲乙方名称、合同金额）", ready: props.hasCore, step: 1 },
  { label: "合同正文已保存", ready: props.hasSavedBody, step: 2 },
  { label: "审前乙方单方盖章扫描件（选填；审批并我方盖章后再在合同详情页上传双方签章原件）", ready: props.scans.length > 0, optional: true }
]);
const ready = computed(() =>
  (props.contractTypeKey === undefined || hasContractType.value) &&
  checks.value.every(item => item.optional || item.ready)
);

function confirmSubmit() {
  confirming.value = false;
  if (ready.value && !props.disabled) emit("submit");
}

defineExpose({ requestSubmit: () => { if (ready.value && !props.disabled) confirming.value = true; } });
</script>

<style scoped>
.submit-step { display: grid; gap: var(--jg-space-md); }
.submit-step :deep(.t-card) { border-color: var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.submit-step :deep(.t-card__header) { padding: var(--jg-space-md) var(--jg-space-lg); border-bottom: 1px solid var(--jg-color-border-subtle); }
.submit-step :deep(.t-card__title) { font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.submit-step :deep(.t-card__body) { padding: var(--jg-space-lg); }
.checklist { display: grid; gap: var(--jg-space-sm); padding: 0; margin: 0; list-style: none; }
.checklist li { display: flex; align-items: center; flex-wrap: wrap; gap: var(--jg-space-sm);
  padding: var(--jg-space-sm-plus) var(--jg-space-md); background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control); }
.checklist__title { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-body); }
.checklist__badges { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); }
.checklist__category { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); }
.submit-action { justify-self: end; }
</style>
