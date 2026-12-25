<template>
  <section class="close-profit-panel">
    <div class="panel-head">
      <div>
        <h2>项目收口与盈亏</h2>
        <p>七阶段逐项确认；金额、公司分配和历史记录均以同一截止时间的经营汇总数据为准。</p>
        <p>工程完工后仍可继续办理结算、付款和查询历史，不等同停用项目或资金结清。</p>
      </div>
      <span v-if="workbench?.projection" class="snapshot-time">
        数据读取于 {{ formatDateTime(workbench.projection.readAt) }}
      </span>
    </div>

    <t-alert v-if="error" theme="error" title="项目收口数据读取失败" :message="error" />
    <div v-else-if="loading" class="loading-state">正在加载项目收口与盈亏</div>
    <template v-else-if="workbench">
      <t-alert
        v-if="workbench.writeBlockedReason"
        theme="warning"
        title="当前收口操作已暂停"
        :message="workbench.writeBlockedReason"
      />
      <div v-if="workbench.projection" class="profit-summary">
        <article v-for="item in profitSummary" :key="item.label">
          <span>{{ item.label }}</span>
          <strong>{{ item.value }}</strong>
        </article>
      </div>

      <details v-if="workbench.projection" class="projection-drilldown">
        <summary>查看经营数据汇总明细</summary>
        <p>以下金额与本页确认共用同一截止时间的汇总数据，不另行计算。</p>
        <dl>
          <div v-for="item in projectionFactItems" :key="item.label">
            <dt>{{ item.label }}</dt>
            <dd>{{ item.value }}</dd>
          </div>
        </dl>
      </details>

      <t-alert
        v-if="workbench.projection && !workbench.projection.view.integrity.moneyComplete"
        theme="warning"
        title="经营金额仍不完整"
        :message="workbench.projection.view.integrity.notices.join('；') || '请先补齐经营记录后再确认最终盈亏。'"
      />

      <t-alert
        v-if="needsReconfirmation"
        theme="warning"
        title="需要重新确认"
        message="后续真实经营记录已影响此前确认，请按受影响阶段重新核对并确认；历史版本仍完整保留。"
      />

      <section v-if="(workbench.impacts ?? []).length" class="history-impact-section">
        <h3>历史影响</h3>
        <ul>
          <li v-for="impact in workbench.impacts" :key="impact.id">
            <strong>{{ impact.reason }}</strong>
            <span>影响阶段：{{ impact.affectedStageKeys.map(stageLabel).join("、") }}</span>
            <span>{{ formatDateTime(impact.occurredAt) }}</span>
          </li>
        </ul>
      </section>

      <BusinessEntryForm
        v-model="basisEntryPayload"
        :definition="PROJECT_CLOSE_BASIS_ENTRY_DEFINITION"
      />

      <ol class="stage-list">
        <li
          v-for="(stage, index) in workbench.stages"
          :key="stage.key"
          class="stage-card"
          :class="`status-${stage.status}`"
        >
          <div class="stage-index">{{ index + 1 }}</div>
          <div class="stage-content">
            <div class="stage-title">
              <div>
                <h3>{{ stage.label }}</h3>
                <p>{{ stage.responsibility }}</p>
              </div>
              <span class="stage-status">{{ stageStatusLabel(stage.status) }}</span>
            </div>
            <p v-if="stage.blockedReason" class="stage-note">{{ stage.blockedReason }}</p>
            <p v-if="stage.currentVersion" class="stage-note">
              第 {{ stage.currentVersion.revision }} 版 ·
              {{ formatDateTime(stage.currentVersion.confirmedAt) }}
            </p>
            <div v-if="stage.availableActions.length" class="stage-actions">
              <t-button
                v-for="action in stage.availableActions.filter((item) => item !== 'create_temporary_distribution')"
                :key="action"
                :disabled="busyAction !== ''"
                @click="openActionConfirm(stage.key, action)"
              >
                {{ actionLabel(action) }}
              </t-button>
            </div>
          </div>
        </li>
      </ol>

      <section class="professional-proof-section">
        <h3>双专业确认</h3>
        <p v-if="workbench.downstreamCostAttestations.length === 0">尚无合同与财务专业确认。</p>
        <ul v-else>
          <li v-for="proof in workbench.downstreamCostAttestations" :key="proof.id">
            <strong>{{ proof.specialty === "contract" ? "合同专业" : "财务专业" }}</strong>
            <span>第 {{ proof.revision }} 版 · {{ formatDateTime(proof.attestedAt) }}</span>
            <span>确认主体已留存于审计记录</span>
            <span>依据：{{ basisText(proof.basisSnapshot) }}</span>
          </li>
        </ul>
      </section>

      <div v-if="latestFinalProfitSubmission" class="submitted-decision">
        <strong>待高管确认：最终盈亏第 {{ latestFinalProfitSubmission.revision }} 版</strong>
        <span>财务已于 {{ formatDateTime(latestFinalProfitSubmission.submittedAt) }} 提交；高管只能确认本次提交内容。</span>
        <div v-if="latestFinalProfitSubmission.canWithdraw" class="stage-actions">
          <t-button
            size="small"
            theme="warning"
            variant="outline"
            :disabled="busyAction !== ''"
            @click="openWithdrawSubmissionDialog(latestFinalProfitSubmission)"
          >
            撤回至草稿
          </t-button>
        </div>
      </div>

      <section
        v-if="canCreateTemporaryDistribution || (workbench.temporaryDistributions ?? []).length"
        class="distribution-section"
      >
        <div class="panel-head">
          <div>
            <h3>暂分利润</h3>
            <p>最终盈亏确认前的提前收回单独登记，不自动等于公司的最终份额。</p>
          </div>
          <strong v-if="workbench.projection">当前可分配：{{ formatCents(workbench.projection.view.distribution.currentDistributableProfitCents) }}</strong>
        </div>
        <div v-if="canCreateTemporaryDistribution" class="temporary-distribution-editor">
          <BusinessEntryForm
            v-model="temporaryDistributionEntryPayload"
            :definition="PROJECT_TEMPORARY_PROFIT_DISTRIBUTION_ENTRY_DEFINITION"
            :options-by-field="distributionEntryOptions"
          />
          <t-button
            :disabled="busyAction !== ''"
            @click="openTemporaryDistributionConfirm"
          >
            登记暂分利润
          </t-button>
        </div>
        <div v-if="(workbench.temporaryDistributions ?? []).length" class="distribution-table-wrap jg-workspace-scroll">
          <t-table
            row-key="id"
            :columns="temporaryDistributionColumns"
            :data="workbench.temporaryDistributions ?? []"
          >
            <template #amountCents="{ row }">{{ formatCents(row.amountCents) }}</template>
            <template #createdAt="{ row }">{{ formatDateTime(row.createdAt) }}</template>
          </t-table>
        </div>
      </section>

      <section class="close-history-section">
        <h3>收口历史版本</h3>
        <div class="history-grid">
          <article>
            <h4>阶段确认</h4>
            <ul>
              <li v-for="version in workbench.history.stageVersions" :key="version.id">
                <strong>{{ stageLabel(version.stageKey) }} · 第 {{ version.revision }} 版</strong>
                <span>{{ formatDateTime(version.confirmedAt) }} · 确认主体已留存于审计记录</span>
                <span>依据：{{ basisText(version.basisSnapshot) }}</span>
              </li>
            </ul>
          </article>
          <article>
            <h4>最终盈亏确认</h4>
            <ul>
              <li v-for="confirmation in workbench.history.profitConfirmations" :key="confirmation.id">
                <strong>第 {{ confirmation.revision }} 版 · {{ formatCents(confirmation.finalProfitCents) }}</strong>
                <span>{{ formatDateTime(confirmation.confirmedAt) }} · 确认主体已留存于审计记录</span>
                <span>依据：{{ basisText(confirmation.basisSnapshot) }}</span>
              </li>
            </ul>
          </article>
          <article>
            <h4>历史公司分配</h4>
            <ul>
              <li v-for="distribution in workbench.history.distributions" :key="distribution.id">
                <strong>第 {{ distribution.revision }} 版 · {{ formatCents(distribution.totalProfitCents) }}</strong>
                <span>{{ formatDateTime(distribution.confirmedAt) }} · {{ distribution.lines.length }} 家公司</span>
                <span>{{ distribution.lines.map((line) => `${line.companyName} ${formatCents(line.finalShareCents)}`).join("；") }}</span>
              </li>
            </ul>
          </article>
        </div>
      </section>

      <section
        v-if="canSubmitDistribution || canConfirmDistribution || visibleDistribution"
        class="distribution-section"
      >
        <div class="panel-head">
          <div>
            <h3>公司盈亏分配</h3>
            <p>填写每家公司的最终应分利润或应承担亏损；亏损请填写负数。</p>
          </div>
          <strong v-if="workbench.currentProfitConfirmation">
            最终盈亏：{{ formatCents(workbench.currentProfitConfirmation.finalProfitCents) }}
          </strong>
        </div>
        <div v-if="canSubmitDistribution" class="distribution-editor">
          <BusinessEntryGrid
            ref="distributionGridRef"
            v-model="distributionEntryRows"
            :definition="PROJECT_PROFIT_DISTRIBUTION_ENTRY_DEFINITION"
            :options-by-field="distributionEntryOptions"
            @live-edit="distributionLiveEdit = $event"
          />
          <p>当前填写合计：{{ distributionTotalText }}</p>
        </div>
        <div v-if="latestDistributionSubmission" class="submitted-decision">
          <strong>待高管确认：公司分配第 {{ latestDistributionSubmission.revision }} 版</strong>
          <span>财务已于 {{ formatDateTime(latestDistributionSubmission.submittedAt) }} 提交；高管只能确认本次提交内容。</span>
          <div v-if="latestDistributionSubmission.canWithdraw" class="stage-actions">
            <t-button
              size="small"
              theme="warning"
              variant="outline"
              :disabled="busyAction !== ''"
              @click="openWithdrawSubmissionDialog(latestDistributionSubmission)"
            >
              撤回至草稿
            </t-button>
          </div>
        </div>
        <div
          v-if="visibleDistribution && isMobile"
          class="distribution-mobile-cards"
          aria-label="公司利润分配明细"
        >
          <article
            v-for="row in visibleDistribution.lines"
            :key="row.id"
            class="distribution-mobile-card"
          >
            <header class="distribution-mobile-card__head">
              <strong>{{ row.companyName }}</strong>
              <t-tag
                size="small"
                variant="light"
                :theme="row.profitAuthorizationId ? 'success' : 'default'"
              >
                {{ row.profitAuthorizationId ? "已生成授权" : "无需生成" }}
              </t-tag>
            </header>
            <dl class="distribution-mobile-card__facts">
              <div><dt>最终分配</dt><dd class="jg-money">{{ formatCents(row.finalShareCents) }}</dd></div>
              <div><dt>此前暂分</dt><dd class="jg-money">{{ formatCents(row.temporaryDistributedCents) }}</dd></div>
              <div><dt>现有资金完成</dt><dd class="jg-money">{{ formatCents(row.existingFundsAppliedCents) }}</dd></div>
              <div><dt>已确认转移</dt><dd class="jg-money">{{ formatCents(row.actualTransferCents) }}</dd></div>
              <div><dt>最终公司差额</dt><dd class="jg-money">{{ companyDifferenceText(row) }}</dd></div>
              <div><dt>应补分</dt><dd class="jg-money">{{ formatCents(row.toReceiveCents) }}</dd></div>
              <div><dt>应退回</dt><dd class="jg-money">{{ formatCents(row.toReturnCents) }}</dd></div>
              <div><dt>追加承担</dt><dd class="jg-money">{{ formatCents(row.additionalBearingCents) }}</dd></div>
            </dl>
          </article>
        </div>
        <div
          v-else-if="visibleDistribution"
          class="distribution-table-wrap jg-workspace-scroll"
        >
          <t-table
            row-key="id"
            :columns="distributionColumns"
            :data="visibleDistribution.lines"
          >
            <template #finalShareCents="{ row }">{{ formatCents(row.finalShareCents) }}</template>
            <template #temporaryDistributedCents="{ row }">{{ formatCents(row.temporaryDistributedCents) }}</template>
            <template #existingFundsAppliedCents="{ row }">{{ formatCents(row.existingFundsAppliedCents) }}</template>
            <template #actualTransferCents="{ row }">{{ formatCents(row.actualTransferCents) }}</template>
            <template #difference="{ row }">{{ companyDifferenceText(row) }}</template>
            <template #toReceiveCents="{ row }">{{ formatCents(row.toReceiveCents) }}</template>
            <template #toReturnCents="{ row }">{{ formatCents(row.toReturnCents) }}</template>
            <template #additionalBearingCents="{ row }">{{ formatCents(row.additionalBearingCents) }}</template>
            <template #authorization="{ row }">{{ row.profitAuthorizationId ? "已生成" : "无需生成" }}</template>
          </t-table>
        </div>
      </section>

      <t-alert
        v-if="message"
        :theme="messageTone === 'success' ? 'success' : 'error'"
        :title="messageTone === 'success' ? '操作已完成' : '操作未完成'"
        :message="message"
      />
    </template>

    <SensitiveActionDialog
      :model-value="pendingCloseAction !== null"
      :title="pendingCloseDialogTitle"
      :description="pendingCloseDialogDescription"
      :facts="pendingCloseDialogFacts"
      :confirm-text="pendingCloseConfirmText"
      confirm-theme="primary"
      require-password
      :loading="busyAction !== ''"
      :error="confirmDialogError"
      @update:model-value="(visible) => { if (!visible) closeActionConfirm(); }"
      @cancel="closeActionConfirm"
      @confirm="confirmPendingCloseAction"
    />

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      :title="withdrawTarget?.decisionKind === 'distribution' ? '撤回公司盈亏分配提交' : '撤回最终盈亏确认提交'"
      :facts="withdrawDialogFacts"
      extra-hint="撤回后高管将无法再确认该提交版本，原填报依据与分配方案将回填至草稿表单，您可修改后重新提交或放弃本次编辑。"
      :loading="busyAction === 'withdraw'"
      :error="withdrawDialogError"
      confirm-text="确认撤回"
      cancel-text="继续等待确认"
      @confirm="handleWithdrawSubmissionConfirm"
    />
  </section>
</template>

<script setup lang="ts">
import type { BusinessEntryDraftPayload } from "@jiangkong/shared-domain";
import { computed, nextTick, ref, watch } from "vue";
import { useMobileViewport } from "../../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../../lib/date-display";

import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../../components/ApprovalWithdrawDialog.vue";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import BusinessEntryGrid from "../../../components/BusinessEntryGrid.vue";
import {
  normalizeLivePreviewDecimalText,
  type JgBusinessGridLiveEdit
} from "../../../components/jg-business-grid.config";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../../components/sensitive-action-dialog.config";
import { useAuthStore } from "../../../auth/auth.store";
import {
  attestProjectDownstreamContractCost,
  attestProjectDownstreamFinanceCost,
  completeProjectCloseStage,
  confirmProjectFinalProfit,
  confirmProjectProfitDistribution,
  submitProjectFinalProfit,
  submitProjectProfitDistribution,
  postTemporaryProfitDistribution,
  fetchProjectCloseProfitWorkbench,
  withdrawProjectCloseSubmission,
  type ProjectCloseAction,
  type ProjectCloseDecisionSubmissionReadModel,
  type ProjectCloseDistributionLineReadModel,
  type ProjectCloseProfitWorkbenchReadModel,
  type ProjectCloseStageStatus
} from "../../../api/project-close-profit.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  centsTextToYuanText,
  signedYuanTextToCentsText,
  yuanTextToCentsText
} from "../../../lib/money";
import {
  PROJECT_CLOSE_BASIS_ENTRY_DEFINITION,
  PROJECT_PROFIT_DISTRIBUTION_ENTRY_DEFINITION,
  PROJECT_TEMPORARY_PROFIT_DISTRIBUTION_ENTRY_DEFINITION
} from "./project-close-entry-definitions";

const props = defineProps<{
  projectId: string;
  workbench: ProjectCloseProfitWorkbenchReadModel | null;
  loading: boolean;
  error: string;
}>();

const emit = defineEmits<{ updated: [] }>();
const auth = useAuthStore();
const isMobile = useMobileViewport();
const basisSummary = ref("");
const busyAction = ref("");
const message = ref("");
const messageTone = ref<"success" | "danger">("success");
const distributionYuanByParticipant = ref<Record<string, string>>({});
const temporaryParticipantId = ref("");
const temporaryDistributionYuan = ref("");
type PendingCloseConfirmation =
  | { kind: "stage"; stageKey: string; action: ProjectCloseAction }
  | { kind: "temporary_distribution" };
const pendingCloseAction = ref<PendingCloseConfirmation | null>(null);
const confirmDialogError = ref("");
const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<ProjectCloseDecisionSubmissionReadModel | null>(null);
const withdrawDialogError = ref("");

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const target = withdrawTarget.value;
  if (!target) return [];
  return [
    {
      label: "提交类型",
      value: target.decisionKind === "distribution" ? "公司盈亏分配" : "最终盈亏确认",
      emphasis: true
    },
    { label: "版本号", value: `第 ${target.revision} 版` },
    { label: "提交时间", value: formatDateTime(target.submittedAt) }
  ];
});

function openWithdrawSubmissionDialog(submission: ProjectCloseDecisionSubmissionReadModel) {
  if (!submission.canWithdraw || busyAction.value) return;
  withdrawTarget.value = submission;
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawProjectCloseSubmissionWithCapability(
  projectId: string,
  submissionId: string,
  reason: string
) {
  const capability = await fetchProjectCloseProfitWorkbench(projectId);
  const matchedSubmission = [
    capability.currentDecisionSubmissions?.finalProfit,
    capability.currentDecisionSubmissions?.distribution,
    ...(capability.history.decisionSubmissions ?? [])
  ].find((item) => item?.id === submissionId);
  const operationAllowed = Boolean(matchedSubmission?.canWithdraw);
  if (!operationAllowed) throw new Error("当前用户不能撤回项目收口与分润提交单");
  return withdrawProjectCloseSubmission(projectId, submissionId, reason);
}

async function handleWithdrawSubmissionConfirm(reason: string) {
  const target = withdrawTarget.value;
  if (!target || busyAction.value) return;
  busyAction.value = "withdraw";
  withdrawDialogError.value = "";
  message.value = "";
  try {
    await withdrawProjectCloseSubmissionWithCapability(props.projectId, target.id, reason);
    const prevSummary =
      target.basisSnapshot &&
      typeof target.basisSnapshot === "object" &&
      typeof (target.basisSnapshot as { summary?: unknown }).summary === "string"
        ? (target.basisSnapshot as { summary: string }).summary
        : "";
    if (prevSummary) basisSummary.value = prevSummary;
    if (target.decisionKind === "distribution" && Array.isArray(target.proposalSnapshot.lines)) {
      const restored: Record<string, string> = { ...distributionYuanByParticipant.value };
      for (const line of target.proposalSnapshot.lines) {
        restored[line.projectParticipatingCompanyId] = centsTextToYuanText(line.finalShareCents).replaceAll(",", "");
      }
      distributionYuanByParticipant.value = restored;
    }
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    messageTone.value = "success";
    message.value = "提交单已撤回至草稿，原内容已回填，可修改后重新提交";
    emit("updated");
  } catch (error) {
    withdrawDialogError.value = formatUnknownApiError(error, "撤回项目收口与分润提交单失败");
  } finally {
    busyAction.value = "";
  }
}

const basisEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: PROJECT_CLOSE_BASIS_ENTRY_DEFINITION.key,
    definitionVersion: PROJECT_CLOSE_BASIS_ENTRY_DEFINITION.version,
    values: { basisSummary: basisSummary.value }
  }),
  set: (payload) => {
    basisSummary.value = typeof payload.values.basisSummary === "string"
      ? payload.values.basisSummary
      : "";
  }
});

watch(
  () => props.workbench?.participatingCompanies,
  (companies) => {
    distributionYuanByParticipant.value = Object.fromEntries(
      (companies ?? []).map((company) => [
        company.id,
        distributionYuanByParticipant.value[company.id] ?? ""
      ])
    );
  },
  { immediate: true }
);

const profitSummary = computed(() => {
  const projection = props.workbench?.projection?.view;
  return [
    { label: "当前经营盈亏", value: formatCents(projection?.profitAndLoss.currentOperatingProfitCents) },
    { label: "预计待清算费用", value: formatCents(projection?.profitAndLoss.estimatedClearingExpenseCents) },
    { label: "当前预计盈亏", value: formatCents(projection?.profitAndLoss.currentEstimatedProfitCents) },
    {
      label: "最终确认盈亏",
      value: props.workbench?.currentProfitConfirmation
        ? formatCents(props.workbench.currentProfitConfirmation.finalProfitCents)
        : "待确认"
    },
    { label: "现金侧上限", value: formatCents(projection?.distribution.cashCeilingCents) },
    { label: "利润侧上限", value: formatCents(projection?.distribution.projectedProfitCeilingCents) },
    { label: "当前可分配", value: formatCents(projection?.distribution.currentDistributableProfitCents) }
  ];
});

const projectionFactItems = computed(() => {
  const projection = props.workbench?.projection;
  return [
    { label: "汇总截止时间", value: projection ? formatDateTime(projection.cutoffAt) : "—" },
    { label: "完整性", value: projection?.view.integrity.statusLabel ?? "—" },
    { label: "已确认收入", value: formatCents(projection?.view.operating.confirmedIncomeCents) },
    { label: "营业外收入", value: formatCents(projection?.view.operating.nonOperatingIncomeCents ?? "0") },
    { label: "已确认成本", value: formatCents(projection?.view.operating.confirmedCostCents) },
    { label: "可用现金起点", value: formatCents(projection?.view.actualFunds?.nonNegativeUsableCashStartCents ?? "0") },
    { label: "下游应付扣减", value: formatCents(projection?.view.operating?.payableCents) },
    { label: "预计待清算费用", value: formatCents(projection?.view.profitAndLoss.estimatedClearingExpenseCents) },
    { label: "必要费用准备", value: formatCents(projection?.view.restrictions?.necessaryExpenseReserveCents ?? "0") },
    { label: "一般争议资金", value: formatCents(projection?.view.restrictions?.projectDisputedFundsCents ?? "0") },
    { label: "施工企业冻结资金", value: formatCents(projection?.view.restrictions?.constructionEnterpriseFrozenFundsCents ?? "0") },
    { label: "待核对未覆盖差额", value: formatCents(projection?.view.restrictions?.openUncoveredReconciliationCents) },
    { label: "公司为项目垫资", value: formatCents(projection?.view.actualFunds?.companyAdvanceForProjectCents ?? "0") },
    { label: "已暂分利润", value: formatCents(projection?.view.restrictions?.temporaryProfitDistributionCents ?? "0") }
  ];
});

const canConfirmDistribution = computed(() =>
  props.workbench?.stages.some((stage) =>
    stage.availableActions.includes("confirm_distribution")) ?? false
);

const canSubmitDistribution = computed(() =>
  props.workbench?.stages.some((stage) =>
    stage.availableActions.includes("submit_distribution")) ?? false
);

const latestFinalProfitSubmission = computed(() => {
  if (props.workbench?.currentDecisionSubmissions) {
    return props.workbench.currentDecisionSubmissions.finalProfit;
  }
  return latestSubmission("final_profit");
});

const latestDistributionSubmission = computed(() => {
  if (props.workbench?.currentDecisionSubmissions) {
    return props.workbench.currentDecisionSubmissions.distribution;
  }
  return latestSubmission("distribution");
});

const visibleDistribution = computed(() =>
  props.workbench?.currentDistribution ?? props.workbench?.history.distributions[0] ?? null
);

const canCreateTemporaryDistribution = computed(() =>
  props.workbench?.stages.some((stage) =>
    stage.availableActions.includes("create_temporary_distribution")) ?? false
);

const temporaryParticipantOptions = computed(() =>
  (props.workbench?.participatingCompanies ?? []).map((company) => ({
    label: company.companyName,
    value: company.id
  }))
);
const distributionEntryOptions = computed(() => ({
  companyEntityId: temporaryParticipantOptions.value
}));
const temporaryDistributionEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: PROJECT_TEMPORARY_PROFIT_DISTRIBUTION_ENTRY_DEFINITION.key,
    definitionVersion: PROJECT_TEMPORARY_PROFIT_DISTRIBUTION_ENTRY_DEFINITION.version,
    values: {
      companyEntityId: temporaryParticipantId.value,
      amountYuan: temporaryDistributionYuan.value
    }
  }),
  set: (payload) => {
    temporaryParticipantId.value = typeof payload.values.companyEntityId === "string"
      ? payload.values.companyEntityId
      : "";
    temporaryDistributionYuan.value = typeof payload.values.amountYuan === "string"
      ? payload.values.amountYuan
      : "";
  }
});
const distributionGridRef = ref<{ commitActiveEdit?: () => Promise<void> } | null>(null);
const distributionLiveEdit = ref<JgBusinessGridLiveEdit | null>(null);
const distributionEntryRows = computed<BusinessEntryDraftPayload[]>({
  get: () => (props.workbench?.participatingCompanies ?? []).map((company) => ({
    sceneKey: PROJECT_PROFIT_DISTRIBUTION_ENTRY_DEFINITION.key,
    definitionVersion: PROJECT_PROFIT_DISTRIBUTION_ENTRY_DEFINITION.version,
    values: {
      companyEntityId: company.id,
      finalShareYuan: distributionYuanByParticipant.value[company.id] ?? ""
    }
  })),
  set: (rows) => {
    distributionLiveEdit.value = null;
    distributionYuanByParticipant.value = Object.fromEntries(rows.flatMap((row) => {
      const companyId = typeof row.values.companyEntityId === "string"
        ? row.values.companyEntityId
        : "";
      if (!companyId) return [];
      return [[companyId, typeof row.values.finalShareYuan === "string"
        ? row.values.finalShareYuan
        : ""]];
    }));
  }
});

const temporaryDistributionColumns = [
  { colKey: "companyName", title: "公司" },
  { colKey: "amountCents", title: "暂分金额", align: "right" as const, className: "jg-money" },
  { colKey: "createdAt", title: "登记时间" }
];

const distributionColumns = [
  { colKey: "companyName", title: "公司" },
  { colKey: "finalShareCents", title: "最终分配", align: "right" as const, className: "jg-money" },
  { colKey: "temporaryDistributedCents", title: "此前暂分", align: "right" as const, className: "jg-money" },
  { colKey: "existingFundsAppliedCents", title: "现有资金完成", align: "right" as const, className: "jg-money" },
  { colKey: "actualTransferCents", title: "已确认转移", align: "right" as const, className: "jg-money" },
  { colKey: "difference", title: "最终公司差额", align: "right" as const, className: "jg-money" },
  { colKey: "toReceiveCents", title: "应补分", align: "right" as const, className: "jg-money" },
  { colKey: "toReturnCents", title: "应退回", align: "right" as const, className: "jg-money" },
  { colKey: "additionalBearingCents", title: "追加承担", align: "right" as const, className: "jg-money" },
  { colKey: "authorization", title: "执行授权" }
];

const needsReconfirmation = computed(() =>
  props.workbench?.stages.some((stage) => stage.status === "needs_reconfirmation") ?? false
);

const distributionTotalText = computed(() => {
  try {
    const companies = props.workbench?.participatingCompanies ?? [];
    const live = distributionLiveEdit.value;
    const values = companies.map((company, index) => {
      const raw = live && live.rowIndex === index && live.prop === "finalShareYuan"
        ? live.value
        : (distributionYuanByParticipant.value[company.id] ?? "");
      return normalizeLivePreviewDecimalText(raw);
    });
    const cents = values
      .filter((value) => value !== "")
      .reduce((sum, value) => sum + BigInt(signedYuanTextToCentsText(value)), 0n);
    return formatCents(cents.toString());
  } catch {
    return "金额格式有误";
  }
});

const pendingCloseConfirmText = computed(() => {
  const pending = pendingCloseAction.value;
  if (!pending) return "确认";
  if (pending.kind === "temporary_distribution") return "确认登记暂分利润";
  return `确认${actionLabel(pending.action)}`;
});

const pendingCloseDialogTitle = computed(() => {
  const pending = pendingCloseAction.value;
  if (!pending) return "确认项目收口操作";
  if (pending.kind === "temporary_distribution") return "确认登记项目暂分利润";
  return `确认${actionLabel(pending.action)}`;
});

const pendingCloseDialogDescription = computed(() => {
  const pending = pendingCloseAction.value;
  if (!pending) return "";
  if (pending.kind === "temporary_distribution") {
    return "暂分利润登记后将按当前经营截止数据正式留痕并计入可分配台账，请输入当前登录密码确认。";
  }
  if (pending.action === "confirm_final_profit") {
    return "最终确认项目盈亏后将作为公司盈亏分配的正式基准版本，请输入当前登录密码确认。";
  }
  if (pending.action === "confirm_distribution") {
    return "确认公司盈亏分配后将生成不可覆盖的正式分润版本及执行授权，请输入当前登录密码确认。";
  }
  return "本次收口确认将冻结当前经营截止数据并写入审计版本，请输入当前登录密码确认。";
});

const pendingCloseDialogFacts = computed<SensitiveActionFact[]>(() => {
  const pending = pendingCloseAction.value;
  if (!pending || !props.workbench) return [];
  const projection = props.workbench.projection;
  const facts: SensitiveActionFact[] = [];
  if (pending.kind === "temporary_distribution") {
    const companyName = temporaryParticipantOptions.value.find(
      (item) => item.value === temporaryParticipantId.value
    )?.label ?? "已选参与公司";
    facts.push(
      { label: "参与公司", value: companyName },
      { label: "本次暂分金额", value: `¥${temporaryDistributionYuan.value.trim()}`, emphasis: true },
      {
        label: "当前可分配上限",
        value: formatCents(projection?.view.distribution.currentDistributableProfitCents)
      }
    );
    if (basisSummary.value.trim()) {
      facts.push({ label: "确认依据", value: basisSummary.value.trim() });
    }
    return facts;
  }

  facts.push(
    { label: "收口阶段", value: stageLabel(pending.stageKey) },
    { label: "确认动作", value: actionLabel(pending.action) }
  );
  if (pending.action === "confirm_final_profit" && latestFinalProfitSubmission.value?.proposalSnapshot.finalProfitCents) {
    facts.push({
      label: "本次确认最终盈亏",
      value: formatCents(latestFinalProfitSubmission.value.proposalSnapshot.finalProfitCents),
      emphasis: true
    });
  } else if (pending.action === "submit_distribution") {
    facts.push({
      label: "公司分配合计",
      value: distributionTotalText.value,
      emphasis: true
    });
  } else if (pending.action === "confirm_distribution" && props.workbench.currentProfitConfirmation) {
    facts.push({
      label: "最终确认盈亏",
      value: formatCents(props.workbench.currentProfitConfirmation.finalProfitCents),
      emphasis: true
    });
  } else if (projection?.view.profitAndLoss.currentEstimatedProfitCents) {
    facts.push({
      label: "当前预计盈亏",
      value: formatCents(projection.view.profitAndLoss.currentEstimatedProfitCents),
      emphasis: true
    });
  }
  if (projection) {
    facts.push({ label: "数据截止时间", value: formatDateTime(projection.cutoffAt) });
  }
  if (basisSummary.value.trim()) {
    facts.push({ label: "确认依据", value: basisSummary.value.trim() });
  }
  return facts;
});

function closeActionConfirm() {
  if (busyAction.value) return;
  confirmDialogError.value = "";
  pendingCloseAction.value = null;
}

async function openActionConfirm(stageKey: string, action: ProjectCloseAction) {
  if (!props.workbench || busyAction.value) return;
  if (action === "submit_distribution") {
    await distributionGridRef.value?.commitActiveEdit?.();
    distributionLiveEdit.value = null;
    await nextTick();
  }
  const confirmsSubmittedVersion = action === "confirm_final_profit" || action === "confirm_distribution";
  if (!confirmsSubmittedVersion && !basisSummary.value.trim()) {
    messageTone.value = "danger";
    message.value = "请先填写本次确认依据";
    return;
  }
  if (action === "submit_distribution") {
    try {
      distributionSubmissionBody(basisSummary.value.trim());
    } catch (error) {
      messageTone.value = "danger";
      message.value = formatUnknownApiError(error, "请先完善公司分配金额");
      return;
    }
  }
  message.value = "";
  confirmDialogError.value = "";
  pendingCloseAction.value = { kind: "stage", stageKey, action };
}

function openTemporaryDistributionConfirm() {
  if (!props.workbench || busyAction.value) return;
  if (!temporaryParticipantId.value) {
    messageTone.value = "danger";
    message.value = "请选择暂分利润的参与公司";
    return;
  }
  if (!basisSummary.value.trim()) {
    messageTone.value = "danger";
    message.value = "请先填写本次确认依据";
    return;
  }
  try {
    const cents = yuanTextToCentsText(temporaryDistributionYuan.value);
    if (BigInt(cents) <= 0n) throw new Error("暂分利润金额必须大于 0 元");
  } catch (error) {
    messageTone.value = "danger";
    message.value = formatUnknownApiError(error, "请填写正确的暂分利润金额");
    return;
  }
  message.value = "";
  confirmDialogError.value = "";
  pendingCloseAction.value = { kind: "temporary_distribution" };
}

async function confirmPendingCloseAction(values: { password: string }) {
  const pending = pendingCloseAction.value;
  if (!pending || !props.workbench || busyAction.value) return;
  confirmDialogError.value = "";
  if (pending.kind === "temporary_distribution") {
    await runTemporaryDistribution(values.password);
    return;
  }
  await runAction(pending.stageKey, pending.action, values.password);
}

async function runAction(stageKey: string, action: ProjectCloseAction, password: string) {
  if (!props.workbench || busyAction.value) return;
  const confirmsSubmittedVersion = action === "confirm_final_profit" || action === "confirm_distribution";
  if (!confirmsSubmittedVersion && !basisSummary.value.trim()) {
    confirmDialogError.value = "请先填写本次确认依据";
    return;
  }
  busyAction.value = action;
  message.value = "";
  try {
    await auth.verifyUnlockPassword(password);
    if (action === "complete") {
      await completeProjectCloseStageWithCapability(stageKey, basisSummary.value.trim());
    } else if (action === "attest_contract_cost") {
      await attestProjectDownstreamContractCostWithCapability(basisSummary.value.trim());
    } else if (action === "attest_finance_cost") {
      await attestProjectDownstreamFinanceCostWithCapability(basisSummary.value.trim());
    } else if (action === "submit_final_profit") {
      await submitProjectFinalProfitWithCapability(basisSummary.value.trim());
    } else if (action === "confirm_final_profit") {
      await confirmProjectFinalProfitWithCapability();
    } else if (action === "submit_distribution") {
      await submitProjectProfitDistributionWithCapability(basisSummary.value.trim());
    } else {
      await confirmProjectProfitDistributionWithCapability();
    }
    basisSummary.value = "";
    pendingCloseAction.value = null;
    messageTone.value = "success";
    message.value = "已按当前经营数据保存，页面即将刷新";
    emit("updated");
  } catch (error) {
    const errorText = formatUnknownApiError(error, "项目收口操作失败");
    confirmDialogError.value = errorText;
    messageTone.value = "danger";
    message.value = errorText;
  } finally {
    busyAction.value = "";
  }
}

async function runTemporaryDistribution(password: string) {
  if (!props.workbench || busyAction.value) return;
  if (!temporaryParticipantId.value) {
    confirmDialogError.value = "请选择暂分利润的参与公司";
    return;
  }
  if (!basisSummary.value.trim()) {
    confirmDialogError.value = "请先填写本次确认依据";
    return;
  }
  try {
    busyAction.value = "create_temporary_distribution";
    await auth.verifyUnlockPassword(password);
    await persistTemporaryProfitWithCapability(
      basisSummary.value.trim(),
      temporaryParticipantId.value,
      temporaryDistributionYuan.value
    );
    basisSummary.value = "";
    temporaryDistributionYuan.value = "";
    pendingCloseAction.value = null;
    messageTone.value = "success";
    message.value = "暂分利润已按当前经营数据登记，页面即将刷新";
    emit("updated");
  } catch (error) {
    const errorText = formatUnknownApiError(error, "暂分利润登记失败");
    confirmDialogError.value = errorText;
    messageTone.value = "danger";
    message.value = errorText;
  } finally {
    busyAction.value = "";
  }
}

async function persistTemporaryProfitWithCapability(
  summary: string,
  projectParticipatingCompanyId: string,
  amountYuan: string
) {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("create_temporary_distribution");
  if (!operationAllowed) throw new Error("当前用户不能登记暂分利润");
  const result = await postTemporaryProfitDistribution(props.projectId, {
    expectedProjectionFingerprint: props.workbench!.projection!.fingerprint,
    idempotencyKey: crypto.randomUUID(),
    basis: { summary, evidenceFileIds: [] },
    projectParticipatingCompanyId,
    amountCents: yuanTextToCentsText(amountYuan)
  });
  return result;
}

async function completeProjectCloseStageWithCapability(stageKey: string, summary: string) {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("complete");
  if (!operationAllowed) throw new Error("当前用户不能完成该收口阶段");
  return completeProjectCloseStage(props.projectId, stageKey, commandBody(summary));
}

async function attestProjectDownstreamContractCostWithCapability(summary: string) {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("attest_contract_cost");
  if (!operationAllowed) throw new Error("当前用户不能进行合同成本确认");
  return attestProjectDownstreamContractCost(props.projectId, commandBody(summary));
}

async function attestProjectDownstreamFinanceCostWithCapability(summary: string) {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("attest_finance_cost");
  if (!operationAllowed) throw new Error("当前用户不能进行财务成本确认");
  return attestProjectDownstreamFinanceCost(props.projectId, commandBody(summary));
}

async function confirmProjectFinalProfitWithCapability() {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("confirm_final_profit");
  if (!operationAllowed) throw new Error("当前用户不能确认项目最终盈亏");
  const submission = latestFinalProfitSubmission.value;
  if (!submission) throw new Error("没有可供确认的财务提交版本");
  return confirmProjectFinalProfit(props.projectId, confirmationBody(submission.id));
}

async function submitProjectFinalProfitWithCapability(summary: string) {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("submit_final_profit");
  if (!operationAllowed) throw new Error("当前用户不能制作并提交最终盈亏");
  return submitProjectFinalProfit(props.projectId, commandBody(summary));
}

async function submitProjectProfitDistributionWithCapability(summary: string) {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("submit_distribution");
  if (!operationAllowed) throw new Error("当前用户不能制作并提交公司分配");
  return submitProjectProfitDistribution(props.projectId, distributionSubmissionBody(summary));
}

function distributionSubmissionBody(summary: string) {
  const lines = props.workbench!.participatingCompanies.map((company) => {
    const amount = distributionYuanByParticipant.value[company.id]?.trim();
    if (!amount) throw new Error(`请填写${company.companyName}的分配金额`);
    return {
      projectParticipatingCompanyId: company.id,
      finalShareCents: signedYuanTextToCentsText(amount)
    };
  });
  return {
    ...commandBody(summary),
    lines
  };
}

async function confirmProjectProfitDistributionWithCapability() {
  const capability = await fetchProjectCloseProfitWorkbench(props.projectId);
  const operationAllowed = capability.availableActions.includes("confirm_distribution");
  if (!operationAllowed) throw new Error("当前用户不能确认项目盈亏分配");
  const submission = latestDistributionSubmission.value;
  if (!submission) throw new Error("没有可供确认的财务分配版本");
  return confirmProjectProfitDistribution(props.projectId, confirmationBody(submission.id));
}

function commandBody(summary: string) {
  return {
    expectedProjectionFingerprint: props.workbench!.projection!.fingerprint,
    idempotencyKey: crypto.randomUUID(),
    basis: { summary, evidenceFileIds: [] as string[] }
  };
}

function confirmationBody(submissionId: string) {
  return {
    expectedProjectionFingerprint: props.workbench!.projection!.fingerprint,
    idempotencyKey: crypto.randomUUID(),
    submissionId
  };
}

function actionLabel(action: ProjectCloseAction) {
  return ({
    complete: "确认完成",
    attest_contract_cost: "确认合同成本",
    attest_finance_cost: "确认财务成本",
    create_temporary_distribution: "登记暂分利润",
    submit_final_profit: "制作并提交最终盈亏",
    confirm_final_profit: "最终确认盈亏",
    submit_distribution: "制作并提交公司分配",
    confirm_distribution: "确认公司分配"
  } as const)[action];
}

function latestSubmission(decisionKind: "final_profit" | "distribution") {
  return [...(props.workbench?.history.decisionSubmissions ?? [])]
    .filter((submission) => submission.decisionKind === decisionKind)
    .sort((left, right) => right.revision - left.revision)[0] ?? null;
}

function stageLabel(stageKey: string) {
  return props.workbench?.stages.find((stage) => stage.key === stageKey)?.label ?? "相关阶段";
}

function companyDifferenceText(line: ProjectCloseDistributionLineReadModel) {
  if (line.toReceiveCents !== "0") return `应补分 ${formatCents(line.toReceiveCents)}`;
  if (line.toReturnCents !== "0") return `应退回 ${formatCents(line.toReturnCents)}`;
  if (line.additionalBearingCents !== "0") return `追加承担 ${formatCents(line.additionalBearingCents)}`;
  return "已平衡";
}

function stageStatusLabel(status: ProjectCloseStageStatus) {
  return ({
    pending: "等待前置阶段",
    ready: "可以办理",
    completed: "已完成",
    needs_reconfirmation: "需要重新确认"
  } as const)[status];
}

function formatCents(value: unknown) {
  if (typeof value !== "string" || !/^-?[0-9]+$/u.test(value)) return "—";
  return `¥${centsTextToYuanText(value)}`;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatBeijingDateTime(date, { seconds: true });
}

function basisText(value: unknown) {
  if (!value || typeof value !== "object") return "未填写文字说明";
  const summary = (value as { summary?: unknown }).summary;
  return typeof summary === "string" && summary.trim() ? summary : "未填写文字说明";
}
</script>

<style scoped>
.close-profit-panel {
  display: grid;
  gap: 16px;
  padding: 20px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-overlay);
  background: var(--jg-color-bg-surface);
}

.panel-head,
.stage-title {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.panel-head h2,
.panel-head h3,
.stage-title h3,
.panel-head p,
.stage-title p,
.stage-note {
  margin: 0;
}

.panel-head p,
.stage-title p,
.stage-note,
.snapshot-time {
  color: var(--jg-color-text-secondary);
}

.profit-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.profit-summary article {
  display: grid;
  gap: 6px;
  padding: 14px;
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.profit-summary span {
  color: var(--jg-color-text-secondary);
}

.basis-field {
  display: grid;
  gap: 8px;
}

.basis-field textarea,
.distribution-editor input,
.temporary-distribution-editor input,
.temporary-distribution-editor select {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  padding: 10px 12px;
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-primary);
}

.stage-list {
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.stage-card {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.stage-card.status-ready {
  border-color: var(--jg-color-brand);
}

.stage-card.status-needs_reconfirmation {
  border-color: var(--jg-color-warning);
}

.stage-index {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--jg-color-bg-muted);
  font-weight: 700;
}

.stage-content,
.distribution-section,
.history-impact-section,
.professional-proof-section,
.close-history-section,
.projection-drilldown {
  display: grid;
  gap: 12px;
}

.projection-drilldown {
  padding: 12px 14px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.projection-drilldown summary {
  cursor: pointer;
  color: var(--jg-color-brand);
  font-weight: 600;
}

.projection-drilldown dl,
.history-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.projection-drilldown dl div,
.professional-proof-section li,
.close-history-section li,
.submitted-decision {
  display: grid;
  gap: 4px;
  padding: 10px;
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.projection-drilldown dt,
.professional-proof-section span,
.close-history-section span {
  color: var(--jg-color-text-secondary);
}

.projection-drilldown dd,
.professional-proof-section ul,
.close-history-section ul,
.close-history-section h4 {
  margin: 0;
}

.professional-proof-section ul,
.close-history-section ul {
  display: grid;
  gap: 8px;
  padding: 0;
  list-style: none;
}

.history-impact-section ul,
.history-impact-section li {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.history-impact-section li {
  padding: 12px;
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.stage-status {
  white-space: nowrap;
  font-weight: 600;
}

.stage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.distribution-section {
  padding-top: 16px;
  border-top: 1px solid var(--jg-color-border);
}

.distribution-editor {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.temporary-distribution-editor {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 12px;
}

.temporary-distribution-editor label {
  display: grid;
  gap: 6px;
}

.distribution-editor label {
  display: grid;
  gap: 6px;
}

.distribution-editor p {
  grid-column: 1 / -1;
  margin: 0;
}

.distribution-table-wrap {
  overflow-x: auto;
}

.distribution-table-wrap table {
  width: 100%;
  border-collapse: collapse;
}

.distribution-table-wrap th,
.distribution-table-wrap td {
  padding: 10px;
  border-bottom: 1px solid var(--jg-color-border);
  text-align: left;
  white-space: nowrap;
}

.loading-state {
  padding: 24px;
  text-align: center;
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .close-profit-panel {
    padding: 14px;
  }

  .panel-head,
  .stage-title {
    display: grid;
  }

  .profit-summary,
  .projection-drilldown dl,
  .history-grid,
  .distribution-editor,
  .temporary-distribution-editor {
    grid-template-columns: 1fr;
  }

  .distribution-mobile-cards {
    display: grid;
    gap: var(--jg-space-sm);
  }

  .distribution-mobile-card {
    display: grid;
    gap: var(--jg-space-sm);
    padding: var(--jg-space-md);
    border: var(--jg-border-width-base) solid var(--jg-color-border);
    border-radius: var(--jg-radius-panel);
    background: var(--jg-color-bg-surface);
  }

  .distribution-mobile-card__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--jg-space-sm);
    flex-wrap: wrap;
  }

  .distribution-mobile-card__facts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-xs) var(--jg-space-md);
    margin: 0;
  }

  .distribution-mobile-card__facts dt {
    font-size: var(--jg-font-size-meta);
    color: var(--jg-color-text-secondary);
  }

  .distribution-mobile-card__facts dd {
    margin: 2px 0 0;
    color: var(--jg-color-text-primary);
    font-variant-numeric: tabular-nums;
  }
}
</style>
