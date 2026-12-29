<template>
  <section
    class="contract-special-review"
    aria-label="合同专项核对工作区"
  >
    <t-card
      :bordered="true"
      class="special-review-card"
    >
      <div class="special-review-selector">
        <label class="special-review-selector__field">
          <span class="special-review-selector__label">所属项目</span>
          <t-select
            v-model="selectedProjectId"
            :options="projectOptions"
            filterable
            clearable
            :loading="projectsLoading"
            placeholder="请选择要开展专项核对的项目"
            aria-label="选择专项核对所属项目"
            @change="handleProjectChange"
          />
        </label>
        <p class="special-review-selector__hint">
          本页承接疑似重复合同履约复核与历史口径只读预检，不影响正式合同台账口径。
        </p>
      </div>
      <t-alert
        v-if="projectsError"
        class="special-review-alert"
        theme="error"
        :message="projectsError"
      />
    </t-card>

    <section
      v-if="!canReadEconomicReview && !canRunHistoryPreflight"
      class="jg-ledger-card special-review-empty"
    >
      <JgResultState
        empty-title="当前岗位暂无合同专项核对权限"
        empty-description="疑似重复合同复核与历史口径预检面向合同、预算、财务及项目管理岗位开放。"
        :empty-actions="[{ label: '返回合同工作台', to: '/合同工作台', primary: true }]"
      />
    </section>

    <section
      v-else-if="!selectedProjectId"
      class="jg-ledger-card special-review-empty"
    >
      <JgResultState
        empty-title="请先选择所属项目"
        empty-description="选择具体项目后，即可查看和办理该项目的疑似重复合同履约复核及历史口径只读预检。"
      />
    </section>

    <template v-else>
      <t-card
        v-if="canReadEconomicReview"
        :bordered="true"
        class="special-review-card"
        aria-label="疑似重复合同与履约复核"
      >
        <ContractEconomicReviewPanel
          :project-id="selectedProjectId"
          :focus-review-id="focusReviewId"
          @changed="handleReviewChanged"
        />
      </t-card>

      <t-card
        v-if="canRunHistoryPreflight"
        :bordered="true"
        class="special-review-card"
        aria-label="历史口径只读预检"
      >
        <div class="preflight-header">
          <div class="preflight-header__copy">
            <h2>历史口径只读预检</h2>
            <p>仅对当前项目的历史经营事实与文书口径做只读核查，不会修改任何正式台账或历史数据。</p>
          </div>
          <t-button
            variant="outline"
            size="medium"
            :loading="checkingPreflight"
            data-testid="special-review-preflight-btn"
            @click="inspectHistory"
          >
            运行历史口径只读预检
          </t-button>
        </div>

        <t-alert
          v-if="preflightError"
          class="special-review-alert"
          theme="error"
          :message="preflightError"
        />

        <div
          v-if="preflight"
          class="preflight-result"
          data-testid="special-review-preflight-result"
        >
          <p class="preflight-result__notice">
            {{ preflight.notice }}
          </p>
          <p class="preflight-result__summary">
            已检经营事实 {{ preflight.checkedFacts }} 条；尚未形成经营事实的正式来源 {{ preflight.unprojectedFormalSources }} 条；缺相对方档案 {{ preflight.unclassifiedExternalDocuments }} 份；待专业复核 {{ preflight.pendingEconomicReviews }} 项。
          </p>
          <div
            v-if="preflight.differences.length"
            class="preflight-diff-list"
          >
            <article
              v-for="(item, index) in preflight.differences"
              :key="`${item.reference}-${index}`"
              class="preflight-diff-item"
            >
              <div class="preflight-diff-item__head">
                <strong>{{ item.relationship }} · {{ item.reference }}</strong>
                <JgStatusTag
                  :label="item.status"
                  tone="warning"
                  size="small"
                />
              </div>
              <p class="preflight-diff-item__meta">
                原金额 {{ formatPreflightAmount(item.beforeAmountYuan, item.beforeAmountCents) }}；候选口径 {{ formatPreflightAmount(item.afterAmountYuan, item.afterAmountCents) }}。{{ item.reason }}
              </p>
            </article>
          </div>
          <p
            v-else
            class="preflight-result__empty"
          >
            当前项目未发现需要人工核对的历史口径差异项。
          </p>
        </div>
      </t-card>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  fetchContractClassificationPreflight
} from "../../../api/contract-relationship-ledger.api";
import { fetchProjects } from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { useAuthStore } from "../../../auth/auth.store";
import ContractEconomicReviewPanel from "../../../components/ContractEconomicReviewPanel.vue";
import JgResultState from "../../../components/JgResultState.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { centsTextToYuanText, formatYuanDisplay } from "../../../lib/money";
import { readSingleRouteQuery } from "../../../lib/new-tab-navigation";

const ECONOMIC_REVIEW_READ_ROLE_KEYS = new Set<string>([
  "contract_staff",
  "contract_director",
  "budget_staff",
  "budget_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "project_manager",
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);

const HISTORY_PREFLIGHT_ROLE_KEYS = new Set<string>([
  "contract_director",
  "budget_director",
  "finance_director",
  "project_manager",
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const roleKeys = computed(() => [
  ...(auth.user?.roleKeys ?? []),
  ...(auth.user?.globalRoleKeys ?? [])
]);
const canReadEconomicReview = computed(() =>
  roleKeys.value.some((role) => ECONOMIC_REVIEW_READ_ROLE_KEYS.has(role))
);
const canRunHistoryPreflight = computed(() =>
  roleKeys.value.some((role) => HISTORY_PREFLIGHT_ROLE_KEYS.has(role))
);

const selectedProjectId = ref(
  readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project")
);
const focusReviewId = computed(() => readSingleRouteQuery(route.query, "reviewId"));

const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const projectsLoading = ref(false);
const projectsError = ref("");

const preflight = ref<Awaited<ReturnType<typeof fetchContractClassificationPreflight>> | null>(null);
const checkingPreflight = ref(false);
const preflightError = ref("");
let inspectionSeq = 0;
let alive = true;

function formatPreflightAmount(yuan: string | null | undefined, cents: string | null | undefined): string {
  if (yuan !== null && yuan !== undefined && yuan.trim() !== "") {
    return `${formatYuanDisplay(yuan, { currencyPrefix: "" })} 元`;
  }
  if (cents === null || cents === undefined || cents.trim() === "") {
    return "未定/待确认金额";
  }
  return `${centsTextToYuanText(cents)} 元`;
}

async function inspectHistory() {
  if (!selectedProjectId.value || !canRunHistoryPreflight.value) return;
  const current = ++inspectionSeq;
  checkingPreflight.value = true;
  preflightError.value = "";
  try {
    const result = await fetchContractClassificationPreflight(selectedProjectId.value);
    if (alive && current === inspectionSeq) {
      preflight.value = result;
    }
  } catch (cause) {
    if (alive && current === inspectionSeq) {
      preflightError.value = formatUnknownApiError(cause, "历史口径只读预检失败，请稍后重试");
    }
  } finally {
    if (alive && current === inspectionSeq) {
      checkingPreflight.value = false;
    }
  }
}

function handleProjectChange() {
  inspectionSeq += 1;
  checkingPreflight.value = false;
  preflight.value = null;
  preflightError.value = "";
  const nextQuery: Record<string, string> = {};
  if (selectedProjectId.value) {
    nextQuery.projectId = selectedProjectId.value;
  }
  void router.replace({ path: "/合同工作台/专项核对", query: nextQuery });
}

function handleReviewChanged() {
  if (preflight.value) {
    preflight.value = null;
  }
}

async function loadProjects() {
  projectsLoading.value = true;
  projectsError.value = "";
  try {
    const projects = await fetchProjects();
    if (!alive) return;
    projectOptions.value = projects.map((project) => ({
      label: project.code ? `${project.code} · ${project.name}` : project.name,
      value: project.id
    }));
    if (
      selectedProjectId.value &&
      !projectOptions.value.some((option) => option.value === selectedProjectId.value)
    ) {
      projectOptions.value = [
        { label: `当前项目 (${selectedProjectId.value})`, value: selectedProjectId.value },
        ...projectOptions.value
      ];
    } else if (!selectedProjectId.value && projectOptions.value.length === 1) {
      selectedProjectId.value = projectOptions.value[0].value;
      handleProjectChange();
    }
  } catch (cause) {
    if (!alive) return;
    projectsError.value = formatUnknownApiError(cause, "读取授权项目列表失败，请刷新重试");
  } finally {
    if (alive) {
      projectsLoading.value = false;
    }
  }
}

watch(
  () => [route.query.projectId, route.query.project] as const,
  () => {
    const nextProject =
      readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project");
    if (nextProject && nextProject !== selectedProjectId.value) {
      selectedProjectId.value = nextProject;
      inspectionSeq += 1;
      checkingPreflight.value = false;
      preflight.value = null;
      preflightError.value = "";
    }
  }
);

onMounted(() => {
  if (!canReadEconomicReview.value && !canRunHistoryPreflight.value) return;
  void loadProjects();
});

onBeforeUnmount(() => {
  alive = false;
  inspectionSeq += 1;
});
</script>

<style scoped>
.contract-special-review {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.special-review-card {
  border-color: var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.special-review-selector {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.special-review-selector__field {
  flex: 1 1 320px;
  max-width: 480px;
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.special-review-selector__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.special-review-selector__hint {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.special-review-alert {
  margin-top: var(--jg-space-sm);
}

.special-review-empty {
  padding: var(--jg-space-lg);
}

.preflight-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.preflight-header__copy h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.preflight-header__copy p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.preflight-result {
  display: grid;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.preflight-result__notice,
.preflight-result__summary,
.preflight-result__empty {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.preflight-diff-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.preflight-diff-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.preflight-diff-item__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.preflight-diff-item__meta {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}
</style>
