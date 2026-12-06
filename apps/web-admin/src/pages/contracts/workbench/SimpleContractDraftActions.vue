<template>
  <t-button
    size="small"
    variant="text"
    :disabled="disabled"
    :loading="busy && !visible"
    @click="open"
  >
    草稿管理
  </t-button>
  <SensitiveActionDialog
    v-if="action"
    v-model="visible"
    :title="action.label"
    :description="description"
    :confirm-text="action.label"
    confirm-theme="danger"
    :require-reason="action.requiresComment"
    :require-password="action.requiresPassword"
    :loading="busy"
    :error="error"
    @confirm="confirm"
  >
    <p>{{ contractName }}</p>
  </SensitiveActionDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from "vue";
import { MessagePlugin } from "tdesign-vue-next";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import {
  abandonContractDraft, deletePristineContractDraft, fetchContractDraftWorkbench, type ContractDraftWorkbenchReadModel
} from "../../../api/contract-workbench.api";
import { formatUnknownApiError } from "../../../api/error-message";

const props = defineProps<{ contractId: string; versionId: string; contractName: string; disabled: boolean }>();
const emit = defineEmits<{ busy: [value: boolean]; completed: [] }>();
const action = shallowRef<NonNullable<ContractDraftWorkbenchReadModel["availableActions"]>[number]>();
const visible = ref(false);
const busy = ref(false);
const error = ref("");
const description = computed(() => action.value?.key === "delete_pristine_draft"
  ? "删除草稿后将无法恢复，请再次核对合同。"
  : "放弃后合同将退出待办，已提交的审批记录会保留。");
let expectedRevision = 0;
let mounted = true;
onBeforeUnmount(() => { mounted = false; });

type DraftActionScope = {
  contractId: string;
  versionId: string;
  revision: number;
  requiresComment: boolean;
  requiresPassword: boolean;
  current: () => boolean;
};

async function deleteDraftWithCapability(scope: DraftActionScope, credentials: { reason?: string; currentPassword?: string }) {
  const draft: Readonly<ContractDraftWorkbenchReadModel> = await fetchContractDraftWorkbench(scope.versionId);
  const hasActions = draft.availableActions != null;
  if (!hasActions) throw new Error("当前草稿暂无可办理的结束操作");
  const operationAllowed = draft.availableActions.some(item => item.key === "delete_pristine_draft" && item.enabled &&
    (item.requiresComment === true) === scope.requiresComment && (item.requiresPassword === true) === scope.requiresPassword);
  if (!operationAllowed) throw new Error("当前草稿不可删除，请重新打开草稿管理核对");
  const stillCurrent = scope.current();
  const sameContract = draft.contract.id === scope.contractId;
  const sameVersion = draft.version.id === scope.versionId;
  const sameRevision = draft.version.draftRevision === scope.revision;
  if (!stillCurrent || !sameContract || !sameVersion || !sameRevision) throw new Error("草稿已变化，请重新打开草稿管理核对");
  return deletePristineContractDraft(scope.versionId, scope.revision, credentials);
}

async function abandonDraftWithCapability(scope: DraftActionScope, credentials: { reason?: string; currentPassword?: string }) {
  const draft: Readonly<ContractDraftWorkbenchReadModel> = await fetchContractDraftWorkbench(scope.versionId);
  const hasActions = draft.availableActions != null;
  if (!hasActions) throw new Error("当前草稿暂无可办理的结束操作");
  const operationAllowed = draft.availableActions.some(item => item.key === "abandon_application" && item.enabled &&
    (item.requiresComment === true) === scope.requiresComment && (item.requiresPassword === true) === scope.requiresPassword);
  if (!operationAllowed) throw new Error("当前申请不可放弃，请重新打开草稿管理核对");
  const stillCurrent = scope.current();
  const sameContract = draft.contract.id === scope.contractId;
  const sameVersion = draft.version.id === scope.versionId;
  const sameRevision = draft.version.draftRevision === scope.revision;
  if (!stillCurrent || !sameContract || !sameVersion || !sameRevision) throw new Error("草稿已变化，请重新打开草稿管理核对");
  return abandonContractDraft(scope.versionId, { ...credentials, expectedRevision: scope.revision, action: "abandon_application" });
}

function setBusy(value: boolean) {
  busy.value = value;
  emit("busy", value);
}

async function open() {
  if (busy.value || props.disabled) return;
  error.value = "";
  setBusy(true);
  try {
    const draft = await fetchContractDraftWorkbench(props.versionId);
    if (draft.contract.id !== props.contractId || draft.version.id !== props.versionId) {
      throw new Error("读取的合同与当前草稿不一致，请刷新后重试");
    }
    action.value = draft.availableActions?.find(item =>
      item.enabled && (item.key === "delete_pristine_draft" || item.key === "abandon_application"));
    if (!action.value) throw new Error("当前草稿暂无可办理的结束操作");
    expectedRevision = draft.version.draftRevision;
    visible.value = true;
  } catch (failure) {
    MessagePlugin.error(formatUnknownApiError(failure, "读取草稿管理权限失败"));
  } finally {
    setBusy(false);
  }
}

async function confirm({ reason, password }: { reason: string; password: string }) {
  if (!action.value || props.disabled || busy.value) return;
  const selected = action.value;
  const { contractId, versionId } = props;
  const scope: DraftActionScope = {
    contractId,
    versionId,
    revision: expectedRevision,
    requiresComment: Boolean(selected.requiresComment),
    requiresPassword: Boolean(selected.requiresPassword),
    current: () => mounted && visible.value && action.value === selected &&
      props.contractId === contractId && props.versionId === versionId && !props.disabled
  };
  setBusy(true);
  error.value = "";
  try {
    const credentials = { ...(reason ? { reason } : {}), ...(password ? { currentPassword: password } : {}) };
    const result = selected.key === "delete_pristine_draft"
      ? await deleteDraftWithCapability(scope, credentials)
      : await abandonDraftWithCapability(scope, credentials);
    if (!scope.current()) return;
    if (result.contractVersionId !== versionId) throw new Error("草稿处理结果与当前合同不一致，请刷新后核对");
    if (result.status === "deleting") throw new Error("草稿正在删除，请稍后重试");
    visible.value = false;
    emit("completed");
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "草稿处理失败，请重试");
  } finally {
    setBusy(false);
  }
}
</script>
