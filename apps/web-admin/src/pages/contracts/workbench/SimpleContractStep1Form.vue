<template>
  <div class="form-layout">
    <t-card
      title="基础信息与合同编号"
      :bordered="true"
    >
      <div class="fields">
        <label><span class="field-label">所属项目<span class="required-mark" aria-hidden="true">*</span></span>
          <t-select
            :model-value="projectId"
            :options="projects"
            filterable
            :disabled="disabled || projectLocked"
            placeholder="请选择项目"
            data-testid="simple-contract-project-select"
            @change="onProjectSelectChange"
          />
        </label>
        <label><span class="field-label">合同关系<span class="required-mark" aria-hidden="true">*</span></span>
          <t-select
            :model-value="form.contractRelationship"
            :options="relationships"
            :disabled="disabled || (mode === 'takeover' && Boolean(isSelfOperatedProject))"
            @change="(value: unknown) => $emit('scope-change', projectId, value as SimpleContractForm['contractRelationship'])"
          />
          <span
            v-if="mode === 'takeover' && isSelfOperatedProject"
            class="supporting"
          >自营总包项目仅办理表内合同，无表外/对上合同</span>
        </label>
        <div class="field-group field-group--full">
          <span class="field-label">合同类型<span class="required-mark" aria-hidden="true">*</span></span>
          <JgContractTypeSettlementPicker
            :model-value="form.contractTypeKey"
            :relationship="pickerRelationship"
            :disabled="disabled || Boolean(contractTypeLocked)"
            :allow-change-supplement="mode !== 'takeover' && form.contractTypeKey === 'change_supplement'"
            :reset-key="contractTypeResetKey"
            test-id-prefix="simple-contract-type-picker"
            @update:model-value="onContractTypeChange"
          />
        </div>
        <label><span class="field-label">合同名称<span class="required-mark" aria-hidden="true">*</span></span>
          <t-input
            v-model="form.contractName"
            :disabled="disabled"
            placeholder="填写合同名称"
          />
        </label>
        <label>合同编号
          <t-input
            v-model="form.contractNo"
            :disabled="disabled"
            :placeholder="mode === 'takeover' ? '填写原纸面合同编号（留空则复核后自动编号）' : '保存后自动编号，可手动填写'"
          />
        </label>
      </div>
    </t-card>

    <t-card
      title="甲乙方信息"
      :bordered="true"
    >
      <div class="parties">
        <div class="party">
          <h3>甲方</h3>
          <template v-if="usePartyASelect">
            <label><span class="field-label">甲方单位<span class="required-mark" aria-hidden="true">*</span></span>
              <t-select
                :model-value="selectedPartyAId"
                :options="partyASelectOptions"
                filterable
                :disabled="disabled"
                :placeholder="!projectId ? '请先选择所属项目' : (partyASelectOptions.length ? '请选择项目有效参与公司' : '当前项目尚未配置有效参与公司')"
                @change="choosePartyA"
              />
            </label>
            <span
              v-if="partyAWarning"
              class="party-warning"
            >{{ partyAWarning }}</span>
          </template>
          <label v-else><span class="field-label">甲方单位<span class="required-mark" aria-hidden="true">*</span></span>
            <t-input
              :model-value="form.partyA.name"
              :disabled="disabled"
              :placeholder="isUpward ? '按所属项目自动带出施工企业' : '按所属项目带出，可手动修改'"
              @change="(name: unknown) => editParty('partyA', String(name))"
            />
          </label>
          <span
            v-if="isUpward || form.contractRelationship === 'affiliate'"
            class="supporting"
          >甲方为本项目唯一有效施工企业（挂靠单位）</span>
          <label>甲方联系人 <t-input
            v-model="form.partyA.contactName"
            :disabled="disabled"
          /></label>
          <label>甲方联系电话 <t-input
            v-model="form.partyA.contactPhone"
            :disabled="disabled"
            type="tel"
          /></label>
        </div>
        <div class="party">
          <h3>{{ isUpward ? "乙方（我方参与公司）" : "乙方" }}</h3>
          <template v-if="usePartyBSelect">
            <label><span class="field-label">乙方单位<span class="required-mark" aria-hidden="true">*</span></span>
              <t-select
                :model-value="selectedPartyBId"
                :options="partyASelectOptions"
                filterable
                :disabled="disabled"
                :placeholder="!projectId ? '请先选择所属项目' : (partyASelectOptions.length ? '请选择项目有效我方参与公司' : '当前项目尚未配置有效参与公司')"
                @change="choosePartyB"
              />
            </label>
            <span
              v-if="partyBWarning"
              class="party-warning"
            >{{ partyBWarning }}</span>
            <span
              v-else
              class="supporting"
            >对上合同乙方为我方参与公司，仅计主体内部往来，不计入下游成本且严禁对外付款</span>
          </template>
          <template v-else>
            <t-select
              :model-value="form.partyB.companyId ?? ''"
              :options="companies"
              filterable
              :filter="() => true"
              :loading="searching"
              :disabled="disabled"
              aria-label="从往来单位选择乙方"
              placeholder="搜索往来单位"
              @search="searchCompanies"
              @change="chooseCompany"
            />
            <label><span class="field-label">乙方单位<span class="required-mark" aria-hidden="true">*</span></span>
              <t-input
                :model-value="form.partyB.name"
                :disabled="disabled"
                placeholder="也可手动填写"
                @change="(name: unknown) => editParty('partyB', String(name))"
              />
            </label>
          </template>
          <label>乙方联系人 <t-input
            v-model="form.partyB.contactName"
            :disabled="disabled"
          /></label>
          <label>乙方联系电话 <t-input
            v-model="form.partyB.contactPhone"
            :disabled="disabled"
            type="tel"
          /></label>
          <label>开户银行 <t-input
            v-model="form.partyB.bankName"
            :disabled="disabled"
          /></label>
          <label>银行户名 <t-input
            v-model="form.partyB.bankAccountName"
            :disabled="disabled"
          /></label>
          <label>收款账号 <t-input
            v-model="form.partyB.bankAccountNo"
            :disabled="disabled"
            inputmode="numeric"
          /></label>
          <span
            v-if="partyBAutoFillHint"
            class="bank-autofill-hint"
            role="status"
          >{{ partyBAutoFillHint }}</span>
          <span
            v-if="partyBAccountMismatch"
            class="party-warning"
          >银行户名与乙方单位名称不一致，请核对是否为指定收款账户</span>
        </div>
      </div>
    </t-card>

    <t-card
      title="金额与税务"
      :bordered="true"
    >
      <div class="fields">
        <div
          v-if="isChangeSupplement"
          class="full supplement-direction-field"
        >
          <label>变更方向
            <t-radio-group
              :model-value="effectiveChangeDirection"
              variant="default-filled"
              :disabled="disabled"
              @change="onChangeDirectionSelect"
            >
              <t-radio-button value="increase">增项</t-radio-button>
              <t-radio-button value="decrease">减项</t-radio-button>
              <t-radio-button value="unchanged">金额不变</t-radio-button>
            </t-radio-group>
          </label>
        </div>
        <label>计价方式
          <t-select
            :model-value="effectivePricingMode"
            :options="pricingModes"
            :disabled="disabled"
            clearable
            placeholder="请选择计价方式"
            @change="onPricingModeChange"
          />
        </label>
        <div
          v-if="isUncapped"
          class="full amount-field"
        >
          <t-alert
            theme="info"
            message="无固定总价（按实结算）：不填写固定合同总额，系统不写入 ¥0.00、不计入固定合同总额小计；下方合同清单可选填单价（数量可留空）或直接留空。"
          />
          <label
            v-if="isInLedger && !isDirectPayment"
          >预付款固定上限（元，选填）
            <JgMoneyInput
              :model-value="advanceLimitInputText"
              unit="yuan"
              :max-decimals="2"
              :disabled="disabled"
              placeholder="不填则禁止发起合同预付款；如需预付请填写固定金额上限"
              @update:model-value="onAdvanceLimitInput"
            />
          </label>
          <span
            v-if="isInLedger && !isDirectPayment"
            class="supporting"
          >无固定总价合同默认禁止发起合同预付款；若合同明确约定固定预付款上限，填写后将按该上限控制累计预付款。</span>
        </div>
        <div
          v-else
          class="full amount-field"
        >
          <label><span class="field-label">{{ isChangeSupplement ? "本次增减金额" : "合同总金额（含税）" }}<span class="required-mark" aria-hidden="true">*</span></span>
            <JgMoneyInput
              :model-value="isUnchangedSupplement ? '0.00' : amountInputText"
              unit="yuan"
              :max-decimals="isChangeSupplement ? 2 : 4"
              :disabled="disabled || isUnchangedSupplement"
              :readonly="billPriced && !isUnchangedSupplement"
              :required="!isUnchangedSupplement"
              :show-rmb-hint="!isUnchangedSupplement"
              :placeholder="isUnchangedSupplement ? '金额不变（0.00）' : isChangeSupplement ? '填写本次增减金额（正数，最多两位小数）' : '填写合同总金额（最多四位小数）'"
              @update:model-value="onAmountInput"
            />
          </label>
          <span
            v-if="isChangeSupplement && !isUnchangedSupplement"
            class="supporting"
          >补充协议增减金额按分（最多两位小数）保存与核算，预览与提交落库口径完全一致。</span>
          <t-tag
            v-if="billPriced && !isUnchangedSupplement"
            size="small"
            theme="primary"
            variant="light"
          >已随清单自动汇总</t-tag>
        </div>
        <dl
          v-if="isChangeSupplement"
          class="bill-tax-totals full"
        >
          <div v-if="originalContract">
            <dt>原合同当前有效金额</dt>
            <dd>{{ originalAmountDisplay }}</dd>
          </div>
          <div>
            <dt>本次变更净额</dt>
            <dd>{{ signedDeltaDisplay }}</dd>
          </div>
          <div v-if="postChangeAmountDisplay">
            <dt>变更后预计金额</dt>
            <dd>{{ postChangeAmountDisplay }}</dd>
          </div>
        </dl>
        <t-alert
          v-if="decreaseExceedsOriginal"
          class="full"
          theme="error"
          :message="`减项金额不能超过原合同当前有效金额（${originalAmountDisplay}），请核对后修改。`"
        />
        <dl
          v-if="billPriced"
          class="bill-tax-totals full"
        >
          <div>
            <dt>不含税总金额</dt>
            <dd>¥{{ formatNotionBillMoney(bill.totalAmountExclTaxYuan) }}</dd>
          </div>
          <div>
            <dt>税金合计</dt>
            <dd>¥{{ formatNotionBillMoney(bill.totalTaxAmountYuan) }}</dd>
          </div>
        </dl>
        <label>税率 <t-select
          :model-value="form.taxRatePercent"
          :options="taxRates"
          :disabled="disabled || billRates.length === 1"
          clearable
          @update:model-value="onTaxRateChange"
          @clear="onTaxRateChange('')"
        /></label>
        <p
          v-if="billRates.length > 1"
          class="supporting full"
        >清单包含多档税率：{{ billRates.map(rate => `${rate}%`).join('、') }}</p>
        <label>发票类型
          <t-select
            :model-value="form.invoiceType"
            :options="invoiceTypes"
            :disabled="disabled"
            clearable
            @update:model-value="onInvoiceTypeChange"
            @clear="onInvoiceTypeChange('')"
          />
        </label>
      </div>
    </t-card>

    <t-card
      title="工期与履约地点"
      :bordered="true"
    >
      <div class="fields">
        <label
          v-for="field in dates"
          :key="field.key"
        >{{ field.label }}
          <t-date-picker
            :model-value="form[field.key]"
            value-type="YYYY-MM-DD"
            :disabled="disabled"
            clearable
            @change="(value: unknown) => form[field.key] = typeof value === 'string' ? value : ''"
          />
        </label>
        <label>交货或施工地点 <t-input
          v-model="form.deliveryLocation"
          :disabled="disabled"
        /></label>
        <label class="full">质量与验收要求（可选） <t-textarea
          v-model="form.qualityRequirement"
          :disabled="disabled"
        /></label>
      </div>
    </t-card>

    <t-card
      :title="isDirectPayment ? '付款约定' : '结算与付款约定'"
      :bordered="true"
      class="full"
    >
      <div class="fields">
        <label
          v-if="!isDirectPayment"
          data-testid="simple-contract-settlement-clause-field"
        >合同约定结算条款（文本）
          <t-input
            v-model="form.settlementMethod"
            :disabled="disabled"
            placeholder="例如按验收数量据实结算"
          />
        </label>
        <label :class="{ full: isDirectPayment }">付款约定说明 <t-textarea
          v-model="form.paymentTermsText"
          :disabled="disabled"
          :placeholder="isDirectPayment ? '请填写按合同直接付款的触发条件、比例或金额约定' : ''"
        /></label>
      </div>
    </t-card>

    <t-card
      title="合同清单（可选）"
      :bordered="true"
      class="full"
    >
      <NotionBillTable
        v-model="bill"
        :disabled="disabled"
        :export-disabled="Boolean(billExportDisabled)"
        :default-tax-rate="form.taxRatePercent"
        @import="$emit('import-bill', $event)"
        @export="$emit('export-bill')"
      />
    </t-card>

    <slot
      v-if="mode === 'takeover'"
      name="takeover-sections"
    />

    <t-card
      v-if="mode !== 'takeover'"
      title="额外合同条款（可选）"
      :bordered="true"
      class="full"
    >
      <t-textarea
        v-model="form.extraClausesText"
        :disabled="disabled"
        :autosize="{ minRows: 6 }"
        aria-label="额外合同条款"
        placeholder="填写需要写入合同正文的补充约定或特别条款，生成正文时会自动排版入内"
      />
    </t-card>

    <t-card
      v-if="mode !== 'takeover'"
      title="资质与参考附件（可选）"
      :bordered="true"
      class="full"
    >
      <SimpleContractAttachments
        :version-id="versionId"
        label="上传资质与参考附件"
        :files="files"
        :pending="pending"
        :disabled="disabled"
        allow-excel
        @upload="$emit('upload', $event)"
        @remove="$emit('remove', $event)"
      />
    </t-card>

    <t-dialog
      attach="body"
      v-model:visible="projectSwitchDialogVisible"
      header="确认切换所属项目"
      width="min(92vw, 480px)"
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      data-testid="simple-contract-project-switch-dialog"
      @confirm="confirmProjectSwitch"
      @cancel="cancelProjectSwitch"
      @close="cancelProjectSwitch"
    >
      <p>
        切换所属项目将清空原项目专属的我方参与公司选择并重新拉取目标项目主体与配置，确认切换？
      </p>
    </t-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { formatNotionBillMoney, hasBillPrice, isDirectPaymentContract, notionBillTaxPresets, notionBillTaxRates, readBillTaxRate } from "@jiangkong/shared-domain";
import { toastError } from "../../../lib/feedback-toast";
import {
  searchSimpleContractCompanies,
  type NotionBillDocument,
  type SimpleContractChangeDirection,
  type SimpleContractFile,
  type SimpleContractForm,
  type SimpleOriginalContractSummary
} from "../../../api/simple-contract-workbench.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  CONTRACT_PRICING_MODE_OPTIONS,
  FIXED_CONTRACT_PRICING_MODE_OPTIONS,
  UNCAPPED_PRICING_MODE,
  pricingModeToAmountNature,
  resolvePricingModeValue
} from "../../../lib/contract-pricing-mode";
import { formatYuanDisplay } from "../../../lib/money";
import { parseYuanToTenThousandthsBigInt } from "../../../lib/rmb-uppercase";
import { roundYuanToCentsNumber } from "./use-simple-contract-workbench";
import {
  applyCounterpartyBankAutoFill,
  fetchCounterpartyBankInfo,
  isPayeeAccountNameMismatch
} from "../../../lib/counterparty-bank-autofill";
import JgContractTypeSettlementPicker from "../../../components/JgContractTypeSettlementPicker.vue";
import type { ContractPickerRelationship } from "../../../components/contract-type-picker.config";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import NotionBillTable from "./NotionBillTable.vue";
import SimpleContractAttachments from "./SimpleContractAttachments.vue";

const props = defineProps<{
  projectId: string;
  projects: Array<{ label: string; value: string }>;
  versionId: string;
  files: SimpleContractFile[];
  pending: Array<{ id: string; file: File }>;
  disabled?: boolean;
  projectLocked?: boolean;
  contractTypeLocked?: boolean;
  contractTypeResetKey?: string | number;
  billExportDisabled?: boolean;
  partyAOptions?: Array<{ companyId: string; name: string; creditCode?: string | null }>;
  originalContract?: SimpleOriginalContractSummary | null;
  mode?: "new_contract" | "takeover";
  isSelfOperatedProject?: boolean;
}>();
const emit = defineEmits<{
  "scope-change": [project: string, relationship: SimpleContractForm["contractRelationship"]];
  "import-bill": [file: File];
  "export-bill": [];
  upload: [files: File[]];
  remove: [id: string];
}>();
const form = defineModel<SimpleContractForm>("form", { required: true });
const bill = defineModel<NotionBillDocument>("bill", { required: true });
const projectSwitchDialogVisible = ref(false);
const pendingProjectId = ref("");
const isUpward = computed(() => form.value.contractRelationship === "upward");

function onProjectSelectChange(rawValue: unknown) {
  const nextProjectId = String(rawValue ?? "");
  if (nextProjectId === props.projectId) return;
  const shouldConfirm = Boolean(
    props.projectId &&
      nextProjectId &&
      (props.versionId ||
        form.value.partyA.name.trim() ||
        form.value.partyA.companyId ||
        (isUpward.value && (form.value.partyB.name.trim() || form.value.partyB.companyId)))
  );
  if (shouldConfirm) {
    pendingProjectId.value = nextProjectId;
    projectSwitchDialogVisible.value = true;
    return;
  }
  emit("scope-change", nextProjectId, form.value.contractRelationship);
}

function cancelProjectSwitch() {
  projectSwitchDialogVisible.value = false;
  pendingProjectId.value = "";
}

function confirmProjectSwitch() {
  const nextProjectId = pendingProjectId.value;
  projectSwitchDialogVisible.value = false;
  pendingProjectId.value = "";
  if (!nextProjectId || nextProjectId === props.projectId) return;
  emit("scope-change", nextProjectId, form.value.contractRelationship);
}
const relationships = computed(() => {
  if (props.mode !== "takeover") {
    return [{ label: "表内我方签约", value: "in_ledger" }];
  }
  if (props.isSelfOperatedProject) {
    return [{ label: "表内合同（我方 ↔ 下游）", value: "in_ledger" }];
  }
  return [
    { label: "表内合同（我方 ↔ 下游）", value: "in_ledger" },
    { label: "表外合同（施工企业 ↔ 下游）", value: "affiliate" },
    { label: "对上合同（施工企业 ↔ 我方）", value: "upward" }
  ];
});
const pickerRelationship = computed<ContractPickerRelationship>(() => {
  if (form.value.contractRelationship === "upward") return "upward";
  if (form.value.contractRelationship === "affiliate") return "outside";
  return "inside";
});
const isDirectPayment = computed(() => isDirectPaymentContract(form.value.contractTypeKey));
function onContractTypeChange(value: unknown) {
  if (props.disabled || typeof value !== "string") return;
  form.value.contractTypeKey = value as SimpleContractForm["contractTypeKey"];
  if (isDirectPaymentContract(value)) {
    advanceLimitDraft.value = null;
    form.value.advanceLimitYuan = null;
  }
}
const usePartyASelect = computed(() =>
  form.value.contractRelationship === "in_ledger" && props.partyAOptions !== undefined
);
const usePartyBSelect = computed(() =>
  form.value.contractRelationship === "upward" && props.partyAOptions !== undefined
);
const partyASelectOptions = computed(() =>
  (props.partyAOptions ?? []).map(item => ({
    label: item.creditCode ? `${item.name}（${item.creditCode}）` : item.name,
    value: item.companyId
  }))
);
const selectedPartyAId = computed(() => {
  const options = props.partyAOptions ?? [];
  const byId = form.value.partyA.companyId
    ? options.find(item => item.companyId === form.value.partyA.companyId && (!form.value.partyA.name || item.name === form.value.partyA.name))
    : undefined;
  if (byId) return byId.companyId;
  const byName = form.value.partyA.name
    ? options.find(item => item.name === form.value.partyA.name)
    : undefined;
  return byName?.companyId ?? "";
});
const selectedPartyBId = computed(() => {
  const options = props.partyAOptions ?? [];
  const byId = form.value.partyB.companyId
    ? options.find(item => item.companyId === form.value.partyB.companyId && (!form.value.partyB.name || item.name === form.value.partyB.name))
    : undefined;
  if (byId) return byId.companyId;
  const byName = form.value.partyB.name
    ? options.find(item => item.name === form.value.partyB.name)
    : undefined;
  return byName?.companyId ?? "";
});
const partyAWarning = computed(() => {
  if (!usePartyASelect.value || !props.projectId) return "";
  if (!props.partyAOptions?.length) return "当前项目尚未配置有效参与公司，请先在项目设置中维护参与公司";
  if (form.value.partyA.name.trim() && !selectedPartyAId.value) {
    return `当前甲方「${form.value.partyA.name}」未命中本项目有效参与公司，请重新选择`;
  }
  return "";
});
const partyBWarning = computed(() => {
  if (!usePartyBSelect.value || !props.projectId) return "";
  if (!props.partyAOptions?.length) return "当前项目尚未配置有效参与公司，请先在项目设置中维护参与公司";
  if (form.value.partyB.name.trim() && !selectedPartyBId.value) {
    return `当前乙方「${form.value.partyB.name}」未命中本项目有效参与公司，请重新选择`;
  }
  return "";
});
const billPriced = computed(() => bill.value.rows.some(hasBillPrice));
const isChangeSupplement = computed(() => form.value.contractTypeKey === "change_supplement");
const isInLedger = computed(() => (form.value.contractRelationship ?? "in_ledger") === "in_ledger");
const effectiveAmountNature = computed<"fixed" | "uncapped">(() =>
  !isChangeSupplement.value && form.value.amountNature === "uncapped" ? "uncapped" : "fixed"
);
const isUncapped = computed(() => effectiveAmountNature.value === "uncapped");
const pricingModes = computed(() =>
  isChangeSupplement.value ? FIXED_CONTRACT_PRICING_MODE_OPTIONS : CONTRACT_PRICING_MODE_OPTIONS
);
const effectivePricingMode = computed(() =>
  isChangeSupplement.value
    ? (form.value.pricingMode === UNCAPPED_PRICING_MODE ? "" : form.value.pricingMode)
    : resolvePricingModeValue(form.value.pricingMode, form.value.amountNature)
);
const effectiveChangeDirection = computed<SimpleContractChangeDirection>(() => {
  if (form.value.changeDirection === "increase" || form.value.changeDirection === "decrease" || form.value.changeDirection === "unchanged") {
    return form.value.changeDirection;
  }
  const units =
    form.value.amountYuan != null && Number.isFinite(form.value.amountYuan) && form.value.amountYuan >= 0
      ? parseYuanToTenThousandthsBigInt(form.value.amountYuan.toFixed(4))
      : null;
  const roundedCents = units !== null ? (units + 50n) / 100n : 0n;
  return roundedCents > 0n ? "increase" : "unchanged";
});
const isUnchangedSupplement = computed(() => isChangeSupplement.value && effectiveChangeDirection.value === "unchanged");
const originalAmountUnits = computed<bigint | null>(() => {
  const orig = props.originalContract;
  if (!orig || orig.isUnlimited || orig.currentEffectiveAmountYuan === null) return null;
  return parseYuanToTenThousandthsBigInt(orig.currentEffectiveAmountYuan);
});
const supplementRawAmountUnits = computed<bigint | null>(() => {
  const amount = form.value.amountYuan;
  if (amount === null || !Number.isFinite(amount) || amount < 0) return null;
  return parseYuanToTenThousandthsBigInt(amount.toFixed(4));
});
const supplementSavedAmountUnits = computed<bigint | null>(() => {
  const raw = supplementRawAmountUnits.value;
  if (raw === null) return null;
  // 与后端 resolveSimpleChangeDeltaYuan / ContractVersion.amountYuan（2位小数分）保持完全一致
  return ((raw + 50n) / 100n) * 100n;
});
function formatTenThousandthsCurrency(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / 10_000n;
  const frac4 = String(abs % 10_000n).padStart(4, "0");
  return formatYuanDisplay(`${negative ? "-" : ""}${whole}.${frac4}`, { mode: "summary" });
}

const originalAmountDisplay = computed(() => {
  if (!props.originalContract) return "—";
  if (props.originalContract.isUnlimited) return "无固定总价";
  return originalAmountUnits.value !== null ? formatTenThousandthsCurrency(originalAmountUnits.value) : "待核对";
});
const signedDeltaDisplay = computed(() => {
  if (isUnchangedSupplement.value) return "¥0.00（金额不变）";
  const units = supplementSavedAmountUnits.value;
  if (units === null) return "待填写";
  const sign = effectiveChangeDirection.value === "decrease" ? "-" : "+";
  return `${sign}${formatTenThousandthsCurrency(units)}`;
});
const decreaseExceedsOriginal = computed(() => {
  if (!isChangeSupplement.value || effectiveChangeDirection.value !== "decrease") return false;
  if (originalAmountUnits.value === null) return false;
  const rawUnits = supplementRawAmountUnits.value;
  const savedUnits = supplementSavedAmountUnits.value;
  if (rawUnits === null || savedUnits === null) return false;
  return originalAmountUnits.value - rawUnits < 0n || originalAmountUnits.value - savedUnits < 0n;
});
const postChangeAmountDisplay = computed(() => {
  if (originalAmountUnits.value === null) return "";
  if (isUnchangedSupplement.value) return formatTenThousandthsCurrency(originalAmountUnits.value);
  const deltaUnits = supplementSavedAmountUnits.value;
  if (deltaUnits === null) return "";
  const signedDelta = effectiveChangeDirection.value === "decrease" ? -deltaUnits : deltaUnits;
  const nextUnits = originalAmountUnits.value + signedDelta;
  if (nextUnits < 0n || decreaseExceedsOriginal.value) return "低于 ¥0.00（超出上限）";
  return formatTenThousandthsCurrency(nextUnits);
});

function onChangeDirectionSelect(value: unknown) {
  if (props.disabled) return;
  if (value !== "increase" && value !== "decrease" && value !== "unchanged") return;
  form.value.changeDirection = value;
  amountDraft.value = null;
  if (value === "unchanged") {
    form.value.amountYuan = 0;
  } else if (form.value.amountYuan === 0) {
    form.value.amountYuan = null;
  }
}

function onPricingModeChange(value: unknown) {
  if (props.disabled) return;
  const next = typeof value === "string" ? value.trim() : "";
  if (isChangeSupplement.value) {
    form.value.pricingMode = next === UNCAPPED_PRICING_MODE ? "" : next;
    form.value.amountNature = "fixed";
    return;
  }
  form.value.pricingMode = next;
  const nextNature = pricingModeToAmountNature(next);
  form.value.amountNature = nextNature;
  amountDraft.value = null;
  advanceLimitDraft.value = null;
  if (nextNature === "uncapped") {
    form.value.amountYuan = null;
  } else {
    form.value.advanceLimitYuan = null;
    if (billPriced.value) {
      form.value.amountYuan = isChangeSupplement.value
        ? roundYuanToCentsNumber(bill.value.totalAmountInclTaxYuan)
        : bill.value.totalAmountInclTaxYuan;
    }
  }
}

function formatNumericYuanForInput(value: number | null | undefined, maxDecimals: 2 | 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const fixed = value.toFixed(maxDecimals);
  if (maxDecimals === 2) return fixed;
  return fixed.replace(/(\.\d{2}\d*?)0+$/u, "$1");
}

function parsePositiveYuan2(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d{1,2})?$/u.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseNonNegativeYuan2(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d{1,2})?$/u.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseNonNegativeYuan4(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d{1,4})?$/u.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

interface MoneyDraftState {
  raw: string;
  formRef: SimpleContractForm | undefined;
  versionId: string;
}

const advanceLimitDraft = ref<MoneyDraftState | null>(null);
const amountDraft = ref<MoneyDraftState | null>(null);

watch(
  () => [form.value, props.versionId] as const,
  () => {
    amountDraft.value = null;
    advanceLimitDraft.value = null;
  }
);

const advanceLimitInputText = computed(() => {
  const current = form.value?.advanceLimitYuan;
  const normalized = typeof current === "number" && Number.isFinite(current) && current > 0 ? current : null;
  const draft = advanceLimitDraft.value;
  if (
    draft !== null &&
    draft.formRef === form.value &&
    draft.versionId === props.versionId &&
    parsePositiveYuan2(draft.raw) === normalized
  ) {
    return draft.raw;
  }
  return formatNumericYuanForInput(normalized, 2);
});

const amountInputText = computed(() => {
  const current = form.value?.amountYuan;
  const normalized =
    typeof current === "number" && Number.isFinite(current) && current >= 0
      ? (isChangeSupplement.value ? roundYuanToCentsNumber(current) : current)
      : null;
  const draft = amountDraft.value;
  const parser = isChangeSupplement.value ? parseNonNegativeYuan2 : parseNonNegativeYuan4;
  if (
    draft !== null &&
    draft.formRef === form.value &&
    draft.versionId === props.versionId &&
    parser(draft.raw) === normalized
  ) {
    return draft.raw;
  }
  return formatNumericYuanForInput(normalized, isChangeSupplement.value ? 2 : 4);
});

function onAdvanceLimitInput(raw: string) {
  if (props.disabled) return;
  advanceLimitDraft.value = { raw, formRef: form.value, versionId: props.versionId };
  form.value.advanceLimitYuan = parsePositiveYuan2(raw);
}

function onAmountInput(raw: string) {
  if (isUnchangedSupplement.value || isUncapped.value || billPriced.value) return;
  amountDraft.value = { raw, formRef: form.value, versionId: props.versionId };
  form.value.amountYuan = isChangeSupplement.value
    ? parseNonNegativeYuan2(raw)
    : parseNonNegativeYuan4(raw);
}

function onTaxRateChange(value: unknown) {
  if (props.disabled || billRates.value.length === 1) return;
  form.value.taxRatePercent = value == null ? "" : String(value);
}

function onInvoiceTypeChange(value: unknown) {
  if (props.disabled) return;
  form.value.invoiceType = value == null ? "" : String(value);
}
const billRates = computed(() => notionBillTaxRates(bill.value));
const taxRates = computed(() => {
  const current = readBillTaxRate(form.value.taxRatePercent);
  const rates = new Set<number>(notionBillTaxPresets);
  if (current !== undefined) rates.add(current);
  return [...rates].map(rate => ({ label: rate ? `${rate}%` : "0% 免税", value: String(rate) }));
});
const invoiceTypes = ["增值税专用发票", "增值税普通发票", "无票"].map(value => ({ value, label: value }));
const dates = [
  { key: "signDate", label: "签订日期" }, { key: "startDate", label: "计划开工或供货日期" }, { key: "endDate", label: "计划竣工或结束日期" }
] as const;
const matches = ref<Array<{ label: string; value: string }>>([]);
const companies = computed(() => {
  const { companyId, name } = form.value.partyB;
  return companyId && !matches.value.some(item => item.value === companyId)
    ? [{ label: name, value: companyId }, ...matches.value] : matches.value;
});
const searching = ref(false);
const partyBAutoFillHint = ref("");
let searchSequence = 0;
let bankFetchSequence = 0;
let searchTimer: ReturnType<typeof setTimeout>;
const partyBAccountMismatch = computed(() =>
  !usePartyBSelect.value &&
  isPayeeAccountNameMismatch(form.value.partyB.name, form.value.partyB.bankAccountName)
);

function searchCompanies(keyword: string) {
  clearTimeout(searchTimer);
  const sequence = ++searchSequence;
  const query = keyword.trim();
  searching.value = Boolean(query);
  if (!query) {
    matches.value = [];
    return;
  }
  searchTimer = setTimeout(async () => {
    try {
      const results = await searchSimpleContractCompanies(query);
      if (sequence !== searchSequence) return;
      matches.value = results.filter(company => company.status === "active").map(company => ({ label: company.name, value: company.id }));
    } catch (failure) {
      if (sequence === searchSequence) toastError(formatUnknownApiError(failure, "搜索往来单位失败"));
    } finally {
      if (sequence === searchSequence) searching.value = false;
    }
  }, 250);
}

onBeforeUnmount(() => { searchSequence++; bankFetchSequence++; clearTimeout(searchTimer); });

async function chooseCompany(value: unknown) {
  const company = companies.value.find(item => item.value === value);
  if (!company || props.disabled) return;
  editParty("partyB", company.label);
  form.value.partyB.companyId = company.value;
  partyBAutoFillHint.value = "";
  const sequence = ++bankFetchSequence;
  const info = await fetchCounterpartyBankInfo(company.value);
  if (sequence !== bankFetchSequence || form.value.partyB.companyId !== company.value) return;
  const result = applyCounterpartyBankAutoFill(
    {
      accountName: form.value.partyB.bankAccountName,
      bankName: form.value.partyB.bankName,
      bankAccount: form.value.partyB.bankAccountNo,
      contactName: form.value.partyB.contactName,
      contactPhone: form.value.partyB.contactPhone
    },
    info
  );
  if (result.filledAny) {
    if (result.patch.bankName) form.value.partyB.bankName = result.patch.bankName;
    if (result.patch.accountName) form.value.partyB.bankAccountName = result.patch.accountName;
    if (result.patch.bankAccount) form.value.partyB.bankAccountNo = result.patch.bankAccount;
    if (result.patch.contactName) form.value.partyB.contactName = result.patch.contactName;
    if (result.patch.contactPhone) form.value.partyB.contactPhone = result.patch.contactPhone;
    partyBAutoFillHint.value = result.hint;
  }
}

function choosePartyA(value: unknown) {
  if (props.disabled) return;
  const selected = (props.partyAOptions ?? []).find(item => item.companyId === value);
  if (!selected) return;
  const { contactName, contactPhone, bankName, bankAccountName, bankAccountNo } = form.value.partyA;
  form.value.partyA = {
    name: selected.name,
    companyId: selected.companyId,
    contactName,
    contactPhone,
    bankName,
    bankAccountName,
    bankAccountNo
  };
}

function choosePartyB(value: unknown) {
  if (props.disabled) return;
  const selected = (props.partyAOptions ?? []).find(item => item.companyId === value);
  if (!selected) return;
  const { contactName, contactPhone, bankName, bankAccountName, bankAccountNo } = form.value.partyB;
  form.value.partyB = {
    name: selected.name,
    companyId: selected.companyId,
    contactName,
    contactPhone,
    bankName,
    bankAccountName,
    bankAccountNo
  };
}

function editParty(key: "partyA" | "partyB", name: string) {
  if (props.disabled || name === form.value[key].name) return;
  const { contactName, contactPhone, bankName, bankAccountName, bankAccountNo } = form.value[key];
  form.value[key] = { name, companyId: null, contactName, contactPhone, bankName, bankAccountName, bankAccountNo };
}
</script>

<style scoped>
.form-layout { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: var(--jg-space-md); }
.field-label { display: inline-flex; align-items: center; gap: 2px; }
.required-mark { color: var(--jg-color-danger); font-weight: var(--jg-font-weight-semibold); }
.form-layout :deep(.t-card) { border-color: var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.form-layout :deep(.t-card__header) { padding: var(--jg-space-md) var(--jg-space-lg); border-bottom: 1px solid var(--jg-color-border-subtle); }
.form-layout :deep(.t-card__title) { font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.form-layout :deep(.t-card__body) { padding: var(--jg-space-lg); }
.fields, .parties { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-md); align-items: start; }
.full { grid-column: 1 / -1; min-width: 0; }
.party { display: grid; gap: var(--jg-space-md); min-width: 0; align-content: start; padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted); border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-panel); }
.bank-autofill-hint { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-compact); }
.party h3 { margin: 0; padding-bottom: var(--jg-space-xs); border-bottom: 1px solid var(--jg-color-border);
  color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); }
label,
.field-group { display: grid; gap: var(--jg-space-xs); min-width: 0; color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.field-group--full { grid-column: 1 / -1; }
label :deep(.t-date-picker) { width: 100%; }
.supporting { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.party-warning { color: var(--jg-color-danger); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.amount-field { display: grid; justify-items: start; gap: var(--jg-space-xs); }
.amount-field label { width: 100%; }
.supplement-direction-field { display: grid; gap: var(--jg-space-xs); }
.bill-tax-totals { display: flex; flex-wrap: wrap; gap: var(--jg-space-lg); width: 100%; margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md); background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control); }
.bill-tax-totals dt { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.bill-tax-totals dd { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums lining-nums; }
@media (max-width: 1023px) { .form-layout { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 767px) { .fields, .parties { grid-template-columns: minmax(0, 1fr); } }
</style>
