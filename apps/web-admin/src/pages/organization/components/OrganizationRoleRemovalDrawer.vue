<template>
  <JgSlideDrawer
    :visible="visible"
    title="岗位管理"
    size="large"
    :dirty="isDirty"
    :busy="busy"
    :close-on-esc="false"
    @close="requestClose"
  >
    <div class="role-drawer jg-surface-panel">
      <t-alert
        theme="info"
        :title="user ? `当前人员：${user.name}。先预览撤销的影响，确认后移除岗位。` : '未读取待管理人员。'"
        :close="false"
      />

      <section class="role-section">
        <div class="section-head">
          <div>
            <h3>已有岗位</h3>
            <p>项目岗位可能包含兼容读取数据，是否能撤销以服务端预览为准。</p>
          </div>
        </div>
        <div
          v-if="!isCompact"
          class="jg-table-region"
        >
          <t-table
            row-key="key"
            size="small"
            :columns="targetColumns"
            :data="targetRows"
            :loading="false"
            empty="该人员暂无可预览撤销的岗位"
          >
            <template #scopeLabel="{ row }">
              <t-tag
                size="small"
                :theme="row.scope === 'global' ? 'primary' : 'default'"
                variant="light"
              >
                {{ row.scopeLabel }}
              </t-tag>
            </template>
            <template #operation="{ row }">
              <t-button
                size="small"
                variant="text"
                theme="danger"
                :loading="previewing && selectedTarget?.key === row.key"
                :disabled="busy && selectedTarget?.key !== row.key"
                @click="previewTarget(row)"
              >
                预览撤销影响
              </t-button>
            </template>
          </t-table>
        </div>
        <div
          v-else
          class="role-mobile-list"
        >
          <p
            v-if="targetRows.length === 0"
            class="role-mobile-empty"
          >
            该人员暂无可预览撤销的岗位
          </p>
          <article
            v-for="row in targetRows"
            :key="row.key"
            class="role-mobile-card"
          >
            <div class="role-mobile-card__head">
              <strong>{{ row.roleName }}</strong>
              <t-tag
                size="small"
                :theme="row.scope === 'global' ? 'primary' : 'default'"
                variant="light"
              >
                {{ row.scopeLabel }}
              </t-tag>
            </div>
            <p class="role-mobile-card__meta">
              归属：{{ row.projectLabel }}
            </p>
            <div class="role-mobile-card__actions">
              <t-button
                size="small"
                variant="outline"
                theme="danger"
                :loading="previewing && selectedTarget?.key === row.key"
                :disabled="busy && selectedTarget?.key !== row.key"
                @click="previewTarget(row)"
              >
                预览撤销影响
              </t-button>
            </div>
          </article>
        </div>
      </section>

      <section
        v-if="selectedTarget"
        class="role-section"
      >
        <div class="section-head">
          <div>
            <h3>影响预览</h3>
            <p>{{ selectedTarget.projectLabel }} · {{ selectedTarget.roleName }}</p>
          </div>
          <t-button
            variant="outline"
            :loading="previewing"
            :disabled="applying"
            @click="previewTarget(selectedTarget)"
          >
            重新预览
          </t-button>
        </div>

        <t-alert
          v-if="previewMessage"
          theme="error"
          :title="previewMessage"
          :close="false"
        />
        <t-alert
          v-if="previewStale && preview"
          theme="warning"
          title="当前影响预览已过期，必须重新预览后才能撤销。"
          :close="false"
        />

        <template v-if="preview">
          <div class="preview-summary">
            <t-tag
              :theme="preview.canApply ? 'success' : 'danger'"
              variant="light"
            >
              {{ preview.canApply ? "校验通过，可撤销" : "当前不可撤销" }}
            </t-tag>
            <span>受影响审批 {{ preview.summary.affectedInstances }} 项</span>
            <span>阻断审批 {{ preview.summary.blockingInstances }} 项</span>
            <span>预览时间 {{ previewTime }}</span>
          </div>

          <div
            v-if="preview.blockingIssues.length"
            class="blocking-list"
          >
            <t-alert
              v-for="(issue, index) in preview.blockingIssues"
              :key="`${issue.code}:${index}`"
              theme="error"
              :title="issue.message"
              :close="false"
            />
          </div>

          <div
            v-if="!isCompact"
            class="jg-table-region jg-table-region--wide"
          >
            <t-table
              row-key="key"
              size="small"
              :columns="impactColumns"
              :data="impactRows"
              empty="未发现当前在途审批影响"
            >
              <template #business="{ row }">
                <div class="impact-business">
                  <span>{{ row.businessTypeLabel }}</span>

                </div>
              </template>
              <template #status="{ row }">
                <div class="impact-status">
                  <t-tag
                    size="small"
                    :theme="row.statusTone"
                    variant="light"
                  >
                    {{ row.statusLabel }}
                  </t-tag>
                  <span>{{ row.reasonLabel }}</span>
                </div>
              </template>
            </t-table>
          </div>
          <div
            v-else
            class="role-mobile-list"
          >
            <p
              v-if="impactRows.length === 0"
              class="role-mobile-empty"
            >
              未发现当前在途审批影响
            </p>
            <article
              v-for="row in impactRows"
              :key="row.key"
              class="role-mobile-card"
            >
              <div class="role-mobile-card__head">
                <strong>{{ row.businessTypeLabel }}</strong>
                <t-tag
                  size="small"
                  :theme="row.statusTone"
                  variant="light"
                >
                  {{ row.statusLabel }}
                </t-tag>
              </div>
              <p class="role-mobile-card__meta">
                项目：{{ row.projectId }} · 当前环节：{{ row.currentNodeName }}
              </p>
              <p class="role-mobile-card__meta">
                待审岗位：{{ row.pendingRoleNames }} · 审批方式：{{ row.modeLabel }}
              </p>
              <p
                v-if="row.reasonLabel"
                class="role-mobile-card__meta"
              >
                说明：{{ row.reasonLabel }}
              </p>
            </article>
          </div>


          <div
            v-if="canConfirmRemoval"
            class="confirmation-panel"
          >
            <t-alert
              theme="warning"
              title="撤销后该岗位权限将立即失效，相关人员的登录凭证会被撤销，后续需重新登录。"
              :close="false"
            />
            <t-form label-align="top">
              <t-form-item label="当前登录密码">
                <t-input
                  v-model="confirmationPassword"
                  type="password"
                  autocomplete="current-password"
                  :disabled="applying"
                  placeholder="请输入当前登录密码"
                />
              </t-form-item>
            </t-form>
            <div class="confirmation-actions">
              <t-button
                theme="danger"
                :loading="applying"
                :disabled="previewing"
                @click="applyRemoval"
              >
                确认撤销该岗位
              </t-button>
            </div>
          </div>
          <t-alert
            v-else-if="!previewStale"
            theme="error"
            title="当前存在阻断项，不能安全撤销，暂不开放密码确认。"
            :close="false"
          />
        </template>
      </section>
    </div>
  </JgSlideDrawer>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../../api/error-message";
import { formatBeijingDateTime } from "../../../lib/date-display";
import JgSlideDrawer from "../../../components/JgSlideDrawer.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { computed, ref, watch } from "vue";
import {
  applyOrganizationRoleRemoval,
  OrganizationApiError,
  fetchOrganizationManagementCapabilities,
  previewOrganizationRoleRemoval,
  type ApplyOrganizationRoleRemovalResult,
  type OrganizationDirectory,
  type OrganizationDirectoryUser,
  type RoleRemovalImpactPreview
} from "../../../api/organization.api";
import {
  buildOrganizationRoleRemovalTargets,
  buildRoleRemovalApplyPayload,
  canConfirmRoleRemoval,
  mergeOrganizationRoleRemovalTargets,
  roleRemovalImpactRows,
  roleRemovalTargetMatchesPreview,
  type OrganizationRoleRemovalTargetRow
} from "../organization.config";

const props = defineProps<{
  visible: boolean;
  user: OrganizationDirectoryUser | null;
  positions: OrganizationDirectory["positions"];
  projects?: OrganizationDirectory["projects"];
  remediationTarget?: OrganizationRoleRemovalTargetRow | null;
}>();

const emit = defineEmits<{
  close: [];
  applied: [result: ApplyOrganizationRoleRemovalResult];
  "busy-change": [busy: boolean];
}>();

const isCompact = useCompactViewport();
const selectedTarget = ref<OrganizationRoleRemovalTargetRow | null>(null);
const preview = ref<RoleRemovalImpactPreview | null>(null);
const previewing = ref(false);
const applying = ref(false);
const previewStale = ref(false);
const previewMessage = ref("");
const confirmationPassword = ref("");

const targetColumns = [
  { colKey: "scopeLabel", title: "范围", width: 104 },
  { colKey: "projectLabel", title: "归属", minWidth: 180 },
  { colKey: "roleName", title: "岗位", minWidth: 140 },
  { colKey: "operation", title: "操作", width: 132, fixed: "right" }
];
const impactColumns = [
  { colKey: "business", title: "受影响业务", minWidth: 180 },
  { colKey: "projectId", title: "项目", minWidth: 128 },
  { colKey: "currentNodeName", title: "当前待办环节", minWidth: 148 },
  { colKey: "pendingRoleNames", title: "待审岗位", minWidth: 148 },
  { colKey: "modeLabel", title: "审批方式", width: 116 },
  { colKey: "status", title: "撤销后状态", minWidth: 190 }
];

const targetRows = computed(() => {
  if (!props.user) return [];
  return mergeOrganizationRoleRemovalTargets(
    buildOrganizationRoleRemovalTargets(props.user, props.positions),
    props.remediationTarget?.userId === props.user.id ? props.remediationTarget : null
  );
});
const projectLookup = computed(() => {
  const byId = new Map<string, { id: string; name: string }>();
  for (const project of props.projects ?? []) {
    byId.set(project.id, { id: project.id, name: project.name });
  }
  for (const project of props.user?.projectPositions ?? []) {
    if (!byId.has(project.projectId)) {
      byId.set(project.projectId, { id: project.projectId, name: project.projectName });
    }
  }
  return [...byId.values()];
});

const impactRows = computed(() =>
  preview.value ? roleRemovalImpactRows(preview.value.impacts, props.positions, projectLookup.value) : []
);
const busy = computed(() => previewing.value || applying.value);
const isDirty = computed(
  () => props.visible && !busy.value && Boolean(selectedTarget.value || preview.value || confirmationPassword.value)
);
const canConfirmRemoval = computed(() =>
  canConfirmRoleRemoval(selectedTarget.value, preview.value, previewStale.value)
);
const previewTime = computed(() => {
  if (!preview.value) return "未读取";
  const date = new Date(preview.value.evaluatedAt);
  return Number.isNaN(date.getTime()) ? "时间未读取" : formatBeijingDateTime(date, { seconds: true });
});

watch(
  busy,
  (value) => {
    emit("busy-change", value);
  },
  { immediate: true }
);

watch(
  () => [props.visible, props.user?.id, props.remediationTarget?.key] as const,
  ([visible], previous) => {
    if (
      !visible ||
      previous?.[1] !== props.user?.id ||
      previous?.[2] !== props.remediationTarget?.key
    ) {
      resetFlow();
    }
  }
);

function resetPassword() {
  confirmationPassword.value = "";
}

function resetFlow() {
  selectedTarget.value = null;
  preview.value = null;
  previewStale.value = false;
  previewMessage.value = "";
  resetPassword();
}

function requestClose() {
  if (busy.value) return;
  resetFlow();
  emit("close");
}

async function previewTarget(target: OrganizationRoleRemovalTargetRow) {
  if (busy.value) return;
  const sameTarget = selectedTarget.value?.key === target.key;
  selectedTarget.value = target;
  previewMessage.value = "";
  previewStale.value = true;
  resetPassword();
  if (!sameTarget) preview.value = null;
  previewing.value = true;
  try {
    const result = await previewOrganizationRoleRemovalWithCapability(target);
    if (selectedTarget.value?.key !== target.key) return;
    if (!roleRemovalTargetMatchesPreview(target, result)) {
      preview.value = null;
      previewMessage.value = "服务端返回的岗位目标与当前选择不一致，请刷新后重试。";
      return;
    }
    preview.value = result;
    previewStale.value = false;
  } catch (error) {
    previewMessage.value = formatUnknownApiError(error, "读取岗位撤销影响失败，请稍后重试。");
  } finally {
    previewing.value = false;
  }
}

async function applyRemoval() {
  if (busy.value || !selectedTarget.value || !preview.value || !canConfirmRemoval.value) return;
  previewMessage.value = "";
  applying.value = true;
  try {
    const payload = buildRoleRemovalApplyPayload(
      selectedTarget.value,
      preview.value,
      confirmationPassword.value
    );
    const result = await applyOrganizationRoleRemovalWithCapability(payload);
    resetPassword();
    emit("applied", result);
  } catch (error) {
    resetPassword();
    if (error instanceof OrganizationApiError && error.status === 409) {
      previewStale.value = true;
    }
    previewMessage.value = formatUnknownApiError(error, "撤销岗位失败，请稍后重试。");
  } finally {
    applying.value = false;
  }
}

async function previewOrganizationRoleRemovalWithCapability(body: Parameters<typeof previewOrganizationRoleRemoval>[0]) {
  const capability = await fetchOrganizationManagementCapabilities();
  const operationAllowed = capability.canManageRoles;
  if (!operationAllowed) throw new Error("当前账号不能执行此组织管理操作");
  return previewOrganizationRoleRemoval(body);
}

async function applyOrganizationRoleRemovalWithCapability(body: Parameters<typeof applyOrganizationRoleRemoval>[0]) {
  const capability = await fetchOrganizationManagementCapabilities();
  const operationAllowed = capability.canManageRoles;
  if (!operationAllowed) throw new Error("当前账号不能执行此组织管理操作");
  return applyOrganizationRoleRemoval(body);
}
</script>

<style scoped>
.role-drawer,
.role-section,
.blocking-list,
.confirmation-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.role-drawer {
  container-name: organization-drawer;
  container-type: inline-size;
  padding: var(--jg-space-lg);
}

.role-section {
  padding-top: var(--jg-space-sm);
}

.section-head,
.preview-summary,
.confirmation-actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-md);
}

.section-head {
  justify-content: space-between;
}

.section-head h3,
.section-head p {
  margin: 0;
}

.section-head h3 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.section-head p,
.impact-business span:last-child,
.impact-status span,
.hash-panel span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.preview-summary {
  flex-wrap: wrap;
  color: var(--jg-color-text-secondary);
}

.impact-business,
.impact-status,
.hash-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.hash-panel {
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.hash-panel code {
  overflow-wrap: anywhere;
  color: var(--jg-color-text-secondary);
}

.confirmation-actions {
  flex-wrap: wrap;
  justify-content: flex-end;
}

.role-mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.role-mobile-empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.role-mobile-card {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}

.role-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.role-mobile-card__head strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.role-mobile-card__meta {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.role-mobile-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  margin-top: var(--jg-space-xs);
}

@container organization-drawer (max-width: 620px) {
  .section-head {
    align-items: flex-start;
    flex-direction: column;
  }
}

@media (max-width: 767px) {
  .role-drawer {
    padding: var(--jg-space-md);
  }
  .section-head {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
