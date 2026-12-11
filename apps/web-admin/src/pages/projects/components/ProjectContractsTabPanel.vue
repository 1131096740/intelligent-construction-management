<template>
  <section
    class="project-contracts-tab"
    aria-label="项目合同与业主主合同"
  >
    <section class="panel project-contracts-tab__bar">
      <div class="project-contracts-tab__intro">
        <h2>本项目合同办理入口</h2>
        <p>所有入口已自动带入当前项目，无需重复选择项目；新签表外与对上合同支持先走审批再盖章归档。</p>
      </div>
      <div class="project-contracts-tab__actions">
        <t-dropdown
          v-if="canManageContracts"
          :options="newContractDropdownOptions"
          trigger="click"
          @click="handleNewContractSelect"
        >
          <t-button
            theme="primary"
            size="small"
          >
            新建合同（送审）
          </t-button>
        </t-dropdown>
        <t-button
          v-if="canManageContracts"
          variant="outline"
          size="small"
          @click="activeQuickPanel = activeQuickPanel === 'outside' ? null : 'outside'"
        >
          表外已签补录
        </t-button>
        <t-button
          v-if="canManageContracts"
          variant="outline"
          size="small"
          @click="activeQuickPanel = activeQuickPanel === 'upward' ? null : 'upward'"
        >
          对上已签补录
        </t-button>
        <JgBusinessRecordLink
          :to="{ path: '/历史合同接管', query: { projectId } }"
          appearance="button-outline"
          size="small"
          label="历史合同接管"
        />
        <JgBusinessRecordLink
          :to="{ path: '/付款工作台', query: { project: projectId } }"
          appearance="button-outline"
          size="small"
          label="发起付款申请"
        />
      </div>
    </section>

    <section
      v-if="activeQuickPanel === 'outside'"
      class="panel"
    >
      <div class="panel-head">
        <h2>表外合同线下已签补录</h2>
        <t-button
          variant="text"
          size="small"
          @click="activeQuickPanel = null"
        >
          收起
        </t-button>
      </div>
      <AffiliateBusinessLedgerPanel
        :project-id="projectId"
        initial-quick-action="contract"
      />
    </section>

    <section
      v-if="activeQuickPanel === 'upward'"
      class="panel"
    >
      <div class="panel-head">
        <h2>对上合同线下已签补录</h2>
        <t-button
          variant="text"
          size="small"
          @click="activeQuickPanel = null"
        >
          收起
        </t-button>
      </div>
      <AffiliateCompanyContractPanel
        :project-id="projectId"
        :auto-open-create="true"
      />
    </section>

    <OwnerContractPanel
      :project-id="projectId"
      :auto-open-create="quickAction === 'owner'"
      @changed="emit('changed')"
    />

    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>本项目新签表外与对上合同审批</h2>
          <p>盖章前直接上传草稿正文发起我方审批，审批通过并归档后自动进入对应台账。</p>
        </div>
        <t-button
          variant="text"
          size="small"
          :loading="loadingApps"
          @click="loadApplications"
        >
          刷新
        </t-button>
      </div>

      <t-alert
        v-if="appsError"
        theme="error"
        :message="appsError"
      />

      <div class="jg-table-region jg-table-region--wide">
        <t-table
          row-key="id"
          size="small"
          table-layout="fixed"
          :columns="appColumns"
          :data="applications"
          :loading="loadingApps"
          empty="本项目暂无新签表外或对上合同审批申请"
        >
          <template #applicationType="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="row.applicationType === 'outside' ? 'primary' : 'warning'"
            >
              {{ row.applicationType === "outside" ? "表外（施工企业与下游）" : "对上（施工企业与我方）" }}
            </t-tag>
          </template>
          <template #applicationCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="external_contract_application"
              :record-id="row.id"
              :label="row.applicationCode"
              mono
            />
          </template>
          <template #partyB="{ row }">
            {{ row.applicationType === "upward" ? (row.companyEntityNameSnapshot || "我方参与公司") : row.counterpartyName }}
          </template>
          <template #amount="{ row }">
            <strong class="jg-money">
              {{ row.amountNature === "fixed" && row.amountCents ? `¥${centsTextToYuanText(row.amountCents)}` : "无固定总价" }}
            </strong>
          </template>
          <template #status="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="statusTheme(row.status)"
            >
              {{ statusLabel(row.status) }}
            </t-tag>
          </template>
          <template #operation="{ row }">
            <div class="project-contracts-tab__row-actions">
              <JgBusinessRecordLink
                :new-tab="true"
                business-type="external_contract_application"
                :record-id="row.id"
                label="查看办理"
              />
              <JgBusinessRecordLink
                v-if="row.applicationType === 'outside' && row.status === 'effective' && row.materializedAffiliateFactId"
                :to="{ path: '/付款工作台', query: { project: projectId, contract: row.materializedAffiliateFactId } }"
                label="发起付款需求"
              />
            </div>
          </template>
        </t-table>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import type { DropdownOption, PrimaryTableCol } from "tdesign-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../../../auth/auth.store";
import {
  listExternalContractApplications,
  type ExternalContractApplicationListItem,
  type ExternalContractApplicationStatus
} from "../../../api/external-contract-application.api";
import { formatUnknownApiError } from "../../../api/error-message";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import { centsTextToYuanText } from "../../../lib/money";
import { openRouteInNewTab } from "../../../lib/new-tab-navigation";
import { canManageContractRecords } from "../../business-readonly-access";
import AffiliateBusinessLedgerPanel from "./AffiliateBusinessLedgerPanel.vue";
import AffiliateCompanyContractPanel from "./AffiliateCompanyContractPanel.vue";
import OwnerContractPanel from "./OwnerContractPanel.vue";

const props = defineProps<{
  projectId: string;
  quickAction?: "owner" | "outside" | "upward" | "";
}>();

const emit = defineEmits<{
  changed: [];
}>();

const router = useRouter();
const auth = useAuthStore();
const canManageContracts = computed(() =>
  canManageContractRecords(auth.user?.roleKeys ?? [])
);

const applications = ref<ExternalContractApplicationListItem[]>([]);
const loadingApps = ref(false);
const appsError = ref("");
const activeQuickPanel = ref<"outside" | "upward" | null>(
  props.quickAction === "outside" || props.quickAction === "upward" ? props.quickAction : null
);

const newContractDropdownOptions: DropdownOption[] = [
  { content: "表内合同（我方与下游）", value: "inside" },
  { content: "表外合同（施工企业与下游）", value: "outside" },
  { content: "对上合同（施工企业与我方公司）", value: "upward" }
];

const appColumns: PrimaryTableCol[] = [
  { colKey: "applicationType", title: "合同分类", width: 176 },
  { colKey: "applicationCode", title: "申请编号", width: 150 },
  { colKey: "contractName", title: "合同名称", minWidth: 180, ellipsis: true },
  { colKey: "affiliateNameSnapshot", title: "甲方（施工企业）", minWidth: 150, ellipsis: true },
  { colKey: "partyB", title: "乙方", minWidth: 150, ellipsis: true },
  { colKey: "amount", title: "金额", width: 144, align: "right" },
  { colKey: "status", title: "审批与归档状态", width: 132 },
  { colKey: "operation", title: "操作", width: 180, fixed: "right" }
];

function handleNewContractSelect(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "inside") {
    openRouteInNewTab(router, { path: "/合同工作台/新建", query: { projectId: props.projectId } });
  } else if (value === "outside" || value === "upward") {
    openRouteInNewTab(router, {
      path: "/合同工作台/表外对上新建",
      query: { type: value, projectId: props.projectId }
    });
  }
}

function statusLabel(status: ExternalContractApplicationStatus): string {
  const map: Record<ExternalContractApplicationStatus, string> = {
    draft: "草稿",
    in_approval: "审批中",
    returned_for_revision: "退回待修改",
    approved_pending_seal: "已批待用印",
    seal_approved_pending_archive: "待传双签件",
    pending_archive_confirm: "待主管确认归档",
    effective: "已归档生效",
    rejected: "已驳回",
    abandoned: "已作废"
  };
  return map[status] ?? status;
}

function statusTheme(status: ExternalContractApplicationStatus): "default" | "primary" | "warning" | "danger" | "success" {
  if (status === "effective") return "success";
  if (status === "in_approval") return "primary";
  if (status === "rejected") return "danger";
  if (status === "draft" || status === "abandoned") return "default";
  return "warning";
}

async function loadApplications() {
  if (!props.projectId) return;
  loadingApps.value = true;
  appsError.value = "";
  try {
    applications.value = await listExternalContractApplications({ projectId: props.projectId });
  } catch (error) {
    appsError.value = formatUnknownApiError(error, "读取项目表外与对上合同申请失败");
  } finally {
    loadingApps.value = false;
  }
}

watch(
  () => props.projectId,
  () => {
    void loadApplications();
  }
);

watch(
  () => props.quickAction,
  (next) => {
    if (next === "outside" || next === "upward") {
      activeQuickPanel.value = next;
    }
  }
);

onMounted(() => {
  void loadApplications();
});
</script>

<style scoped>
.project-contracts-tab {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.project-contracts-tab__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.project-contracts-tab__intro h2,
.project-contracts-tab__intro p {
  margin: 0;
}

.project-contracts-tab__intro p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.project-contracts-tab__actions,
.project-contracts-tab__row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
</style>
