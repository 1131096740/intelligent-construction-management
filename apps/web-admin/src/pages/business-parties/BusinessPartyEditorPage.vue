<template>
  <section class="party-detail-page jg-responsive-flow">
    <JgPageHeader :title="partyName">
      <template #actions>
        <t-button variant="text" size="medium" @click="returnToPartyList">返回档案</t-button>
        <t-button v-if="canMaintain" variant="outline" size="medium" :disabled="saving || loading" @click="statusVisible = true">
          {{ party?.status === "active" ? "停用" : "重新启用" }}
        </t-button>
        <t-button
          v-if="canMaintain"
          theme="primary"
          :disabled="saving || loading"
          @click="openEdit"
        >
          修改资料
        </t-button>
      </template>
    </JgPageHeader>

    <BusinessFeedback v-if="message && !editVisible && !statusVisible" state="error" title="合作单位操作失败" :description="message" />
    <BusinessFeedback v-if="loading && !party" state="loading" title="正在读取合作单位" description="正在加载企业资料和版本历史。" />

    <section v-if="party" class="jg-ledger-card party-detail-section" aria-labelledby="party-facts-title">
      <div class="jg-ledger-card__tabs party-section-heading">
        <h2 id="party-facts-title">企业资料</h2>
        <t-tag size="small" :theme="party.status === 'active' ? 'success' : 'default'" variant="light">
          {{ party.status === "active" ? "当前状态：启用" : "当前状态：停用" }}
        </t-tag>
      </div>
      <dl class="party-facts">
        <div><dt>单位名称</dt><dd>{{ partyName }}</dd></div>
        <div>
          <dt>统一社会信用代码</dt>
          <dd>
            <JgCopyText
              :text="typeof party.unifiedSocialCreditCode === 'string' ? party.unifiedSocialCreditCode : ''"
              label="统一社会信用代码"
              empty-text="未填写"
            />
          </dd>
        </div>
        <div><dt>创建人</dt><dd>{{ creatorName(party) }}</dd></div>
        <div><dt>创建时间</dt><dd>{{ dateLabel(party.createdAt) }}</dd></div>
      </dl>
    </section>

    <section v-if="party" class="jg-ledger-card party-detail-section" aria-labelledby="party-history-title">
      <div class="jg-ledger-card__tabs party-section-heading">
        <h2 id="party-history-title">版本历史</h2>
      </div>
      <div
        v-if="!isCompact"
        class="jg-table-region jg-table-region--standard jg-desktop-record-list"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="versionTablePrefs"
          :data="sortedVersions"
          :loading="loading"
          empty="暂无版本"
          @sort-change="onVersionSortChange"
          @reset-preferences="onResetVersionPreferences"
        >
          <template #versionNo="{ row }">
            <div class="party-version__heading">
              <strong>V{{ row.versionNo }}</strong>
              <t-tag v-if="row.versionNo === latestVersionNo" size="small" theme="primary" variant="light">当前版本</t-tag>
            </div>
          </template>
          <template #summary="{ row }">
            <div>{{ snapshot(row).name || "未记录" }}</div>
            <small class="party-version__caption">{{ snapshot(row).unifiedSocialCreditCode || "未填写" }}</small>
          </template>
          <template #attachments="{ row }">
            <div v-for="file in snapshot(row).attachments" :key="`${file.fileId}-${file.name}`">
              {{ attachmentLabels[file.category] || "其他附件" }} · {{ file.name }} · {{ file.validUntil || "无有效期" }}
            </div>
            <span v-if="!(snapshot(row).attachments?.length)" class="party-version__caption">无附件</span>
          </template>
          <template #createdAt="{ row }">
            <div>{{ dateLabel(row.createdAt) }}</div>
            <small class="party-version__caption">创建人 {{ creatorName(row) }}</small>
          </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="jg-mobile-record-list party-version-mobile-list"
        :aria-busy="loading"
      >
        <p
          v-if="loading && !sortedVersions.length"
          class="party-version__caption"
          role="status"
        >
          正在读取版本历史，请稍候…
        </p>
        <t-empty
          v-else-if="!sortedVersions.length"
          description="暂无版本"
        />
        <article
          v-for="row in sortedVersions"
          v-else
          :key="row.id"
          class="party-version-mobile-card"
        >
          <div class="party-version__heading">
            <strong>V{{ row.versionNo }}</strong>
            <t-tag
              v-if="row.versionNo === latestVersionNo"
              size="small"
              theme="primary"
              variant="light"
            >
              当前版本
            </t-tag>
          </div>
          <dl class="party-version-mobile-card__facts">
            <div>
              <dt>单位名称</dt>
              <dd>{{ snapshot(row).name || "未记录" }}</dd>
            </div>
            <div>
              <dt>信用代码</dt>
              <dd>{{ snapshot(row).unifiedSocialCreditCode || "未填写" }}</dd>
            </div>
            <div>
              <dt>附件资料</dt>
              <dd>
                <div
                  v-for="file in snapshot(row).attachments"
                  :key="`${file.fileId}-${file.name}`"
                  class="party-version-mobile-card__file"
                >
                  {{ attachmentLabels[file.category] || "其他附件" }} · {{ file.name }} · {{ file.validUntil || "无有效期" }}
                </div>
                <span
                  v-if="!(snapshot(row).attachments?.length)"
                  class="party-version__caption"
                >无附件</span>
              </dd>
            </div>
            <div>
              <dt>创建时间</dt>
              <dd>{{ dateLabel(row.createdAt) }}</dd>
            </div>
            <div>
              <dt>创建人</dt>
              <dd>{{ creatorName(row) }}</dd>
            </div>
          </dl>
        </article>
      </div>
    </section>

    <t-dialog
      attach="body"
      :visible="editVisible"
      header="修改合作单位资料"
      width="min(640px, 94vw)"
      placement="center"
      :confirm-btn="{ content: '保存新版本', loading: saving }"
      :cancel-btn="{ content: '取消', disabled: saving }"
      :close-btn="!saving"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!saving"
      destroy-on-close
      @confirm="saveFacts"
      @cancel="requestCloseEditDialog"
      @close="requestCloseEditDialog"
    >
      <BusinessEntryForm v-if="definition" v-model="draft" :definition="definition" :readonly="saving" />
      <p v-if="message" role="alert">{{ message }}</p>
    </t-dialog>
    <t-dialog
      attach="body"
      v-model:visible="statusVisible"
      :header="party?.status === 'active' ? '停用合作单位' : '重新启用合作单位'"
      width="min(480px, 94vw)"
      placement="center"
      body="此操作保留全部档案、历史版本和既有业务记录。确认继续？"
      :confirm-btn="{ content: '确认', theme: party?.status === 'active' ? 'danger' : 'primary', loading: saving }"
      :cancel-btn="{ content: '取消', disabled: saving }"
      :close-btn="!saving"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!saving"
      destroy-on-close
      @confirm="saveStatus"
    >
      <p v-if="message" role="alert">{{ message }}</p>
    </t-dialog>

  </section>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgCopyText from "../../components/JgCopyText.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import { getBusinessParty, getBusinessPartyMaintenanceCapability, createBusinessPartyVersion, updateBusinessPartyStatus } from "../../api/contract-workbench.api";
import { canPerform, type BusinessEntryDraftPayload, type BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import {
  BUSINESS_PARTY_VERSION_COLUMNS,
  DEFAULT_BUSINESS_PARTY_VERSION_SORT,
  parseTableSortContext,
  resolveNextDefaultDescSort,
  sortBusinessPartyVersions,
  type BusinessPartyVersionRow
} from "./business-party-ledger.config";

interface AttachmentDraft {
  category: "business_license" | "bank_account" | "legal_id" | "authorization" | "qualification" | "other";
  fileId: string;
  name: string;
  validUntil: string;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();
const attachmentLabels: Record<AttachmentDraft["category"], string> = {
  business_license: "营业执照",
  bank_account: "银行账户",
  legal_id: "法人身份证",
  authorization: "授权委托书",
  qualification: "资质证明",
  other: "其他"
};
const actions = ref<string[]>([]);
const canMaintain = computed(() => actions.value.includes("update_business_party"));
const definition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const draft = ref<BusinessEntryDraftPayload>({ sceneKey: "business_party", values: {} });
const editVisible = ref(false);
const initialEditSignature = ref("");
const partyEditorLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      editVisible.value &&
      Boolean(initialEditSignature.value) &&
      JSON.stringify(draft.value.values) !== initialEditSignature.value
  ),
  message: "合作单位资料修改尚未保存，离开后修改内容将丢失，确定要离开吗？"
});
async function requestCloseEditDialog() {
  if (saving.value) return;
  const confirmed = await partyEditorLeaveGuard.requestClose();
  if (!confirmed) return;
  editVisible.value = false;
}
const statusVisible = ref(false);
const saving = ref(false);
const expectedVersionNo = ref(0);
let generation = 0;
const party = ref<Record<string, unknown> | null>(null);
const versions = ref<BusinessPartyVersionRow[]>([]);
const versionTablePrefs = useTablePreferences<BusinessPartyVersionRow>({
  pageId: "business-party-versions",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: BUSINESS_PARTY_VERSION_COLUMNS,
  defaultSort: DEFAULT_BUSINESS_PARTY_VERSION_SORT
});
let lastVersionSort: PersonalTableSort = versionTablePrefs.sort.value
  ? { ...versionTablePrefs.sort.value }
  : { ...DEFAULT_BUSINESS_PARTY_VERSION_SORT };
const sortedVersions = computed(() =>
  sortBusinessPartyVersions(versions.value, versionTablePrefs.sort.value)
);
const latestVersionNo = computed(() =>
  versions.value.reduce((max, item) => Math.max(max, item.versionNo), 0)
);

function onVersionSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastVersionSort,
    DEFAULT_BUSINESS_PARTY_VERSION_SORT
  );
  versionTablePrefs.setSort(nextSort);
  lastVersionSort = versionTablePrefs.sort.value
    ? { ...versionTablePrefs.sort.value }
    : { ...DEFAULT_BUSINESS_PARTY_VERSION_SORT };
}

function onResetVersionPreferences() {
  lastVersionSort = versionTablePrefs.sort.value
    ? { ...versionTablePrefs.sort.value }
    : { ...DEFAULT_BUSINESS_PARTY_VERSION_SORT };
}
const loading = ref(false);
const message = ref("");
const partyName = computed(() => String(party.value?.name ?? "合作单位详情"));
usePageTitle(
  () =>
    party.value
      ? buildRecordPageTitle({
          name: typeof party.value.name === "string" ? party.value.name : null,
          fallback: "合作单位详情"
        })
      : "合作单位详情",
  { fallback: "合作单位详情" }
);

function returnToPartyList() {
  void router.push("/合作单位档案");
}

function snapshot(row: BusinessPartyVersionRow) {
  return row.snapshot as {
    name?: string;
    unifiedSocialCreditCode?: string;
    attachments?: AttachmentDraft[];
  };
}

function dateLabel(value: unknown) {
  if (typeof value !== "string" || !value) return "未记录";
  return formatBeijingDateTime(value, { seconds: true, emptyText: "未记录" });
}

function creatorName(value: { createdByName?: unknown } | null | undefined) {
  return typeof value?.createdByName === "string" && value.createdByName.trim()
    ? value.createdByName
    : "未记录";
}

async function loadParty() {
  const partyId = String(route.params.partyId);
  const current = ++generation;
  loading.value = true;
  actions.value = [];
  try {
    const data = (await getBusinessParty(partyId)) as { party: Record<string, unknown>; versions: BusinessPartyVersionRow[] };
    if (current !== generation) return;
    party.value = data.party;
    versions.value = data.versions;
    const canMaintainParty = canPerform("business_party.create", [
      ...(auth.user?.roleKeys ?? []),
      ...(auth.user?.globalRoleKeys ?? [])
    ]);
    const capability = canMaintainParty
      ? await getBusinessPartyMaintenanceCapability(partyId).catch(() => null)
      : null;
    if (current !== generation) return;
    actions.value = capability?.availableActions ?? [];
    definition.value = capability?.definition ?? null;
  } catch (error) {
    if (current === generation) message.value = formatUnknownApiError(error, "加载合作单位失败");
  } finally { if (current === generation) loading.value = false; }
}

function openEdit() {
  const latest = versions.value[0];
  if (!latest) return;
  expectedVersionNo.value = latest.versionNo;
  draft.value = { sceneKey: "business_party", values: {
    name: latest.snapshot.name ?? "", unifiedSocialCreditCode: latest.snapshot.unifiedSocialCreditCode ?? ""
  } };
  initialEditSignature.value = JSON.stringify(draft.value.values);
  partyEditorLeaveGuard.resetSubmitted();
  message.value = "";
  editVisible.value = true;
}

async function saveFacts() {
  if (saving.value || !definition.value) return;
  saving.value = true;
  message.value = "";
  const partyId = String(route.params.partyId);
  const current = generation;
  const values = { ...draft.value.values };
  try {
    await savePartyVersionWithCapability(partyId, current, {
      name: String(values.name ?? "").trim(), unifiedSocialCreditCode: String(values.unifiedSocialCreditCode ?? "").trim(),
      expectedVersionNo: expectedVersionNo.value
    });
    partyEditorLeaveGuard.markSubmitted();
    editVisible.value = false;
    await loadParty();
  } catch (error) { message.value = formatUnknownApiError(error, "保存合作单位失败"); }
  finally { saving.value = false; }
}

async function saveStatus() {
  if (saving.value || !party.value) return;
  saving.value = true;
  message.value = "";
  const partyId = String(route.params.partyId);
  const isActive = party.value.status !== "active";
  const current = generation;
  try {
    await savePartyStatusWithCapability(partyId, isActive, current);
    statusVisible.value = false;
    await loadParty();
  } catch (error) { message.value = formatUnknownApiError(error, "更新合作单位状态失败"); }
  finally { saving.value = false; }
}

watch(() => route.params.partyId, () => {
  editVisible.value = false;
  statusVisible.value = false;
  party.value = null;
  versions.value = [];
  message.value = "";
  void loadParty();
}, { immediate: true });
async function savePartyVersionWithCapability(partyId: string, current: number, body: Parameters<typeof createBusinessPartyVersion>[1]) {
  const capability = await getBusinessPartyMaintenanceCapability(partyId);
  if (current !== generation) throw new Error("页面已变化，请重新操作");
  const operationAllowed = capability.availableActions.includes("update_business_party");
  if (!operationAllowed) throw new Error("维护权限已变化，请刷新后重试");
  return createBusinessPartyVersion(partyId, body);
}
async function savePartyStatusWithCapability(partyId: string, isActive: boolean, current: number) {
  const capability = await getBusinessPartyMaintenanceCapability(partyId);
  if (current !== generation) throw new Error("页面已变化，请重新操作");
  const operationAllowed = capability.availableActions.includes("update_business_party_status");
  if (!operationAllowed) throw new Error("维护权限已变化，请刷新后重试");
  return updateBusinessPartyStatus(partyId, isActive);
}
</script>

<style scoped>
.party-detail-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.party-detail-page :deep(.jg-page-header__actions) {
  justify-content: flex-end;
}

.party-detail-section {
  min-width: 0;
  overflow: hidden;
}

.party-section-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: 12px 16px;
}

.party-section-heading h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
}

.party-facts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-md) var(--jg-space-xl);
  margin: 0;
  padding: 16px;
  overflow-wrap: anywhere;
}

.party-facts dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.party-facts dd {
  margin: var(--jg-space-xs) 0 0;
  font-variant-numeric: tabular-nums;
}

.party-version__heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.party-version__caption {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (max-width: 840px) {
  .party-facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .party-facts {
    grid-template-columns: 1fr;
  }
}

@container jg-page (max-width: 767px) {
  .party-version-mobile-list {
    display: grid;
    gap: var(--jg-space-sm);
    padding: var(--jg-space-sm) var(--jg-space-md) var(--jg-space-md);
  }

  .party-version-mobile-card {
    display: grid;
    gap: var(--jg-space-sm);
    min-width: 0;
    padding: var(--jg-space-md);
    border: 1px solid var(--jg-color-border);
    border-radius: var(--jg-radius-panel);
    background: var(--jg-color-bg-surface);
  }

  .party-version-mobile-card__facts {
    display: grid;
    gap: var(--jg-space-xs);
    margin: 0;
  }

  .party-version-mobile-card__facts > div {
    display: grid;
    grid-template-columns: 68px minmax(0, 1fr);
    gap: var(--jg-space-sm);
    font-size: var(--jg-font-size-meta);
  }

  .party-version-mobile-card__facts dt {
    color: var(--jg-color-text-tertiary);
  }

  .party-version-mobile-card__facts dd {
    margin: 0;
    color: var(--jg-color-text-primary);
    overflow-wrap: anywhere;
  }

  .party-version-mobile-card__file {
    overflow-wrap: anywhere;
  }
}

@media (max-width: 767px) {
  .party-facts {
    grid-template-columns: 1fr;
  }

  .party-version-mobile-list {
    display: grid;
    gap: var(--jg-space-sm);
    padding: var(--jg-space-sm) var(--jg-space-md) var(--jg-space-md);
  }

  .party-version-mobile-card {
    display: grid;
    gap: var(--jg-space-sm);
    min-width: 0;
    padding: var(--jg-space-md);
    border: 1px solid var(--jg-color-border);
    border-radius: var(--jg-radius-panel);
    background: var(--jg-color-bg-surface);
  }

  .party-version-mobile-card__facts {
    display: grid;
    gap: var(--jg-space-xs);
    margin: 0;
  }

  .party-version-mobile-card__facts > div {
    display: grid;
    grid-template-columns: 68px minmax(0, 1fr);
    gap: var(--jg-space-sm);
    font-size: var(--jg-font-size-meta);
  }

  .party-version-mobile-card__facts dt {
    color: var(--jg-color-text-tertiary);
  }

  .party-version-mobile-card__facts dd {
    margin: 0;
    color: var(--jg-color-text-primary);
    overflow-wrap: anywhere;
  }

  .party-version-mobile-card__file {
    overflow-wrap: anywhere;
  }
}
</style>
