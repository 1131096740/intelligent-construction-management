<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import {
  createContractLegacyDebtOffset,
  fetchContractLegacyDebtOffsetDetail,
  fetchContractLegacyDebtOffsetOptions,
  resubmitContractLegacyDebtOffset,
  uploadContractLegacyDebtOffsetEvidence,
  type ContractLegacyDebtOffsetOptions,
  type ContractLegacyDebtOffsetSourceKind
} from "../../api/contract-legacy-debt-offset.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { FundReceiptEvidenceFile } from "../../api/fund-account-advance.api";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import { toastSuccess } from "../../lib/feedback-toast";
import { vInputMode } from "../../lib/input-mode";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { formatMoneyInputRmbHint } from "../../lib/rmb-uppercase";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { formatYuanDisplay } from "../../lib/money";

function formatLedgerMoney(value: string | null | undefined): string {
  return formatYuanDisplay(value, { currencyPrefix: "" });
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const evidencePickerRef = ref<InstanceType<typeof DurableFilePicker>>();
const stagedEvidenceFiles = ref<UploadFile[]>([]);
const evidencePickerScope = `legacy-debt-offset:${crypto.randomUUID()}`;
const runAttachmentMutation = async (task: () => Promise<void>) => {
  await task();
};

const editId = computed(() =>
  typeof route.params.id === "string" ? route.params.id : null
);
const isResubmit = computed(() => Boolean(editId.value));
const loading = ref(true);
const loadingOptions = ref(false);
const submitting = ref(false);
const uploading = ref(false);
const loadError = ref("");
const submitError = ref("");

const editRevision = ref(1);
const editCode = ref("");
const returnReasonBanner = ref("");
const options = ref<ContractLegacyDebtOffsetOptions | null>(null);
const evidenceFile = ref<FundReceiptEvidenceFile | null>(null);

const form = reactive({
  projectId: "",
  sourceKind: "inside_contract" as ContractLegacyDebtOffsetSourceKind,
  contractId: "",
  outsideSelectionKey: "",
  linkedCompanyEntityId: "",
  supplierName: "",
  legacyProjectName: "",
  amountYuan: "",
  occurredOn: chinaDateOnly(),
  evidenceReference: "",
  note: "",
  confirmationPassword: "",
  idempotencyKey: crypto.randomUUID()
});

const initialFormSnapshot = ref("");
function serializeFormSnapshot(): string {
  return JSON.stringify({
    projectId: form.projectId,
    sourceKind: form.sourceKind,
    contractId: form.contractId,
    outsideSelectionKey: form.outsideSelectionKey,
    linkedCompanyEntityId: form.linkedCompanyEntityId,
    supplierName: form.supplierName,
    legacyProjectName: form.legacyProjectName,
    amountYuan: form.amountYuan,
    occurredOn: form.occurredOn,
    evidenceReference: form.evidenceReference,
    note: form.note,
    evidenceFileId: evidenceFile.value?.id ?? null
  });
}
const hasUnsavedChanges = computed(
  () =>
    isResubmit.value &&
    !loading.value &&
    Boolean(initialFormSnapshot.value) &&
    serializeFormSnapshot() !== initialFormSnapshot.value
);
const unsavedGuard = useUnsavedChangesGuard({ isDirty: hasUnsavedChanges });

const projectOptions = computed(() =>
  (options.value?.projects ?? []).map((p) => ({
    label: `${p.name}（${p.code}）`,
    value: p.id
  }))
);

const insideContractOptions = computed(() =>
  (options.value?.insideContracts ?? []).map((c) => ({
    label: `${c.code || "无编号"} · ${c.name}（剩余可抵扣 ¥${formatLedgerMoney(c.remainingOffsettableYuan)}）`,
    value: c.id
  }))
);

const outsideContractOptions = computed(() =>
  (options.value?.outsideContracts ?? []).map((c) => ({
    label: `${c.code} · ${c.counterparty}（剩余可抵扣 ¥${formatLedgerMoney(c.remainingOffsettableYuan)}）`,
    value: c.selectionKey
  }))
);

const companyOptions = computed(() => [
  { label: "自动按合同签约主体 / 不指定", value: "" },
  ...(options.value?.companies ?? []).map((c) => ({
    label: c.name,
    value: c.id
  }))
]);

const selectedInsideContract = computed(
  () =>
    options.value?.insideContracts.find((c) => c.id === form.contractId) ?? null
);

const selectedOutsideContract = computed(
  () =>
    options.value?.outsideContracts.find(
      (c) => c.selectionKey === form.outsideSelectionKey
    ) ?? null
);

const selectedContractQuota = computed(() => {
  if (form.sourceKind === "inside_contract" && selectedInsideContract.value) {
    return {
      settled: selectedInsideContract.value.settledCostYuan,
      occupied: selectedInsideContract.value.occupiedOffsetYuan,
      remaining: selectedInsideContract.value.remainingOffsettableYuan
    };
  }
  if (form.sourceKind === "outside_contract" && selectedOutsideContract.value) {
    return {
      settled: selectedOutsideContract.value.settledCostYuan,
      occupied: selectedOutsideContract.value.occupiedOffsetYuan,
      remaining: selectedOutsideContract.value.remainingOffsettableYuan
    };
  }
  return null;
});

const directConfirmRequiresPassword = computed(
  () => !isResubmit.value && Boolean(options.value?.directConfirmRequiresPassword)
);

const amountRmbHint = computed(() => formatMoneyInputRmbHint(form.amountYuan));

watch(
  () => form.projectId,
  async (nextProjectId, prevProjectId) => {
    if (!nextProjectId || nextProjectId === prevProjectId) return;
    await loadProjectOptions(nextProjectId);
  }
);

watch(
  () => form.contractId,
  () => {
    if (form.sourceKind !== "inside_contract") return;
    const hit = selectedInsideContract.value;
    if (!hit) return;
    if (!form.supplierName.trim()) form.supplierName = hit.counterparty;
    if (!form.linkedCompanyEntityId && hit.companyEntityId) {
      form.linkedCompanyEntityId = hit.companyEntityId;
    }
  }
);

watch(
  () => form.outsideSelectionKey,
  () => {
    if (form.sourceKind !== "outside_contract") return;
    const hit = selectedOutsideContract.value;
    if (!hit) return;
    if (!form.supplierName.trim()) form.supplierName = hit.counterparty;
  }
);

async function loadProjectOptions(projectId?: string) {
  loadingOptions.value = true;
  try {
    options.value = await fetchContractLegacyDebtOffsetOptions(projectId);
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "读取项目合同选项失败");
  } finally {
    loadingOptions.value = false;
  }
}

async function uploadContractLegacyDebtOffsetEvidenceWithCapability(
  projectId: string | undefined,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchContractLegacyDebtOffsetOptions(projectId);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权上传老项目旧欠抵扣佐证文件");
  return uploadContractLegacyDebtOffsetEvidence(file, idempotencyKey);
}

async function createContractLegacyDebtOffsetWithCapability(
  payload: Parameters<typeof createContractLegacyDebtOffset>[0]
) {
  const capability = await fetchContractLegacyDebtOffsetOptions(payload.projectId);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前岗位无权提交老项目旧欠抵扣核销");
  return createContractLegacyDebtOffset(payload);
}

async function resubmitContractLegacyDebtOffsetWithCapability(
  id: string,
  payload: Parameters<typeof resubmitContractLegacyDebtOffset>[1]
) {
  const capability = await fetchContractLegacyDebtOffsetDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位不允许重新提交");
  return resubmitContractLegacyDebtOffset(id, payload);
}

async function handleEvidenceFilesChange(files: UploadFile[]) {
  stagedEvidenceFiles.value = files;
  const latest = files[files.length - 1];
  const raw = latest?.raw as (File & { uploadRequestKey?: string }) | undefined;
  if (!(raw instanceof File)) return;
  const requestKey = raw.uploadRequestKey;
  uploading.value = true;
  submitError.value = "";
  try {
    evidenceFile.value = await uploadContractLegacyDebtOffsetEvidenceWithCapability(
      form.projectId || undefined,
      raw,
      crypto.randomUUID()
    );
    toastSuccess("佐证文件上传成功");
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "佐证文件上传失败");
  } finally {
    if (requestKey) await evidencePickerRef.value?.removeConfirmed([requestKey]);
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  evidenceFile.value = null;
  stagedEvidenceFiles.value = [];
}

async function submit() {
  submitError.value = "";
  if (!form.projectId) {
    submitError.value = "请选择所属新项目";
    return;
  }
  let contractId: string | null = null;
  let affiliateContractFactId: string | null = null;
  if (form.sourceKind === "inside_contract") {
    contractId = form.contractId || null;
    if (!contractId) {
      submitError.value = "请选择关联的表内合同";
      return;
    }
  } else {
    const sel = form.outsideSelectionKey;
    if (!sel) {
      submitError.value = "请选择关联的表外合同";
      return;
    }
    if (sel.startsWith("affiliate_fact:")) {
      affiliateContractFactId = sel.slice("affiliate_fact:".length);
    } else if (sel.startsWith("contract:")) {
      contractId = sel.slice("contract:".length);
    }
  }

  if (!form.legacyProjectName.trim()) {
    submitError.value = "请填写所抵系统外老项目名称";
    return;
  }
  if (!form.amountYuan.trim()) {
    submitError.value = "请填写抵扣核销金额";
    return;
  }
  if (!form.evidenceReference.trim()) {
    submitError.value = "请填写抵扣核对依据说明";
    return;
  }
  if (directConfirmRequiresPassword.value && !form.confirmationPassword.trim()) {
    submitError.value = "财务主管本人提交将直接生效，请输入本人登录密码二次确认";
    return;
  }

  submitting.value = true;
  try {
    const common = {
      projectId: form.projectId,
      sourceKind: form.sourceKind,
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId:
        form.sourceKind === "inside_contract"
          ? form.linkedCompanyEntityId || null
          : null,
      supplierName: form.supplierName.trim() || null,
      legacyProjectName: form.legacyProjectName.trim(),
      amountYuan: form.amountYuan.trim(),
      occurredOn: form.occurredOn,
      evidenceReference: form.evidenceReference.trim(),
      evidenceFileId: evidenceFile.value?.id ?? null,
      note: form.note.trim() || null
    };

    const result = isResubmit.value && editId.value
      ? await resubmitContractLegacyDebtOffsetWithCapability(editId.value, {
          expectedRevision: editRevision.value,
          ...common
        })
      : await createContractLegacyDebtOffsetWithCapability({
          ...common,
          confirmationPassword: form.confirmationPassword.trim() || undefined,
          idempotencyKey: form.idempotencyKey
        });

    unsavedGuard.markSubmitted();
    toastSuccess(
      result.status === "confirmed"
        ? "老项目旧欠抵扣核销已直接生效"
        : "老项目旧欠抵扣核销已提交，待财务主管复核"
    );
    await router.replace(
      `/合同管理/老项目旧欠抵扣/${encodeURIComponent(result.id)}`
    );
  } catch (failure) {
    submitError.value = formatUnknownApiError(failure, "提交核销单失败");
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  loading.value = true;
  loadError.value = "";
  try {
    if (isResubmit.value && editId.value) {
      const detail = await fetchContractLegacyDebtOffsetDetail(editId.value);
      editRevision.value = detail.revision;
      editCode.value = detail.code;
      returnReasonBanner.value = detail.returnReason ?? "";
      form.projectId = detail.project.id;
      form.sourceKind = detail.sourceKind;
      form.contractId = detail.contractId ?? "";
      if (detail.sourceKind === "outside_contract") {
        form.outsideSelectionKey = detail.affiliateContractFactId
          ? `affiliate_fact:${detail.affiliateContractFactId}`
          : detail.contractId
            ? `contract:${detail.contractId}`
            : "";
      }
      form.linkedCompanyEntityId = detail.linkedCompanyEntityId ?? "";
      form.supplierName = detail.supplierName;
      form.legacyProjectName = detail.legacyProjectName;
      form.amountYuan = detail.amountYuan;
      form.occurredOn = detail.occurredOn;
      form.evidenceReference = detail.evidenceReference;
      form.note = detail.note ?? "";
      evidenceFile.value = detail.evidenceFile;
      await loadProjectOptions(detail.project.id);
      initialFormSnapshot.value = serializeFormSnapshot();
    } else {
      const qProjectId = readSingleRouteQuery(route.query, "projectId");
      const qContractId = readSingleRouteQuery(route.query, "contractId");
      const qSourceKind = readSingleRouteQuery(route.query, "sourceKind");
      if (
        qSourceKind === "inside_contract" ||
        qSourceKind === "outside_contract"
      ) {
        form.sourceKind = qSourceKind;
      }
      await loadProjectOptions(qProjectId || undefined);
      if (qProjectId) {
        form.projectId = qProjectId;
      }
      if (qContractId) {
        if (form.sourceKind === "inside_contract") {
          form.contractId = qContractId;
        } else {
          form.outsideSelectionKey = `contract:${qContractId}`;
        }
      }
    }
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "初始化老项目旧欠抵扣页面失败");
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <JgActionPageShell
    :title="isResubmit ? `修改重提老项目旧欠抵扣（${editCode}）` : '发起老项目旧欠抵扣核销'"
    subtitle="三不改一精准：不修改合同纸面已结/已付，不动银行/现金余额，财务主管复核后精准扣减新项目经营成本。"
    back-label="返回抵扣汇总台账"
    @back="router.push('/合同管理/老项目旧欠抵扣')"
  >
    <t-alert
      v-if="returnReasonBanner"
      theme="warning"
      class="section-alert"
      :message="`退回原因：${returnReasonBanner}`"
    />
    <t-alert v-if="loadError" theme="error" class="section-alert" :message="loadError" />
    <t-alert v-if="submitError" theme="error" class="section-alert" :message="submitError" />

    <t-loading :loading="loading">
      <t-card :bordered="true">
        <t-form label-align="top" @submit="submit">
          <div class="form-grid">
            <t-form-item label="所属新项目" required>
              <t-select
                v-model="form.projectId"
                :options="projectOptions"
                filterable
                placeholder="请选择承载该合同的新项目"
              />
            </t-form-item>

            <t-form-item label="合同类型" required>
              <t-radio-group v-model="form.sourceKind">
                <t-radio-button value="inside_contract">表内合同</t-radio-button>
                <t-radio-button value="outside_contract">表外合同</t-radio-button>
              </t-radio-group>
            </t-form-item>

            <t-form-item
              v-if="form.sourceKind === 'inside_contract'"
              label="关联表内合同"
              required
            >
              <t-select
                v-model="form.contractId"
                :options="insideContractOptions"
                :loading="loadingOptions"
                filterable
                placeholder="请选择已生效表内下游合同"
              />
            </t-form-item>

            <t-form-item v-else label="关联表外合同" required>
              <t-select
                v-model="form.outsideSelectionKey"
                :options="outsideContractOptions"
                :loading="loadingOptions"
                filterable
                placeholder="请选择已确认表外合同"
              />
            </t-form-item>

            <t-form-item
              v-if="form.sourceKind === 'inside_contract'"
              label="归属我方主体公司（可选，表内自动带出）"
            >
              <t-select
                v-model="form.linkedCompanyEntityId"
                :options="companyOptions"
                filterable
              />
            </t-form-item>
          </div>

          <t-alert
            v-if="selectedContractQuota"
            theme="info"
            class="section-alert"
            :message="`本合同累计已确认结算成本 ¥${formatLedgerMoney(selectedContractQuota.settled)}，已占用冲减额 ¥${formatLedgerMoney(selectedContractQuota.occupied)}，剩余可抵扣上限 ¥${formatLedgerMoney(selectedContractQuota.remaining)}（超额将被系统拦截防止负成本）。`"
          />

          <div class="form-grid">
            <t-form-item label="所抵系统外老项目名称" required>
              <t-input
                v-model="form.legacyProjectName"
                placeholder="例如：XX县旧改工程（2021年老项目）"
                :maxlength="160"
              />
            </t-form-item>

            <t-form-item label="供应商 / 班组名称" required>
              <t-input
                v-model="form.supplierName"
                placeholder="自动带出合同相对方，可按实际核对"
                :maxlength="120"
              />
            </t-form-item>

            <t-form-item label="抵扣核销金额（元）" required>
              <t-input
                v-model="form.amountYuan"
                v-input-mode="'decimal'"
                placeholder="请输入正数金额，最多两位小数"
              />
              <div v-if="amountRmbHint" class="field-hint">{{ amountRmbHint }}</div>
            </t-form-item>

            <t-form-item label="核销发生日期" required>
              <t-date-picker
                v-model="form.occurredOn"
                value-type="YYYY-MM-DD"
                format="YYYY-MM-DD"
                class="full-width"
              />
            </t-form-item>
          </div>

          <t-form-item label="核对依据说明" required>
            <t-textarea
              v-model="form.evidenceReference"
              :autosize="{ minRows: 2, maxRows: 5 }"
              placeholder="请写明老项目旧欠确认依据、双方对账协议或老板批示要点"
              :maxlength="500"
            />
          </t-form-item>

          <t-form-item label="佐证附件（选传，私有加密存储）">
            <div v-if="evidenceFile" class="attached-file-row">
              <span>{{ evidenceFile.originalName }}</span>
              <t-popconfirm
                content="确定移除该佐证附件吗？"
                confirm-btn="确认移除"
                cancel-btn="取消"
                theme="danger"
                @confirm="clearEvidenceFile"
              >
                <t-button size="small" variant="text" theme="danger">
                  移除
                </t-button>
              </t-popconfirm>
            </div>
            <DurableFilePicker
              v-else
              ref="evidencePickerRef"
              :model-value="stagedEvidenceFiles"
              :owner="auth.user?.id || 'contract-legacy-debt-offset'"
              :scope="evidencePickerScope"
              accept=".pdf,.png,.jpg,.jpeg,.webp"
              :limit-bytes="20 * 1024 * 1024"
              :disabled="uploading || submitting"
              :run-mutation="runAttachmentMutation"
              @update:model-value="handleEvidenceFilesChange"
            />
          </t-form-item>

          <t-form-item label="备注说明（选填）">
            <t-textarea
              v-model="form.note"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :maxlength="1000"
            />
          </t-form-item>

          <t-form-item
            v-if="directConfirmRequiresPassword"
            label="财务主管本人登录密码（本人提交将直接核销生效，须二次确认）"
            required
          >
            <t-input
              v-model="form.confirmationPassword"
              type="password"
              autocomplete="current-password"
              placeholder="请输入您的登录密码"
              data-testid="legacy-offset-password-input"
            />
          </t-form-item>

          <div class="submit-row">
            <t-button variant="outline" @click="router.push('/合同管理/老项目旧欠抵扣')">
              取消
            </t-button>
            <t-button
              theme="primary"
              type="submit"
              :loading="submitting"
              data-testid="legacy-offset-submit-btn"
            >
              {{
                isResubmit
                  ? "保存并重新提交复核"
                  : directConfirmRequiresPassword
                    ? "密码确认并直接核销生效"
                    : "提交财务主管复核"
              }}
            </t-button>
          </div>
        </t-form>
      </t-card>
    </t-loading>
  </JgActionPageShell>
</template>

<style scoped>
.section-alert {
  margin-bottom: var(--jg-space-md);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
}
.full-width {
  width: 100%;
}
.field-hint {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.attached-file-row {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}
.submit-row {
  margin-top: var(--jg-space-lg);
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}
</style>
