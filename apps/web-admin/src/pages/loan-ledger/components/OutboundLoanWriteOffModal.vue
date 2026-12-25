<script setup lang="ts">
import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { computed, reactive, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  createOutboundLoanWriteOff,
  fetchOutboundLoanWriteOffOptions,
  uploadOutboundLoanWriteOffEvidenceFile,
  type OutboundLoanOriginKind,
  type OutboundLoanPrivateFile,
  type OutboundLoanWriteOffRecord
} from "../../../api/outbound-loan.api";
import { useAuthStore } from "../../../auth/auth.store";
import DurableFilePicker from "../../../components/DurableFilePicker.vue";
import { vInputMode } from "../../../lib/input-mode";
import { formatMoneyInputRmbHint } from "../../../lib/rmb-uppercase";
import { formatLoanLedgerYuan, parseYuanTenThousandths } from "../loan-ledger.helpers";

export interface OutboundLoanWriteOffTarget {
  outboundLoanId: string;
  outboundLoanCode: string;
  originKind: OutboundLoanOriginKind;
  outboundLoanDisbursementId?: string | null;
  originCode?: string | null;
  borrowerName: string;
  projectId: string | null;
  projectName: string | null;
  fundingChannel: string;
  fundingChannelLabel: string;
  availableForWriteOffYuan: string;
}

const props = defineProps<{
  visible: boolean;
  target: OutboundLoanWriteOffTarget | null;
}>();

const emit = defineEmits<{
  "update:visible": [value: boolean];
  created: [record: OutboundLoanWriteOffRecord];
}>();

const auth = useAuthStore();
const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedFiles = ref<UploadFile[]>([]);
const pickerScope = ref(`outbound-loan-write-off:${crypto.randomUUID()}`);
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const submitting = ref(false);
const uploading = ref(false);
const errorMessage = ref("");
const evidenceFile = ref<OutboundLoanPrivateFile | null>(null);

const form = reactive({
  amountYuan: "",
  reason: "",
  note: "",
  idempotencyKey: crypto.randomUUID()
});

const dialogVisible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit("update:visible", value)
});

const amountRmbHint = computed(() => formatMoneyInputRmbHint(form.amountYuan));

const lossAttributionHint = computed(() => {
  const t = props.target;
  if (!t) return "";
  if (t.projectId) {
    if (t.fundingChannel === "company") {
      return `审批通过后将不动任何资金账户余额，扣减该笔待还本金，并将损失计入项目「${t.projectName || "所属项目"}」经营成本（坏账损失）及原出款公司分账。`;
    }
    return `审批通过后将不动任何资金账户余额，扣减该笔待还本金，并将损失计入项目「${t.projectName || "所属项目"}」合并经营成本（坏账损失，不强挂单一公司分账）。`;
  }
  return "原出借未挂项目，审批通过后将不动资金账户余额，损失归集至「公司日常 / 坏账损失」统计，绝不污染任何项目成本。";
});

watch(
  () => [props.visible, props.target] as const,
  ([open, target]) => {
    if (!open) return;
    errorMessage.value = "";
    form.amountYuan = target?.availableForWriteOffYuan ?? "";
    form.reason = "";
    form.note = "";
    form.idempotencyKey = crypto.randomUUID();
    evidenceFile.value = null;
    stagedFiles.value = [];
    pickerScope.value = `outbound-loan-write-off:${crypto.randomUUID()}`;
  }
);

const WRITE_OFF_INITIATOR_ROLES = new Set<string>([
  "finance_director",
  "finance_staff",
  "comprehensive_director"
]);

function hasWriteOffInitiatorRole(): boolean {
  const roles = [
    ...(auth.user?.globalRoleKeys ?? []),
    ...(auth.user?.roleKeys ?? [])
  ];
  return roles.some((role) => WRITE_OFF_INITIATOR_ROLES.has(role));
}

async function ensureTargetEligibleForWriteOff(
  originKind: OutboundLoanOriginKind,
  originId: string
) {
  if (!hasWriteOffInitiatorRole()) {
    throw new Error("当前岗位无权发起坏账核销（仅限财务主管、出纳或综合部主管办理）");
  }
  const options = await fetchOutboundLoanWriteOffOptions();
  const matched = options.eligibleOrigins.some(
    (origin) => origin.originKind === originKind && origin.originId === originId
  );
  if (!matched) {
    throw new Error("当前出借来源已无可核销本金余额，请刷新页面核对");
  }
}

async function uploadWriteOffEvidenceWithCapability(file: File, idempotencyKey: string) {
  if (!hasWriteOffInitiatorRole()) {
    throw new Error("当前岗位无权上传坏账核销佐证材料（仅限财务主管、出纳或综合部主管办理）");
  }
  const options = await fetchOutboundLoanWriteOffOptions();
  const operationAllowed = options.eligibleOrigins.length > 0;
  if (!operationAllowed) throw new Error("当前出借来源已无可核销本金余额，暂不可上传材料");
  return uploadOutboundLoanWriteOffEvidenceFile(file, idempotencyKey);
}

async function createWriteOffWithCapability(
  payload: Parameters<typeof createOutboundLoanWriteOff>[0]
) {
  if (!hasWriteOffInitiatorRole()) {
    throw new Error("当前岗位无权发起坏账核销（仅限财务主管、出纳或综合部主管办理）");
  }
  const options = await fetchOutboundLoanWriteOffOptions();
  const expectedOriginId =
    payload.originKind === "approved_disbursement"
      ? (payload.outboundLoanDisbursementId ?? "")
      : payload.outboundLoanId;
  const operationAllowed = options.eligibleOrigins.some(
    (origin) =>
      origin.originKind === payload.originKind && origin.originId === expectedOriginId
  );
  if (!operationAllowed) throw new Error("当前出借来源已无可核销本金余额，请刷新页面核对");
  return createOutboundLoanWriteOff(payload);
}

async function onEvidenceFilesChange(files: UploadFile[]) {
  stagedFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  uploading.value = true;
  errorMessage.value = "";
  try {
    if (props.target) {
      const originId =
        props.target.originKind === "approved_disbursement"
          ? (props.target.outboundLoanDisbursementId ?? "")
          : props.target.outboundLoanId;
      await ensureTargetEligibleForWriteOff(props.target.originKind, originId);
    }
    evidenceFile.value = await uploadWriteOffEvidenceWithCapability(raw, crypto.randomUUID());
  } catch (failure) {
    errorMessage.value = formatUnknownApiError(failure, "坏账核销佐证附件上传失败，请重试");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

async function submitWriteOff() {
  if (!props.target) return;
  errorMessage.value = "";

  let normalizedAmount = "";
  try {
    normalizedAmount = normalizeBusinessAmount(form.amountYuan.trim()) ?? "";
  } catch {
    normalizedAmount = "";
  }
  const amountUnits = parseYuanTenThousandths(normalizedAmount);
  const maxUnits = parseYuanTenThousandths(props.target.availableForWriteOffYuan);
  if (amountUnits === null || amountUnits <= 0n) {
    errorMessage.value = "请填写大于 0 的拟核销金额";
    return;
  }
  if (maxUnits !== null && amountUnits > maxUnits) {
    errorMessage.value = `拟核销金额不得超过当前可核销本金上限 ${formatLoanLedgerYuan(props.target.availableForWriteOffYuan)}`;
    return;
  }
  if (!form.reason.trim()) {
    errorMessage.value = "请填写坏账核销原因（必填）";
    return;
  }

  submitting.value = true;
  try {
    const originId =
      props.target.originKind === "approved_disbursement"
        ? (props.target.outboundLoanDisbursementId ?? "")
        : props.target.outboundLoanId;
    await ensureTargetEligibleForWriteOff(props.target.originKind, originId);
    const created = await createWriteOffWithCapability({
      outboundLoanId: props.target.outboundLoanId,
      originKind: props.target.originKind,
      ...(props.target.outboundLoanDisbursementId
        ? { outboundLoanDisbursementId: props.target.outboundLoanDisbursementId }
        : {}),
      amountYuan: normalizedAmount,
      reason: form.reason.trim(),
      ...(form.note.trim() ? { note: form.note.trim() } : {}),
      ...(evidenceFile.value ? { evidenceFileId: evidenceFile.value.id } : {}),
      idempotencyKey: form.idempotencyKey
    });
    dialogVisible.value = false;
    emit("created", created);
  } catch (failure) {
    errorMessage.value = formatUnknownApiError(failure, "发起坏账核销申请失败，请核对后重试");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <t-dialog
    v-model:visible="dialogVisible"
    header="发起坏账核销申请"
    width="min(640px, 94vw)"
    :confirm-btn="{ content: '提交多人审批', theme: 'danger', loading: submitting, disabled: uploading }"
    :close-on-esc-keydown="!(submitting || uploading)"
    :close-on-overlay-click="false"
    destroy-on-close
    @confirm="submitWriteOff"
  >
    <div
      v-if="target"
      class="outbound-loan-write-off-modal"
    >
      <t-alert
        theme="warning"
        :message="lossAttributionHint"
      />

      <dl class="outbound-loan-write-off-modal__summary">
        <div>
          <dt>借款人</dt>
          <dd>{{ target.borrowerName }}</dd>
        </div>
        <div>
          <dt>原出借单号</dt>
          <dd class="jg-mono-code">
            {{ target.outboundLoanCode }}
            <span v-if="target.originCode && target.originCode !== target.outboundLoanCode">
              / {{ target.originCode }}
            </span>
          </dd>
        </div>
        <div>
          <dt>出款渠道</dt>
          <dd>{{ target.fundingChannelLabel }}</dd>
        </div>
        <div>
          <dt>可核销本金上限</dt>
          <dd class="jg-amount">
            {{ formatLoanLedgerYuan(target.availableForWriteOffYuan) }}
          </dd>
        </div>
      </dl>

      <div class="outbound-loan-write-off-modal__field">
        <label class="outbound-loan-write-off-modal__label">拟核销金额（元，必填，可部分或全额核销）</label>
        <t-input
          v-model="form.amountYuan"
          v-input-mode="'decimal'"
          placeholder="输入拟核销金额"
          :disabled="submitting"
        />
        <span
          v-if="amountRmbHint"
          class="outbound-loan-write-off-modal__hint"
        >{{ amountRmbHint }}</span>
      </div>

      <div class="outbound-loan-write-off-modal__field">
        <label class="outbound-loan-write-off-modal__label">坏账核销原因（必填）</label>
        <t-textarea
          v-model="form.reason"
          :autosize="{ minRows: 3, maxRows: 5 }"
          placeholder="请写明核销依据，例如：债务人失联、法院终本裁定、书面和解减免等"
          :disabled="submitting"
        />
      </div>

      <div class="outbound-loan-write-off-modal__field">
        <label class="outbound-loan-write-off-modal__label">补充说明（选填）</label>
        <t-textarea
          v-model="form.note"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="可补充催收经过或后续追偿说明（日后追回请单独登记为营业外收入）"
          :disabled="submitting"
        />
      </div>

      <div class="outbound-loan-write-off-modal__field">
        <label class="outbound-loan-write-off-modal__label">佐证材料附件（选填，图片或 PDF）</label>
        <DurableFilePicker
          ref="evidencePickerRef"
          :model-value="stagedFiles"
          :owner="auth.user?.id || 'outbound-loan-write-off'"
          :scope="pickerScope"
          accept=".pdf,.png,.jpg,.jpeg,.webp"
          :limit-bytes="20 * 1024 * 1024"
          :disabled="uploading || submitting"
          :run-mutation="runAttachmentMutation"
          @update:model-value="onEvidenceFilesChange"
        />
        <div
          v-if="evidenceFile"
          class="outbound-loan-write-off-modal__file-row"
        >
          <span>已上传：{{ evidenceFile.originalName }}</span>
          <t-popconfirm
            theme="danger"
            content="确认移除该附件？"
            @confirm="evidenceFile = null"
          >
            <t-button
              variant="text"
              theme="danger"
              size="small"
              :disabled="submitting"
            >
              移除
            </t-button>
          </t-popconfirm>
        </div>
      </div>

      <t-alert
        v-if="errorMessage"
        theme="error"
        :message="errorMessage"
      />
    </div>
  </t-dialog>
</template>

<style scoped>
.outbound-loan-write-off-modal {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-write-off-modal__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.outbound-loan-write-off-modal__summary dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.outbound-loan-write-off-modal__summary dd {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}

.outbound-loan-write-off-modal__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.outbound-loan-write-off-modal__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-write-off-modal__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.outbound-loan-write-off-modal__file-row {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}
</style>
