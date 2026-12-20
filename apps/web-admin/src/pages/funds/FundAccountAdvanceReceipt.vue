<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { fetchCompanyOwnedBankOptions, FundAdvanceApiError, registerCompanyOwnedFund, registerFundAdvance,
  type RegisterCompanyOwnedFundInput, type RegisterFundAdvanceInput } from "../../api/fund-account-advance.api";
import type { FundAccount } from "../../api/fund-account.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";

const props = defineProps<{ accounts: FundAccount[]; projects: Array<{ id: string; name: string }>; projectId?: string }>();
const emit = defineEmits<{ saved: [] }>();
const router = useRouter();
const auth = useAuthStore();
const actorId = computed(() => auth.user?.id ?? "");
const visible = ref(false);
const busy = ref(false);
const canSaveLocally = ref(false);
const error = ref("");
const status = ref("");
type AdvanceCommand = RegisterFundAdvanceInput | RegisterCompanyOwnedFundInput;
const pending = ref<AdvanceCommand | null>(null);
const mode = ref<"company_owned">("company_owned");
const bankOptions = ref<Array<{ value: string; label: string }>>([]);
const ownedAccounts = computed(() => props.accounts.filter(row => row.canRegisterCompanyOwned));
const ownedAccountOptions = computed(() => ownedAccounts.value.map(row => ({ label: row.name, value: row.scopeKey })));
const registrationAllowed = computed(() => props.accounts.some(row =>
  row.scopeKey === form.scopeKey && row.canRegisterCompanyOwned));
const recoveryAllowed = computed(() => pending.value !== null && canRecover(pending.value));
const accountOptions = computed(() => props.accounts.filter(row => row.canRegisterAdvance)
  .map(row => ({ label: row.name, value: row.scopeKey })));
const form = reactive({
  scopeKey: "", evidenceReference: "", observationReference: "",
});
const storageKey = (actor: string) => `jiangkong-fund-advance:v1:${actor}`;

function canRegister(command: AdvanceCommand) {
  return props.accounts.some(row => row.scopeKey === command.scopeKey &&
    ("observationReference" in command ? row.canRegisterCompanyOwned : row.canRegisterAdvance));
}

function canRecover(command: AdvanceCommand) {
  return props.accounts.some(row => row.scopeKey === command.scopeKey &&
    ("observationReference" in command ? row.canRecoverCompanyOwned : row.canRecoverAdvance));
}

function readPending(actor: string) {
  const saved = localStorage.getItem(storageKey(actor));
  if (!saved) return null;
  const input = JSON.parse(saved) as AdvanceCommand;
  if (!input?.idempotencyKey || !input.expectedRegistrationId || !input.scopeKey) throw new Error("原垫资凭据无法读取，请保留浏览器记录");
  return input;
}

watch(actorId, actor => {
  visible.value = false;
  pending.value = null;
  status.value = "";
  error.value = "";
  canSaveLocally.value = false;
  if (!actor) return;
  try {
    pending.value = readPending(actor);
    canSaveLocally.value = Boolean(navigator.locks);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "原垫资凭据无法读取，请保留浏览器记录");
  }
}, { immediate: true });

function open() {
  if (busy.value || !canSaveLocally.value || pending.value) return;
  error.value = "";
  status.value = "";
  mode.value = "company_owned";
  bankOptions.value = [];
  const selectableAccounts = ownedAccountOptions.value;
  Object.assign(form, {
    scopeKey: selectableAccounts.length === 1 ? selectableAccounts[0].value : "",
    evidenceReference: "", observationReference: "",
  });
  visible.value = true;
  void loadBankOptions();
}

async function loadBankOptions() {
  form.observationReference = "";
  bankOptions.value = [];
  const actor = actorId.value;
  const scope = form.scopeKey;
  const companyId = ownedAccounts.value.find(row => row.scopeKey === scope)?.companyEntityId;
  if (!companyId) return;
  try {
    const options = await fetchCompanyOwnedBankOptions(companyId);
    if (actor !== actorId.value || scope !== form.scopeKey || mode.value !== "company_owned" || !visible.value) return;
    bankOptions.value = options.map(row => ({ label: `${row.occurredOn} · ¥${row.amountYuan}`, value: row.value }));
  } catch (failure) {
    if (actor === actorId.value && scope === form.scopeKey) error.value = formatUnknownApiError(failure, "已核验银行入账读取失败");
  }
}

function submitRegistration() {
  if (registrationAllowed.value) return submit(false);
}

function retryPending() {
  if (recoveryAllowed.value) return submit(true);
}

async function submit(replay: boolean) {
  if (replay ? !recoveryAllowed.value : !registrationAllowed.value) return;
  if (busy.value || !canSaveLocally.value || !actorId.value) return;
  const actor = actorId.value;
  const key = storageKey(actor);
  const original = pending.value;
  let proposal: AdvanceCommand | null = null;
  if (!replay) {
    const account = ownedAccounts.value.find(row => row.scopeKey === form.scopeKey);
    if (!account?.currentRegistrationId || !bankOptions.value.some(row => row.value === form.observationReference) || !form.evidenceReference.trim()) {
      error.value = "请核对公司资金账户、已核验银行入账和本金权属依据";
      return;
    }
    proposal = {
      scopeKey: account.scopeKey, expectedRegistrationId: account.currentRegistrationId, idempotencyKey: crypto.randomUUID(),
      observationReference: form.observationReference, ownershipEvidence: form.evidenceReference.trim(),
    };
  }
  busy.value = true;
  error.value = "";
  try {
    await navigator.locks.request(key, async () => {
      if (actorId.value !== actor) return;
      const stored = readPending(actor);
      if (stored && (proposal || JSON.stringify(stored) !== JSON.stringify(original))) {
        pending.value = stored;
        visible.value = false;
        return;
      }
      const command = stored ?? proposal;
      if (!command) {
        pending.value = null;
        emit("saved");
        return;
      }
      if (stored ? !canRecover(command) : !canRegister(command)) return;
      if (!stored) localStorage.setItem(key, JSON.stringify(command));
      try {
        if ("observationReference" in command) await registerCompanyOwnedFund(command);
        else await registerFundAdvance(command);
        localStorage.removeItem(key);
        if (actorId.value !== actor) return;
        pending.value = null;
        visible.value = false;
        status.value = "observationReference" in command ? "公司自有本金到账已登记" : "垫资到账已登记，资金本金已增加";
        emit("saved");
      } catch (failure) {
        const definiteNoWrite = !stored && failure instanceof FundAdvanceApiError && failure.definiteNoWrite;
        if (definiteNoWrite) localStorage.removeItem(key);
        if (actorId.value !== actor) return;
        pending.value = definiteNoWrite ? null : command;
        visible.value = definiteNoWrite;
        error.value = formatUnknownApiError(failure, "垫资登记结果待核对，请按原内容重试");
      }
    });
  } catch (failure) {
    if (actorId.value === actor) error.value = formatUnknownApiError(failure, "无法保存垫资办理凭据，请核对浏览器设置");
  } finally {
    busy.value = false;
  }
}

function openFullScreenAdvanceCreate(projectId?: string) {
  const query = projectId ? { projectId } : undefined;
  openRouteInNewTab(router, { path: "/资金账户/垫资借款/新建", ...(query ? { query } : {}) });
}

watch(() => [props.projectId, accountOptions.value.length] as const, ([projectId, count]) => {
  if (projectId && count && !visible.value && !pending.value) {
    void router.push({ path: "/资金账户/垫资借款/新建", query: { projectId } });
  }
}, { immediate: true });
</script>

<template>
  <div
    v-if="accountOptions.length || pending || error || status"
    class="fund-advance"
  >
    <t-button
      v-if="accountOptions.length && !pending"
      :disabled="busy"
      @click="openFullScreenAdvanceCreate(props.projectId)"
    >
      登记项目垫资（含历史收款补录）
    </t-button>
    <t-button
      v-if="ownedAccountOptions.length && !pending"
      variant="outline"
      :disabled="!canSaveLocally || busy"
      @click="open()"
    >
      登记公司自有本金
    </t-button>
    <t-alert
      v-if="status"
      theme="success"
      :message="status"
    />
    <template v-if="pending">
      <t-alert
        theme="warning"
        message="上次垫资到账的结果待核对，请按原登记重试，避免重复登记。"
      />
      <t-button
        :loading="busy"
        :disabled="!recoveryAllowed"
        @click="retryPending"
      >
        按原登记核对
      </t-button>
    </template>
    <t-alert
      v-if="error && !visible"
      theme="error"
      :message="error"
    />
    <t-dialog
      :visible="visible"
      :header="'登记公司自有本金到账'"
      :close-on-esc="!busy"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认已到账', loading: busy, disabled: !registrationAllowed }"
      @confirm="submitRegistration"
      @close="!busy && (visible = false)"
    >
      <t-form
        label-align="top"
        :disabled="busy"
      >
        <t-form-item label="公司资金账户">
          <t-select
            v-model="form.scopeKey"
            :options="ownedAccountOptions"
            @change="loadBankOptions"
          />
        </t-form-item>
        <t-form-item label="已独立核验的公司级银行入账">
          <t-select
            v-model="form.observationReference"
            :options="bankOptions"
            filterable
          />
        </t-form-item>
        <t-form-item label="公司自有本金权属核对依据">
          <t-textarea
            v-model="form.evidenceReference"
            :maxlength="1000"
          />
        </t-form-item>
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
      </t-form>
    </t-dialog>
  </div>
</template>

<style scoped>
.fund-advance {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
</style>
