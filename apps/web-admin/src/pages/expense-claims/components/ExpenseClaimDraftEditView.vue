<script setup lang="ts">
import { computed, ref } from "vue";
import { normalizeBusinessAmount, sumBusinessAmounts } from "@jiangkong/shared-domain";
import type {
  ExpenseClaimDetailReadModel,
  SelectableAdvanceProcurement
} from "../../../api/expense-claim.api";
import ApprovalRejectionBanner from "../../../components/ApprovalRejectionBanner.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import {
  applyJgBusinessGridLiveEdit,
  normalizeLivePreviewDecimalText,
  type JgBusinessGridLiveEdit
} from "../../../components/jg-business-grid.config";
import ExpenseClaimLineEditor, { type ExpenseClaimLineDraft } from "./ExpenseClaimLineEditor.vue";
import LinkedProcurementMultiSelect from "./LinkedProcurementMultiSelect.vue";

export interface ExpenseClaimReturnedDraftForm {
  reason: string;
  paymentSubjectChoice: string;
  costBearingCompany: string;
  amountYuan: string;
  incidentalExpenseCategory: string;
  loanFundingChannel: "public_cash" | "company";
  loanExpectedClearanceOn: string;
  paymentMethod: string;
  payeeName: string;
  payeeAccountName: string;
  payeeBankName: string;
  payeeBankAccount: string;
  linkedProcurementKeys: string[];
  lines: ExpenseClaimLineDraft[];
}

const props = defineProps<{
  detail: ExpenseClaimDetailReadModel;
  modelValue: ExpenseClaimReturnedDraftForm;
  submitting: boolean;
  draftWriteError: string;
  draftSelectableProcurements: SelectableAdvanceProcurement[];
  draftSelectableProcurementsLoading: boolean;
  draftSelectableProcurementsError: string;
  draftProcurementLinksChanged: boolean;
  paymentSubjectAdjustOptions: Array<{ label: string; value: string }>;
  showDraftCostBearingField: boolean;
  returnedBearingOptions: Array<{ label: string; value: string }>;
  standaloneIncidentalCategoryOptions: Array<{ label: string; value: string }>;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: ExpenseClaimReturnedDraftForm];
}>();

const lineEditorRef = ref<{ commitActiveEdit?: () => Promise<void> } | null>(null);
const lineLiveEdit = ref<JgBusinessGridLiveEdit | null>(null);

const previewLines = computed(() =>
  applyJgBusinessGridLiveEdit(props.modelValue.lines, lineLiveEdit.value)
);

const draftLineTotalYuan = computed(() => {
  const nonEmptyAmounts = previewLines.value
    .map((line) => normalizeLivePreviewDecimalText(line.amountYuan))
    .filter(Boolean);
  if (!nonEmptyAmounts.length) return null;
  try {
    return sumBusinessAmounts(
      previewLines.value.map((line) =>
        normalizeBusinessAmount(normalizeLivePreviewDecimalText(line.amountYuan) || "0")
      )
    );
  } catch {
    return null;
  }
});

function updateField<K extends keyof ExpenseClaimReturnedDraftForm>(
  key: K,
  value: ExpenseClaimReturnedDraftForm[K]
) {
  if (key === "lines") lineLiveEdit.value = null;
  emit("update:modelValue", {
    ...props.modelValue,
    [key]: value
  });
}

async function commitActiveEdit() {
  await lineEditorRef.value?.commitActiveEdit?.();
  lineLiveEdit.value = null;
}

defineExpose({ commitActiveEdit });
</script>

<template>
  <section class="expense-draft-edit-view jg-surface-panel">
    <t-alert
      v-if="!detail.canEditReturnedDraft"
      theme="warning"
      message="当前费用申请状态已变化或无权修改草稿，请返回费用详情核对。"
    />
    <div
      v-else
      class="expense-draft-edit-view__body"
    >
      <ApprovalRejectionBanner
        business-type="expense_claim"
        :business-id="detail.id"
        :active="detail.status === 'draft' || detail.status === 'rejected'"
        :rejection="detail.latestRejection ?? null"
      />
      <t-alert
        v-if="draftWriteError"
        theme="error"
        :message="draftWriteError"
      />
      <t-form label-align="top">
        <t-form-item
          label="费用事由"
          required-mark
        >
          <t-textarea
            :model-value="modelValue.reason"
            placeholder="请填写费用事由"
            :disabled="submitting"
            @update:model-value="updateField('reason', String($event ?? ''))"
          />
        </t-form-item>
        <t-form-item
          v-if="detail.claimType === 'reimbursement' && !detail.actualPurchaseBatchId"
          label="关联原采购申请（同项目同类型内增删）"
        >
          <LinkedProcurementMultiSelect
            :model-value="modelValue.linkedProcurementKeys"
            :options="draftSelectableProcurements"
            :loading="draftSelectableProcurementsLoading"
            :disabled="submitting"
            :locked-kind="detail.linkedProcurementKind ?? null"
            :locked-scope="detail.projectId ? 'project' : 'company_daily'"
            :locked-project-id="detail.projectId ?? null"
            placeholder="可在本项目同类型范围内增删关联采购单；移除后该采购单将立即可供其他报销单关联"
            @update:model-value="updateField('linkedProcurementKeys', $event)"
          />
          <t-alert
            v-if="draftSelectableProcurementsError"
            theme="warning"
            :message="draftSelectableProcurementsError"
          />
          <t-alert
            v-else-if="draftProcurementLinksChanged"
            theme="info"
            message="关联采购单已变更：移除的采购单将在保存后自动释放；重新提交审批时将按变更后的关联范围确认审批流。"
          />
        </t-form-item>
        <div class="jg-form-grid--2">
          <t-form-item
            v-if="detail.claimType !== 'loan'"
            :label="detail.projectId ? '拟付款主体' : '承担与付款主体'"
          >
            <t-select
              :model-value="modelValue.paymentSubjectChoice"
              :options="paymentSubjectAdjustOptions"
              :disabled="submitting"
              @update:model-value="updateField('paymentSubjectChoice', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item
            v-if="showDraftCostBearingField"
            label="成本归属"
          >
            <t-select
              :model-value="modelValue.costBearingCompany"
              :options="returnedBearingOptions"
              :disabled="submitting"
              @update:model-value="updateField('costBearingCompany', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item
            v-if="detail.claimType === 'incidental_expense' || detail.claimType === 'loan'"
            label="申请金额"
            required-mark
          >
            <JgMoneyInput
              :model-value="modelValue.amountYuan"
              unit="yuan"
              align="right"
              placeholder="请填写申请金额"
              :disabled="submitting"
              @update:model-value="updateField('amountYuan', $event)"
            />
          </t-form-item>
          <t-form-item
            v-if="detail.claimType === 'loan'"
            label="放款渠道"
            required-mark
          >
            <t-radio-group
              :model-value="modelValue.loanFundingChannel"
              :disabled="submitting"
              @update:model-value="updateField('loanFundingChannel', $event === 'public_cash' ? 'public_cash' : 'company')"
            >
              <t-radio value="public_cash">
                现金（综合部主管现金放款）
              </t-radio>
              <t-radio value="company">
                公司（财务/出纳公司放款）
              </t-radio>
            </t-radio-group>
          </t-form-item>
          <t-form-item
            v-if="detail.claimType === 'incidental_expense' && !detail.generalProcurement && !detail.actualPurchaseBatchId"
            label="费用分类"
            required-mark
          >
            <t-select
              :model-value="modelValue.incidentalExpenseCategory"
              :options="standaloneIncidentalCategoryOptions"
              :disabled="submitting"
              @update:model-value="updateField('incidentalExpenseCategory', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item
            v-if="detail.claimType === 'loan'"
            label="预计清账日期（选填）"
          >
            <t-date-picker
              :model-value="modelValue.loanExpectedClearanceOn"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              clearable
              :disabled="submitting"
              placeholder="YYYY-MM-DD"
              @update:model-value="updateField('loanExpectedClearanceOn', String($event ?? ''))"
            />
          </t-form-item>
        </div>
        <p class="expense-draft-edit-view__payee-hint">
          「收款对象」指实际收款人或收款单位；「收款户名」指银行卡户名或对公户名。普通报销若只填了收款户名，审批单和出纳付款也会自动识别该户名为收款方。
        </p>
        <div class="jg-form-grid--2">
          <t-form-item label="收款方式">
            <t-select
              :model-value="modelValue.paymentMethod"
              :options="[
                { label: '银行转账', value: 'bank_transfer' },
                { label: '现金', value: 'cash' },
                { label: '微信', value: 'wechat' },
                { label: '支付宝', value: 'alipay' }
              ]"
              :disabled="submitting"
              @update:model-value="updateField('paymentMethod', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item
            label="收款对象"
            :required-mark="detail.claimType === 'incidental_expense'"
          >
            <t-input
              :model-value="modelValue.payeeName"
              :placeholder="detail.claimType === 'incidental_expense' ? '必填：填写实际收款人或收款单位名称' : '实际收款人或收款单位名称（普通报销可留空）'"
              :disabled="submitting"
              @update:model-value="updateField('payeeName', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item label="收款户名">
            <t-input
              :model-value="modelValue.payeeAccountName"
              placeholder="银行卡户名或对公账户名称"
              :disabled="submitting"
              @update:model-value="updateField('payeeAccountName', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item label="开户行">
            <t-input
              :model-value="modelValue.payeeBankName"
              placeholder="例如：中国工商银行贵阳某支行"
              :disabled="submitting"
              @update:model-value="updateField('payeeBankName', String($event ?? ''))"
            />
          </t-form-item>
          <t-form-item label="收款银行账号">
            <t-input
              :model-value="modelValue.payeeBankAccount"
              placeholder="填写完整银行卡号或对公账号"
              :disabled="submitting"
              @update:model-value="updateField('payeeBankAccount', String($event ?? ''))"
            />
          </t-form-item>
        </div>
      </t-form>
      <ExpenseClaimLineEditor
        v-if="detail.claimType === 'reimbursement' && detail.returnedDraftEntryDefinition"
        ref="lineEditorRef"
        :model-value="modelValue.lines"
        :definition="detail.returnedDraftEntryDefinition"
        :readonly="submitting"
        amount-derived-from-lines
        @update:model-value="updateField('lines', $event)"
        @live-edit="lineLiveEdit = $event"
      />
      <div
        v-if="detail.claimType === 'reimbursement'"
        class="expense-draft-edit-view__total-bar"
      >
        <span>申请合计金额（由明细自动汇总）</span>
        <strong class="jg-money">
          {{ draftLineTotalYuan ? `¥${draftLineTotalYuan}` : "待填写明细金额" }}
        </strong>
      </div>
    </div>
  </section>
</template>

<style scoped>
.expense-draft-edit-view {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
}

.expense-draft-edit-view__body {
  display: grid;
  gap: var(--jg-space-md);
}

.expense-draft-edit-view__payee-hint {
  margin: 0 0 var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.expense-draft-edit-view__total-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.expense-draft-edit-view__total-bar strong {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-section-title);
}

.expense-draft-edit-view :deep(.t-date-picker) {
  width: 100%;
}

@media (max-width: 767px) {
  .expense-draft-edit-view {
    padding: var(--jg-space-lg);
  }
}
</style>
