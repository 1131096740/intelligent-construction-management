<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { computed, reactive, ref, watch } from "vue";
import {
  fetchProjectCashReturnOptions,
  fetchProjectCashReturns,
  ProjectCashReturnApiError,
  registerProjectCashReturn,
  reverseProjectCashReturn,
  uploadProjectCashReturnEvidence,
  type ProjectCashReturnOptions,
  type ProjectCashReturnRecord,
  type ProjectCashReturnSourceKind,
  type RegisterProjectCashReturnInput
} from "../../api/fund-account-cash-return.api";
import { downloadPrivateFileByTicket, getPrivateFileDownloadTicketCapability } from "../../api/core-flow-read.api";
import type { FundAccount } from "../../api/fund-account.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";

const props = defineProps<{
  accounts: FundAccount[];
  projects: Array<{ id: string; name: string }>;
  showList?: boolean;
}>();

const emit = defineEmits<{ saved: [] }>();
const auth = useAuthStore();
const actorId = computed(() => auth.user?.id ?? "");
const publicCashAccount = computed(() => props.accounts.find(account => account.kind === "public_cash") ?? null);
const canRegister = computed(() => Boolean(publicCashAccount.value?.canRegisterCashReturn));

const visible = ref(false);
const busy = ref(false);
const uploading = ref(false);
const loadingOptions = ref(false);
const loadingList = ref(false);
const error = ref("");
const status = ref("");
const listError = ref("");
const records = ref<ProjectCashReturnRecord[]>([]);
const latestPublicCashRegistrationId = ref<string | null>(null);
const listNeedsCustodianSetup = ref(false);
const filterProjectId = ref("");
const includeReversed = ref(true);

const projectOptions = computed(() => props.projects.map(project => ({ label: project.name, value: project.id })));
const options = ref<ProjectCashReturnOptions | null>(null);

const sourceKindOptions = [
  { label: "表内合同", value: "inside_contract" },
  { label: "表外合同", value: "outside_contract" },
  { label: "其他", value: "other" }
];

const form = reactive({
  projectId: "",
  sourceKind: "inside_contract" as ProjectCashReturnSourceKind,
  contractId: "",
  affiliateContractFactId: "",
  linkedCompanyEntityId: "",
  counterpartyName: "",
  grossReturnedAmountYuan: "",
  netCashReceivedYuan: "",
  handlingFeeYuan: "0",
  receivedOn: chinaDateOnly(),
  reduceOriginalCost: true,
  evidenceReference: "",
  evidenceFileId: "",
  evidenceFileName: "",
  note: "",
  idempotencyKey: ""
});

const reversing = ref<ProjectCashReturnRecord | null>(null);
const reversalReason = ref("");
const reversalIdempotencyKey = ref("");
const reversalBusy = ref(false);
const reversalError = ref("");

const insideContractChoices = computed(() =>
  (options.value?.insideContracts ?? []).map(contract => ({
    label: [contract.code, contract.name, contract.counterparty].filter(Boolean).join(" · "),
    value: contract.id
  }))
);

const outsideContractChoices = computed(() =>
  (options.value?.outsideContracts ?? []).map(contract => ({
    label: [contract.code, contract.counterpartyName, contract.affiliateName].filter(Boolean).join(" · "),
    value: contract.id
  }))
);

const companyChoices = computed(() =>
  (options.value?.companies ?? []).map(company => ({
    label: company.name,
    value: company.id
  }))
);

function parseCentsOrNull(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d{1,2})?$/u.test(trimmed)) return null;
  const [intPart, fracPart = ""] = trimmed.split(".");
  return BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
}

function centsToInput(cents: bigint): string {
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return frac === "00" ? whole.toString() : `${whole}.${frac}`;
}

function formatCentsWithCommas(cents: bigint): string {
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const frac = (cents % 100n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

function formatYuanText(raw: string): string {
  const trimmed = raw.trim();
  const match = /^(-?)(\d+)(\.\d+)?$/u.exec(trimmed);
  if (!match) return trimmed;
  const [, sign, intPart, fracPart = ""] = match;
  return `${sign}${intPart.replace(/\B(?=(\d{3})+(?!\d))/gu, ",")}${fracPart}`;
}

function syncFromGross() {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross !== null && fee !== null && gross > fee) {
    form.netCashReceivedYuan = centsToInput(gross - fee);
  }
}

function syncFromNet() {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const net = parseCentsOrNull(form.netCashReceivedYuan);
  if (gross !== null && net !== null && gross >= net) {
    form.handlingFeeYuan = centsToInput(gross - net);
  }
}

function syncFromFee() {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross !== null && fee !== null && gross > fee) {
    form.netCashReceivedYuan = centsToInput(gross - fee);
  }
}

const linkedCompanyName = computed(() => {
  if (form.sourceKind !== "inside_contract" || !form.linkedCompanyEntityId) return null;
  return options.value?.companies.find(item => item.id === form.linkedCompanyEntityId)?.name ?? null;
});

const previewSummary = computed(() => {
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const net = parseCentsOrNull(form.netCashReceivedYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (gross === null || net === null || fee === null || gross <= 0n || net <= 0n || gross !== net + fee) {
    return null;
  }
  return {
    netCashText: formatCentsWithCommas(net),
    grossText: formatCentsWithCommas(gross),
    feeText: formatCentsWithCommas(fee),
    hasFee: fee > 0n
  };
});

async function loadProjectOptions(projectId: string) {
  options.value = null;
  form.contractId = "";
  form.affiliateContractFactId = "";
  form.linkedCompanyEntityId = "";
  if (!projectId) return;
  loadingOptions.value = true;
  try {
    options.value = await fetchProjectCashReturnOptions(projectId);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "项目合同与主体公司读取失败，请刷新后重试");
  } finally {
    loadingOptions.value = false;
  }
}

function handleSourceKindChange() {
  form.contractId = "";
  form.affiliateContractFactId = "";
  form.linkedCompanyEntityId = "";
}

function handleInsideContractChange() {
  const selected = options.value?.insideContracts.find(item => item.id === form.contractId);
  if (!selected) return;
  if (selected.companyEntityId) form.linkedCompanyEntityId = selected.companyEntityId;
  if (selected.counterparty) form.counterpartyName = selected.counterparty;
}

function handleOutsideContractChange() {
  const selected = options.value?.outsideContracts.find(item => item.id === form.affiliateContractFactId);
  if (!selected) return;
  if (selected.counterpartyName) form.counterpartyName = selected.counterpartyName;
}

function openDialog() {
  if (!canRegister.value || busy.value) return;
  error.value = "";
  status.value = "";
  options.value = null;
  Object.assign(form, {
    projectId: props.projects.length === 1 ? props.projects[0].id : "",
    sourceKind: "inside_contract" as ProjectCashReturnSourceKind,
    contractId: "",
    affiliateContractFactId: "",
    linkedCompanyEntityId: "",
    counterpartyName: "",
    grossReturnedAmountYuan: "",
    netCashReceivedYuan: "",
    handlingFeeYuan: "0",
    receivedOn: chinaDateOnly(),
    reduceOriginalCost: true,
    evidenceReference: "",
    evidenceFileId: "",
    evidenceFileName: "",
    note: "",
    idempotencyKey: crypto.randomUUID()
  });
  visible.value = true;
  if (form.projectId) void loadProjectOptions(form.projectId);
}

async function uploadCashReturnEvidenceWithCapability(projectId: string, raw: File, idempotencyKey: string) {
  const capability = await fetchProjectCashReturnOptions(projectId);
  const operationAllowed = capability.canRegister;
  if (!operationAllowed) throw new Error("当前账号不是公共现金在任保管人，不能上传现金回流凭证");
  return uploadProjectCashReturnEvidence(raw, idempotencyKey);
}

async function registerCashReturnWithCapability(body: RegisterProjectCashReturnInput) {
  const capability = await fetchProjectCashReturnOptions(body.projectId);
  const operationAllowed = capability.canRegister;
  if (!operationAllowed) throw new Error("当前账号不是公共现金在任保管人，不能登记项目现金回流");
  return registerProjectCashReturn(body);
}

async function reverseCashReturnWithCapability(
  id: string,
  projectId: string,
  body: Parameters<typeof reverseProjectCashReturn>[1]
) {
  const capability = await fetchProjectCashReturnOptions(projectId);
  const operationAllowed = capability.canRegister;
  if (!operationAllowed) throw new Error("当前账号不是公共现金在任保管人，不能冲销项目现金回流");
  return reverseProjectCashReturn(id, body);
}

async function downloadCashReturnEvidenceWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前用户无权下载该现金回流凭证");
  return downloadPrivateFileByTicket(fileId, body);
}

async function handleEvidenceUpload(request: { file?: { raw?: File } }) {
  const raw = request.file?.raw;
  if (!raw) return { status: "fail", error: "未选择文件" };
  if (!form.projectId) {
    error.value = "请先选择所属项目后再上传凭证附件";
    return { status: "fail", error: error.value };
  }
  uploading.value = true;
  error.value = "";
  try {
    const uploaded = await uploadCashReturnEvidenceWithCapability(form.projectId, raw, crypto.randomUUID());
    form.evidenceFileId = uploaded.id;
    form.evidenceFileName = uploaded.originalName;
    return { status: "success", response: uploaded };
  } catch (failure) {
    const message = formatUnknownApiError(failure, "凭证附件上传失败");
    error.value = message;
    return { status: "fail", error: message };
  } finally {
    uploading.value = false;
  }
}

function clearEvidenceFile() {
  form.evidenceFileId = "";
  form.evidenceFileName = "";
}

async function submitRegister() {
  if (busy.value || uploading.value) return;
  error.value = "";
  const expectedRegistrationId =
    options.value?.publicCash.currentRegistrationId ?? publicCashAccount.value?.currentRegistrationId;
  if (!expectedRegistrationId) {
    error.value = "公共现金账户余额待核对，请先核对期初余额";
    return;
  }
  const gross = parseCentsOrNull(form.grossReturnedAmountYuan);
  const net = parseCentsOrNull(form.netCashReceivedYuan);
  const fee = parseCentsOrNull(form.handlingFeeYuan);
  if (!form.projectId) {
    error.value = "请选择所属项目";
    return;
  }
  if (gross === null || gross <= 0n || net === null || net <= 0n || fee === null) {
    error.value = "请填写正确的回流对应金额、实收现金金额和手续费（最多保留两位小数）";
    return;
  }
  if (gross !== net + fee) {
    error.value = "金额不平衡：回流对应金额必须等于实收现金加上手续费";
    return;
  }
  if (!form.receivedOn) {
    error.value = "请选择实际到账日期";
    return;
  }
  if (!form.evidenceReference.trim()) {
    error.value = "请填写实际到账核对文字依据";
    return;
  }

  const payload: RegisterProjectCashReturnInput = {
    expectedRegistrationId,
    idempotencyKey: form.idempotencyKey || crypto.randomUUID(),
    projectId: form.projectId,
    sourceKind: form.sourceKind,
    ...(form.sourceKind === "inside_contract" && form.contractId ? { contractId: form.contractId } : {}),
    ...(form.sourceKind === "outside_contract" && form.affiliateContractFactId
      ? { affiliateContractFactId: form.affiliateContractFactId }
      : {}),
    ...(form.sourceKind === "inside_contract" && form.linkedCompanyEntityId
      ? { linkedCompanyEntityId: form.linkedCompanyEntityId }
      : {}),
    ...(form.counterpartyName.trim() ? { counterpartyName: form.counterpartyName.trim() } : {}),
    grossReturnedAmountYuan: centsToInput(gross),
    netCashReceivedYuan: centsToInput(net),
    handlingFeeYuan: centsToInput(fee),
    receivedOn: form.receivedOn,
    reduceOriginalCost: form.reduceOriginalCost,
    evidenceReference: form.evidenceReference.trim(),
    ...(form.evidenceFileId ? { evidenceFileId: form.evidenceFileId } : {}),
    ...(form.note.trim() ? { note: form.note.trim() } : {})
  };

  busy.value = true;
  try {
    const receipt = await registerCashReturnWithCapability(payload);
    visible.value = false;
    status.value = `项目现金回流已登记（单号 ${receipt.code}），公共现金余额已更新为 ¥${formatYuanText(receipt.registeredBalanceYuan)}`;
    emit("saved");
    if (props.showList) void loadList();
  } catch (failure) {
    if (failure instanceof ProjectCashReturnApiError && failure.definiteNoWrite) {
      form.idempotencyKey = crypto.randomUUID();
    }
    error.value = formatUnknownApiError(failure, "项目现金回流登记失败，请核对后重试");
  } finally {
    busy.value = false;
  }
}

async function loadList() {
  if (!props.showList) return;
  loadingList.value = true;
  listError.value = "";
  try {
    const response = await fetchProjectCashReturns({
      projectId: filterProjectId.value || undefined,
      includeReversed: includeReversed.value
    });
    records.value = response.items;
    latestPublicCashRegistrationId.value = response.publicCash.currentRegistrationId;
    listNeedsCustodianSetup.value = Boolean(response.publicCash.needsCustodianSetup);
  } catch (failure) {
    listError.value = formatUnknownApiError(failure, "项目现金回流列表读取失败");
  } finally {
    loadingList.value = false;
  }
}

function openReverseDialog(row: ProjectCashReturnRecord) {
  reversing.value = row;
  reversalReason.value = "";
  reversalError.value = "";
  reversalIdempotencyKey.value = crypto.randomUUID();
}

function closeReverseDialog() {
  if (!reversalBusy.value) {
    reversing.value = null;
  }
}

async function confirmReverse() {
  if (!reversing.value || reversalBusy.value) return;
  const reason = reversalReason.value.trim();
  if (!reason) {
    reversalError.value = "请填写冲销原因";
    return;
  }
  const expectedRegistrationId =
    latestPublicCashRegistrationId.value ?? publicCashAccount.value?.currentRegistrationId;
  if (!expectedRegistrationId) {
    reversalError.value = "公共现金账户登记版本缺失，请刷新后重试";
    return;
  }
  reversalBusy.value = true;
  reversalError.value = "";
  try {
    const receipt = await reverseCashReturnWithCapability(reversing.value.id, reversing.value.project.id, {
      expectedRegistrationId,
      idempotencyKey: reversalIdempotencyKey.value,
      reason
    });
    reversing.value = null;
    status.value = `已冲销 ${receipt.code}，公共现金余额已同步回退为 ¥${formatYuanText(receipt.registeredBalanceYuan)}`;
    emit("saved");
    await loadList();
  } catch (failure) {
    if (failure instanceof ProjectCashReturnApiError && failure.definiteNoWrite) {
      reversalIdempotencyKey.value = crypto.randomUUID();
    }
    reversalError.value = formatUnknownApiError(failure, "冲销失败，请核对后重试");
  } finally {
    reversalBusy.value = false;
  }
}

async function downloadEvidence(row: ProjectCashReturnRecord) {
  if (!row.evidenceFile) return;
  listError.value = "";
  try {
    await downloadCashReturnEvidenceWithCapability(row.evidenceFile.id, {});
  } catch (failure) {
    listError.value = formatUnknownApiError(failure, "凭证附件下载失败");
  }
}

watch(
  () => [props.showList, filterProjectId.value, includeReversed.value, actorId.value] as const,
  ([show]) => {
    if (show && actorId.value) void loadList();
  },
  { immediate: true }
);
</script>

<template>
  <div class="cash-return-root">
    <div
      v-if="!showList && (canRegister || status)"
      class="cash-return-toolbar"
    >
      <t-button
        v-if="canRegister"
        theme="primary"
        variant="outline"
        @click="openDialog"
      >
        项目现金回流登记
      </t-button>
      <t-alert
        v-if="status"
        theme="success"
        :message="status"
      />
    </div>

    <section
      v-if="showList"
      class="cash-return-panel"
      aria-label="项目现金回流台账"
    >
      <header class="cash-return-panel__head">
        <div class="cash-return-panel__filters">
          <t-select
            v-model="filterProjectId"
            :options="projectOptions"
            clearable
            placeholder="按所属项目筛选"
            class="cash-return-panel__project-select"
          />
          <t-checkbox v-model="includeReversed">
            显示已冲销记录
          </t-checkbox>
        </div>
        <t-button
          v-if="canRegister"
          theme="primary"
          @click="openDialog"
        >
          项目现金回流登记
        </t-button>
      </header>

      <PublicCashCustodianSetupAlert
        :visible="Boolean(publicCashAccount?.needsCustodianSetup || listNeedsCustodianSetup)"
        action-context="登记项目现金回流"
      />
      <t-alert
        v-if="status"
        theme="success"
        :message="status"
      />
      <t-alert
        v-if="listError"
        theme="error"
        :message="listError"
      />

      <p
        v-if="loadingList"
        class="cash-return-panel__muted"
      >
        正在读取项目现金回流记录…
      </p>
      <p
        v-else-if="records.length === 0"
        class="cash-return-panel__muted"
      >
        暂无项目现金回流登记记录。登记由综合部主管（公共现金保管人）办理，入账归属项目公共现金池，不计入待归还本金，也不虚增项目营业收入。
      </p>
      <div
        v-else
        class="cash-return-list"
      >
        <article
          v-for="row in records"
          :key="row.id"
          class="cash-return-card"
        >
          <header class="cash-return-card__head">
            <div class="cash-return-card__title">
              <strong class="jg-mono-code">{{ row.code }}</strong>
              <t-tag
                :theme="row.status === 'active' ? 'success' : 'default'"
                variant="light"
                size="small"
              >
                {{ row.statusLabel }}
              </t-tag>
              <t-tag
                theme="primary"
                variant="light"
                size="small"
              >
                {{ row.sourceKindLabel }}
              </t-tag>
              <span>{{ row.project.name }}</span>
            </div>
            <div class="cash-return-card__actions">
              <t-button
                v-if="row.evidenceFile"
                size="small"
                variant="text"
                theme="primary"
                @click="downloadEvidence(row)"
              >
                下载凭证（{{ row.evidenceFile.originalName }}）
              </t-button>
              <t-button
                v-if="row.status === 'active' && row.canReverse"
                size="small"
                variant="outline"
                theme="danger"
                :disabled="!row.reversible"
                :title="row.reverseBlockedReason || '录错可直接冲销'"
                @click="openReverseDialog(row)"
              >
                冲销
              </t-button>
            </div>
          </header>

          <div class="cash-return-card__metrics">
            <div>
              <span>实收现金（公共现金项目池）</span>
              <strong class="jg-amount">¥{{ formatYuanText(row.netCashReceivedYuan) }}</strong>
            </div>
            <div>
              <span>回流对应金额</span>
              <strong class="jg-amount">¥{{ formatYuanText(row.grossReturnedAmountYuan) }}</strong>
            </div>
            <div>
              <span>手续费（项目承担）</span>
              <strong class="jg-amount">¥{{ formatYuanText(row.handlingFeeAmountYuan) }}</strong>
            </div>
            <div>
              <span>成本冲减口径</span>
              <strong>{{ row.reduceOriginalCost ? '同步冲减原成本' : '仅入现金与手续费（不扣原成本）' }}</strong>
            </div>
          </div>

          <p class="cash-return-card__meta">
            到账日期 {{ row.receivedOn }}
            <span v-if="row.linkedCompanyNameSnapshot"> · 关联主体公司：{{ row.linkedCompanyNameSnapshot }}（同步冲减公司分账成本）</span>
            <span v-if="row.contractCodeSnapshot"> · 关联合同：{{ row.contractCodeSnapshot }}</span>
            <span v-if="row.counterpartyName"> · 对方单位：{{ row.counterpartyName }}</span>
          </p>
          <p class="cash-return-card__meta">
            核对依据：{{ row.evidenceReference }}
            <span v-if="row.note"> · 备注：{{ row.note }}</span>
          </p>
          <p class="cash-return-card__meta">
            登记人：{{ row.createdByName }}
            <span v-if="row.status === 'reversed'">
              · 已由 {{ row.reversedByName || row.createdByName }} 冲销（原因：{{ row.reversalReason }}）
            </span>
          </p>
          <p
            v-if="row.status === 'active' && row.canReverse && !row.reversible && row.reverseBlockedReason"
            class="cash-return-card__warn"
          >
            {{ row.reverseBlockedReason }}
          </p>
        </article>
      </div>
    </section>

    <t-dialog
      :visible="visible"
      header="项目现金回流登记"
      width="640px"
      :close-on-esc="!busy && !uploading"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认入账生效', loading: busy, disabled: uploading || !previewSummary }"
      @confirm="submitRegister"
      @close="!busy && !uploading && (visible = false)"
    >
      <t-form
        label-align="top"
        :disabled="busy"
      >
        <t-form-item label="所属项目">
          <t-select
            v-model="form.projectId"
            :options="projectOptions"
            filterable
            placeholder="请选择所属项目"
            @change="loadProjectOptions(form.projectId)"
          />
        </t-form-item>

        <t-form-item label="回流来源类型">
          <t-radio-group
            v-model="form.sourceKind"
            :options="sourceKindOptions"
            @change="handleSourceKindChange"
          />
        </t-form-item>

        <t-form-item
          v-if="form.sourceKind === 'inside_contract'"
          label="关联表内合同（可选，不强制绑定具体付款单）"
        >
          <t-select
            v-model="form.contractId"
            :options="insideContractChoices"
            :loading="loadingOptions"
            clearable
            filterable
            placeholder="可选：关联系统内表内合同"
            @change="handleInsideContractChange"
          />
        </t-form-item>

        <t-form-item
          v-if="form.sourceKind === 'inside_contract'"
          label="关联我方主体公司（可选，勾选冲减原成本时同步冲减该公司分账成本）"
        >
          <t-select
            v-model="form.linkedCompanyEntityId"
            :options="companyChoices"
            :loading="loadingOptions"
            clearable
            filterable
            placeholder="选填：如雄程商贸公户走账退回，选雄程商贸"
          />
        </t-form-item>

        <t-form-item
          v-if="form.sourceKind === 'outside_contract'"
          label="关联表外合同（可选）"
        >
          <t-select
            v-model="form.affiliateContractFactId"
            :options="outsideContractChoices"
            :loading="loadingOptions"
            clearable
            filterable
            placeholder="可选：关联已确认的表外合同"
            @change="handleOutsideContractChange"
          />
        </t-form-item>

        <t-form-item label="对方单位名称（可选）">
          <t-input
            v-model="form.counterpartyName"
            :maxlength="200"
            placeholder="如供货商或分包单位名称"
          />
        </t-form-item>

        <div class="cash-return-amounts">
          <t-form-item label="回流对应金额（元）">
            <t-input
              v-model="form.grossReturnedAmountYuan"
              inputmode="decimal"
              placeholder="如 400000"
              @change="syncFromGross"
            />
          </t-form-item>
          <t-form-item label="实收现金金额（元）">
            <t-input
              v-model="form.netCashReceivedYuan"
              inputmode="decimal"
              placeholder="如 392000"
              @change="syncFromNet"
            />
          </t-form-item>
          <t-form-item label="手续费（元，可填 0）">
            <t-input
              v-model="form.handlingFeeYuan"
              inputmode="decimal"
              placeholder="0"
              @change="syncFromFee"
            />
          </t-form-item>
        </div>
        <p class="cash-return-panel__muted">
          部分回流提示：若一笔 100 万元付款中 60 万元为真实结算款、40 万元用于现金回流，「回流对应金额」只填 400000，系统自动保留 60 万真实结算成本。
        </p>

        <t-alert
          v-if="previewSummary"
          theme="info"
          :message="
            `入账预览：公共现金项目池 +¥${previewSummary.netCashText}` +
            (form.reduceOriginalCost
              ? `；项目合并账冲减原成本 -¥${previewSummary.grossText}`
              : '；不冲减原成本') +
            (previewSummary.hasFee ? `；单记项目手续费成本 +¥${previewSummary.feeText}` : '') +
            (form.reduceOriginalCost && linkedCompanyName
              ? `；同步冲减【${linkedCompanyName}】公司分账成本 -¥${previewSummary.grossText}（不造内部债）`
              : '') +
            '；原合同结算与已付保持不变。'
          "
        />

        <t-form-item label="实际到账日期">
          <t-date-picker
            v-model="form.receivedOn"
            :clearable="false"
          />
        </t-form-item>

        <t-form-item>
          <t-checkbox v-model="form.reduceOriginalCost">
            同步冲减对应原成本（如原款项未做过合同结算、未计入系统成本，请取消勾选）
          </t-checkbox>
        </t-form-item>

        <t-form-item label="实际到账核对文字依据（必填）">
          <t-textarea
            v-model="form.evidenceReference"
            :maxlength="1000"
            placeholder="例如：现金清点签收记录、经手人与日期说明"
          />
        </t-form-item>

        <t-form-item label="凭证附件（可选，图片或 PDF）">
          <div class="cash-return-upload">
            <t-upload
              :request-method="handleEvidenceUpload"
              :auto-upload="true"
              :show-upload-progress="false"
              accept=".png,.jpg,.jpeg,.pdf"
              theme="file"
              :disabled="uploading || busy"
            >
              <t-button
                variant="outline"
                size="small"
                :loading="uploading"
              >
                {{ form.evidenceFileId ? '重新上传凭证' : '上传图片/PDF 凭证（可选）' }}
              </t-button>
            </t-upload>
            <span
              v-if="form.evidenceFileName"
              class="cash-return-upload__file"
            >
              已上传：{{ form.evidenceFileName }}
              <t-button
                variant="text"
                size="small"
                theme="danger"
                @click="clearEvidenceFile"
              >
                移除
              </t-button>
            </span>
          </div>
        </t-form-item>

        <t-form-item label="备注说明（可选）">
          <t-input
            v-model="form.note"
            :maxlength="500"
            placeholder="选填补充说明"
          />
        </t-form-item>

        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
      </t-form>
    </t-dialog>

    <t-dialog
      :visible="Boolean(reversing)"
      header="确认冲销项目现金回流"
      :close-on-esc="!reversalBusy"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认冲销', theme: 'danger', loading: reversalBusy }"
      @confirm="confirmReverse"
      @close="closeReverseDialog"
    >
      <t-form
        v-if="reversing"
        label-align="top"
        :disabled="reversalBusy"
      >
        <t-alert
          theme="warning"
          :message="`冲销 ${reversing.code} 将从公共现金项目池扣回 ¥${formatYuanText(reversing.netCashReceivedYuan)}，并同步撤销对应的经营成本调整；原记录将保留并标记为「已冲销」。`"
        />
        <t-form-item label="冲销原因（必填）">
          <t-textarea
            v-model="reversalReason"
            :maxlength="500"
            placeholder="请填写录错原因，如金额录错、项目选错等"
          />
        </t-form-item>
        <t-alert
          v-if="reversalError"
          theme="error"
          :message="reversalError"
        />
      </t-form>
    </t-dialog>
  </div>
</template>

<style scoped>
.cash-return-root {
  display: grid;
  gap: var(--jg-space-md);
}

.cash-return-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.cash-return-panel {
  display: grid;
  gap: var(--jg-space-md);
}

.cash-return-panel__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
}

.cash-return-panel__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
}

.cash-return-panel__project-select {
  width: 260px;
}

.cash-return-panel__muted {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.cash-return-list {
  display: grid;
  gap: var(--jg-space-md);
}

.cash-return-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.cash-return-card__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--jg-space-sm);
}

.cash-return-card__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.cash-return-card__actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.cash-return-card__metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
}

.cash-return-card__metrics > div {
  display: grid;
  gap: var(--jg-space-xs);
}

.cash-return-card__metrics span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.cash-return-card__meta {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cash-return-card__warn {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-warning);
}

.cash-return-amounts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--jg-space-sm);
}

.cash-return-upload {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.cash-return-upload__file {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
</style>
