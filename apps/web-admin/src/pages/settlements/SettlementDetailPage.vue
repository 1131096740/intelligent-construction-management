<template>
  <section class="settlement-detail-page jg-responsive-flow">
    <BusinessDetailHeader
      :business-code="settlementDetailHeaderView.businessCode"
      :title="settlementDetailHeaderView.title"
      :status="settlementDetailHeaderView.status"
      :status-tone="settlementDetailHeaderView.statusTone"
      :owner="settlementDetailHeaderView.owner"
      :current-node="settlementDetailHeaderView.currentNode"
      :next-step="settlementDetailHeaderView.nextStep"
      :requested-amount="settlementDetailHeaderView.amount"
      amount-label="结算金额"
      :primary-action-label="settlementHeaderPrimaryAction?.label"
      :primary-action-disabled="detailLoading"
      @primary-action="openPrimaryAction"
    >
      <template #actions>
        <t-button
          v-if="isSettlementActionEnabled('download_approval_form')"
          variant="outline"
          :loading="archiveActionBusy === 'approvalForm'"
          @click="requestApprovalFormDownload"
        >
          {{ settlementDetail?.availableActions.find(action => action.key === "download_approval_form")?.label ?? "下载审批单 PDF" }}
        </t-button>
        <t-button
          variant="outline"
          :disabled="detailLoading"
          @click="reloadSettlementDetail"
        >
          刷新
        </t-button>
        <t-button
          variant="text"
          :disabled="detailLoading || !settlementDetail"
          @click="openChainLink('/audit')"
        >
          审计记录
        </t-button>
      </template>
    </BusinessDetailHeader>

    <section
      v-if="detailLoading && !settlementDetail"
      class="detail-loading-skeleton"
      aria-label="正在读取结算详情"
      aria-busy="true"
    >
      <div class="detail-loading-skeleton__tabs">
        <span
          v-for="tab in settlementDetailTabs.length"
          :key="tab"
        />
      </div>
      <div class="detail-loading-skeleton__panel">
        <span class="detail-loading-skeleton__title" />
        <span class="detail-loading-skeleton__text" />
        <div class="detail-loading-skeleton__grid">
          <span
            v-for="item in 6"
            :key="item"
          />
        </div>
      </div>
      <p>正在读取结算、审批、归档与付款关联信息，请稍候。</p>
    </section>

    <BusinessFeedback
      v-if="settlementDetailLoadError"
      :state="loadErrorState"
      :title="loadErrorState === 'permission' ? '当前账号无权查看此结算' : '结算详情读取失败'"
      :description="settlementDetailLoadError"
      action-label="重新加载"
      @action="reloadSettlementDetail"
    />

    <BusinessFeedback
      v-if="archiveActionMessage"
      :state="actionFeedbackState"
      :title="actionFeedbackState === 'success' ? '操作已完成' : '操作未完成'"
      :description="archiveActionMessage"
    />

    <template v-if="settlementDetail">
      <ApprovalRejectionBanner
        business-type="settlement"
        :business-id="settlementDetail.id"
        :refresh-key="JSON.stringify(settlementDetail)"
      />
      <nav
        class="detail-navigation"
        aria-label="结算详情分区"
      >
        <t-tabs v-model="activeTab">
          <t-tab-panel
            v-for="tab in settlementDetailTabs"
            :key="tab.value"
            :value="tab.value"
            :label="tab.label"
          />
        </t-tabs>
      </nav>

      <section
        v-if="activeTab === 'overview'"
        class="tab-content"
        aria-label="结算概览"
      >
        <t-alert
          v-if="settlementPaymentBlockMessageView"
          :theme="settlementPaymentBlocked ? 'warning' : 'info'"
          title="付款前置说明"
          :message="settlementPaymentBlockMessageView"
        />

        <section class="content-panel content-panel--plain overview-grid">
          <div class="overview-section">
            <header class="section-heading">
              <div>
                <h2>结算摘要</h2>
              </div>
            </header>
            <dl class="info-list">
              <div
                v-for="item in settlementBaseInfoUniqueView"
                :key="item.label"
              >
                <dt>{{ item.label }}</dt>
                <dd>{{ item.value }}</dd>
              </div>
            </dl>
          </div>

          <div class="overview-section">
            <header class="section-heading">
              <div>
                <h2>生效进度</h2>
                <p>审批状态与归档生效状态独立核验：审批通过须完成归档确认后方生效。</p>
              </div>
            </header>
            <div
              v-if="settlementDualStatusSummary.length"
              class="dual-status-strip"
              aria-label="审批与归档生效双状态"
            >
              <div
                v-for="item in settlementDualStatusSummary"
                :key="item.label"
                class="dual-status-strip__item"
              >
                <span>{{ item.label }}</span>
                <t-tag
                  size="small"
                  :theme="tagTheme(item.tone)"
                  variant="light"
                >
                  {{ item.value }}
                </t-tag>
              </div>
            </div>
            <div class="flow-list">
              <div
                v-for="step in settlementEffectivenessStepsView"
                :key="step.label"
                class="flow-row"
              >
                <span
                  :class="['flow-dot', `flow-dot--${step.tone}`]"
                  aria-hidden="true"
                />
                <span>{{ step.label }}</span>
                <t-tag
                  size="small"
                  :theme="tagTheme(step.tone)"
                  variant="light"
                >
                  {{ step.status }}
                </t-tag>
              </div>
            </div>
          </div>
        </section>

        <section class="content-panel content-panel--plain">
          <header class="section-heading">
            <div>
              <h2>结算期间与依据</h2>
              <p>结算始终追溯创建时绑定的合同与付款约定。</p>
            </div>
          </header>
          <dl class="meta-grid">
            <div
              v-for="item in settlementOverviewMetaView"
              :key="item.label"
            >
              <dt>{{ item.label }}</dt>
              <dd>
                <t-tag
                  v-if="item.tone"
                  size="small"
                  :theme="tagTheme(item.tone)"
                  variant="light"
                >
                  {{ item.value }}
                </t-tag>
                <span v-else>{{ item.value }}</span>
              </dd>
            </div>
          </dl>
        </section>

        <section
          v-if="settlementDetail.businessEntryHistory?.length"
          class="content-panel"
          aria-label="结算提交记录"
        >
          <header class="section-heading">
            <div>
              <h2>提交记录</h2>
              <p>按提交时冻结的字段定义和值展示，不跟随后续单据修改。</p>
            </div>
          </header>
          <div class="entry-history">
            <section
              v-for="snapshot in settlementDetail.businessEntryHistory"
              :key="`${snapshot.sceneKey}:${snapshot.revision}:${snapshot.frozenAt}`"
              class="entry-history__item"
            >
              <p>{{ snapshot.definition.name }} · {{ formatFrozenAt(snapshot.frozenAt) }}</p>
              <BusinessEntryGrid
                :definition="snapshot.definition"
                :model-value="[frozenSnapshotDraft(snapshot)]"
                :readonly="true"
              />
            </section>
          </div>
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>开票与税率信息</h2>
              <p>展示结算提交时锁定的发票类型、税率模式与税率，不跟随合同后续更正变化。</p>
            </div>
          </header>
          <dl class="meta-grid">
            <div
              v-for="item in settlementTaxFactSummaryView"
              :key="item.label"
            >
              <dt>{{ item.label }}</dt>
              <dd>{{ item.value }}</dd>
            </div>
          </dl>
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>可付金额关系</h2>
              <p>仅展示系统已核定的结算与付款事实，不在本页重新计算额度。</p>
            </div>
          </header>
          <div class="payable-calculation">
            <div
              v-for="item in settlementPayableCalculationView.items"
              :key="item.label"
              class="payable-item"
            >
              <span>{{ item.label }}</span>
              <strong :class="item.tone ? `tone-${item.tone}` : undefined">
                {{ item.value }}
              </strong>
            </div>
          </div>
          <p class="calculation-note">
            {{ settlementPayableCalculationView.note }}
          </p>
        </section>

        <section class="rule-section">
          <header class="section-heading">
            <div>
              <h2>归档办理说明</h2>
              <p>各岗位办理要求以文字说明为准。</p>
            </div>
          </header>
          <ul class="rule-list">
            <li
              v-for="item in settlementArchiveResponsibilitiesView"
              :key="item"
            >
              {{ item }}
            </li>
          </ul>
        </section>
      </section>

      <section
        v-else-if="activeTab === 'process'"
        class="tab-content"
        aria-label="结算流程办理"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>当前办理动作</h2>
              <p>敏感动作先校验当前输入，再通过统一确认对话框提交。</p>
            </div>
          </header>

          <BusinessActionPanel :actions="settlementDetail.availableActions" />

          <t-alert
            v-if="settlementDetail.disabledReasons.length"
            theme="info"
            title="当前不可办理原因"
            :message="settlementDetail.disabledReasons.join('；')"
          />
        </section>
      </section>

      <section
        v-else-if="activeTab === 'lines'"
        class="tab-content"
        aria-label="结算明细"
      >
        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>结算明细账本</h2>
              <p>金额直接读取提交时冻结的含税、不含税和税额快照；人工调整不虚构税额拆分。</p>
            </div>
          </header>
          <t-table
            v-if="settlementLinesView.length"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="settlementLineColumns"
            :data="settlementLinesView"
          />
          <EmptyBusinessState
            v-else
            title="暂无结算明细"
            description="当前结算详情没有可展示的明细记录，请返回台账确认单据来源。"
          />
        </section>
      </section>

      <section
        v-else-if="activeTab === 'evidence'"
        class="tab-content"
        aria-label="结算凭证资料"
      >
        <section
          v-if="isGovernedSignatureFlow"
          class="content-panel"
        >
          <SettlementSignatureEvidencePanel
            :files="settlementSignatureEvidenceFilesView"
            :approval-timeline="settlementApprovalTimelineView"
            :generation-state="settlementSignatureGenerationStateView"
            :can-retry="isSettlementActionEnabled('retry_signed_document_generation')"
            :can-regenerate="canRegenerateSettlementSignatureEvidence"
            :can-confirm="isSettlementActionEnabled('confirm_archive')"
            :disabled="detailLoading || Boolean(archiveActionBusy)"
            :busy-action="archiveActionBusy"
            @download="requestGovernedSettlementFileDownload"
            @retry="retrySettlementSignatureGeneration"
            @regenerate="requestSettlementSignatureRegeneration"
            @confirm="requestSettlementArchiveConfirmation"
          />
        </section>

        <section
          v-else
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>归档办理</h2>
              <p>保留现有文件类型、大小限制、权限和归档提交逻辑。</p>
            </div>
          </header>

          <div class="action-grid">
            <div
              v-if="showSettlementFileActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>结算文件</strong>
                <span>草稿、附件模板与归档文件</span>
              </div>
              <div class="action-buttons">
                <t-button
                  v-if="canRunSettlementAction"
                  variant="outline"
                  :loading="archiveActionBusy === 'draftExcel'"
                  @click="downloadSettlementDraft"
                >
                  下载草稿表格
                </t-button>
                <t-button
                  v-if="isSettlementActionEnabled('generate_pdf_archive')"
                  :theme="buttonTheme('generate_pdf_archive')"
                  :variant="buttonVariant('generate_pdf_archive')"
                  :loading="archiveActionBusy === 'pdf'"
                  @click="submitSettlementPdfGeneration"
                >
                  生成归档文件
                </t-button>
              </div>
              <div
                v-if="canRunSettlementAction"
                class="template-actions"
              >
                <span>附件模板</span>
                <t-button
                  v-for="template in settlementAttachmentTemplates"
                  :key="template.key"
                  variant="text"
                  size="small"
                  :loading="archiveActionBusy === `attachmentTemplate:${template.key}`"
                  @click="downloadSettlementAttachment(template.key)"
                >
                  {{ template.label }}
                </t-button>
              </div>
            </div>

            <div
              v-if="isSettlementActionEnabled('upload_archive')"
              class="action-group"
            >
              <div class="action-title">
                <strong>上传签章结算单</strong>
                <span>由具备权限的合同部成员提交</span>
              </div>
              <label class="action-field action-field--wide">
                <span>签章结算单 <b aria-hidden="true">*</b></span>
                <t-upload
                  v-model="settlementArchiveUploadFiles"
                  theme="file-input"
                  :auto-upload="false"
                  :max="1"
                  :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :size-limit="coreArchiveUploadSizeLimit"
                  :disabled="archiveActionBusy === 'upload'"
                  placeholder="选择签章结算单"
                />
                <small>{{ settlementArchiveFileSummary }}</small>
              </label>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('upload_archive')"
                  :variant="buttonVariant('upload_archive')"
                  :loading="archiveActionBusy === 'upload'"
                  @click="submitSettlementArchiveUpload"
                >
                  提交归档件
                </t-button>
              </div>
            </div>

            <div
              v-if="isSettlementActionEnabled('confirm_archive')"
              class="action-group"
            >
              <div class="action-title">
                <strong>主管确认归档</strong>
                <span>确认后结算生效</span>
              </div>
              <label class="action-field action-field--wide">
                <span>待确认归档件 <b aria-hidden="true">*</b></span>
                <t-select
                  v-model="settlementArchiveForm.archiveFileId"
                  :options="settlementArchiveRecordOptions"
                  placeholder="选择待确认归档件"
                />
              </label>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('confirm_archive')"
                  :variant="buttonVariant('confirm_archive')"
                  :loading="archiveActionBusy === 'confirm'"
                  @click="requestSettlementArchiveConfirmation"
                >
                  确认结算归档
                </t-button>
              </div>
            </div>

            <div
              v-if="isSettlementActionEnabled('download_archive')"
              class="action-group"
            >
              <div class="action-title">
                <strong>敏感文件下载</strong>
                <span>校验身份并记录下载原因</span>
              </div>
              <label class="action-field action-field--wide">
                <span>结算归档文件</span>
                <t-select
                  v-model="settlementArchiveForm.downloadFileId"
                  :options="settlementArchiveFileOptions"
                  placeholder="选择结算归档文件"
                />
              </label>
              <div class="action-buttons action-buttons--end">
                <t-button
                  variant="outline"
                  :loading="archiveActionBusy === 'download'"
                  @click="requestSettlementFileDownload"
                >
                  下载文件
                </t-button>
              </div>
            </div>
          </div>
        </section>

        <section
          v-if="!isGovernedSignatureFlow"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>归档资料</h2>
              <p>文件下载继续经过权限、身份校验、短时效链接和审计记录。</p>
            </div>
          </header>
          <JgAttachmentPanel :files="settlementArchiveFilesView" />
          <EmptyBusinessState
            v-if="!settlementArchiveFilesView.length"
            title="暂无归档资料"
            description="归档文件上传并关联后，将在此显示文件状态和下载能力。"
          />
        </section>
      </section>

      <section
        v-else-if="activeTab === 'recovery'"
        class="tab-content"
        aria-label="结算回收台账"
      >
        <section class="content-panel">
          <SettlementRecoveryLedgerPanel
            :settlement-id="settlementDetail.id"
            :can-record="canRecordSettlementRecovery"
            @download="requestGovernedSettlementFileDownload"
          />
        </section>
      </section>

      <section
        v-else
        class="tab-content"
        aria-label="结算关联与审计"
      >
        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>付款执行规则</h2>
              <p>付款阶段、比例、账期和发票要求按本结算对应的合同付款约定执行。</p>
            </div>
          </header>
          <t-table
            v-if="settlementPaymentRulesView.length"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="settlementPaymentRuleColumns"
            :data="settlementPaymentRulesView"
          />
          <EmptyBusinessState
            v-else
            title="暂无付款规则"
            description="当前结算没有可展示的付款阶段记录。"
          />
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>关联记录</h2>
              <p>从当前结算进入合同、付款、归档和审计台账。</p>
            </div>
          </header>
          <div class="chain-links">
            <t-link
              v-for="link in settlementDetailChainLinksView"
              :key="link.to"
              theme="primary"
              @click="openChainLink(link.to)"
            >
              {{ link.label }}
            </t-link>
          </div>
        </section>

        <section
          v-if="!isGovernedSignatureFlow"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>审批与审计记录</h2>
              <p>按发生顺序保留审批节点、处理人和意见。</p>
            </div>
          </header>
          <ApprovalTimeline :items="settlementApprovalTimelineView" />
          <EmptyBusinessState
            v-if="!settlementApprovalTimelineView.length"
            title="暂无审批记录"
            description="审批流程开始后，将在此显示节点处理记录。"
          />
        </section>
      </section>
    </template>

    <SensitiveActionDialog
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :require-password="sensitiveAction.requirePassword"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      @confirm="executeSensitiveAction"
    />
    <DutySmsStatusPanel
      v-if="settlementDetail?.settlementId && isSettlementActionEnabled('confirm_archive')"
      domain="settlements"
      label="结算归档待办短信"
      :business-id="settlementDetail.settlementId"
    />
    <ApprovalProgressPanel
      business-type="settlement"
      :business-id="settlementDetail?.id"
      :refresh-key="JSON.stringify(settlementDetail)"
    />
  </section>
</template>

<script setup lang="ts">
import type {
  BusinessEntryDraftPayload,
  BusinessEntryFrozenSnapshot,
  CoreFlowTone,
  SettlementDetailReadModel
} from "@jiangkong/shared-domain";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import { formatContractVersionLabel } from "../contracts/contract-labels";
import type { UploadFile } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import {
  confirmSettlementArchive,
  createPrivateFileDownloadTicket,
  downloadSettlementAttachmentTemplate,
  downloadSettlementDraftExcel,
  downloadSettlementLatestApprovalPdf,
  fetchSettlementActionCapability,
  fetchSettlementDetail,
  getPrivateFileDownloadTicketCapability,
  generateSettlementPdfArchive,
  regenerateSettlementSignedDocument,
  retrySettlementSignedDocumentGeneration,
  uploadSettlementArchivePrivateFile,
  uploadSettlementArchiveFile
} from "../../api/core-flow-read.api";
import ApprovalTimeline from "../../components/ApprovalTimeline.vue";
import BusinessActionPanel from "../../components/BusinessActionPanel.vue";
import BusinessDetailHeader from "../../components/BusinessDetailHeader.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessEntryGrid from "../../components/BusinessEntryGrid.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgAttachmentPanel from "../../components/JgAttachmentPanel.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import { buildFileUploadSummary } from "../../components/file-upload-summary.config";
import type { SettlementDetailTone } from "./settlement-detail.config";
import {
  buildSettlementDetailHeader,
  isGovernedSettlementEvidence,
  settlementAttachmentTemplates,
  settlementDetailTabs,
  settlementLineColumns,
  settlementOverviewBaseInfo,
  settlementPaymentRuleColumns,
  settlementSignatureGenerationState
} from "./settlement-detail.config";
import SettlementSignatureEvidencePanel from "./components/SettlementSignatureEvidencePanel.vue";
import SettlementRecoveryLedgerPanel from "./components/SettlementRecoveryLedgerPanel.vue";

type SensitiveActionKind =
  | "approvalFormDownload"
  | "archiveConfirm"
  | "generationRegeneration"
  | "fileDownload";

interface SensitiveActionState {
  visible: boolean;
  kind: SensitiveActionKind | null;
  title: string;
  description: string;
  confirmText: string;
  confirmTheme: "primary" | "danger";
  requireReason: boolean;
  requirePassword: boolean;
  reasonLabel: string;
  error: string;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const settlementDetail = ref<SettlementDetailReadModel | null>(null);
const detailLoading = ref(false);
const settlementDetailLoadError = ref("");
const activeTab = ref("overview");
const archiveActionBusy = ref("");
const archiveActionMessage = ref("");
const archiveActionMessageTone = ref<"success" | "danger">("success");
const settlementArchiveUploadFiles = ref<UploadFile[]>([]);
let settlementDetailRequestId = 0;
const sensitiveAction = reactive<SensitiveActionState>({
  visible: false,
  kind: null,
  title: "确认操作",
  description: "请复核本次操作的业务影响。",
  confirmText: "确认",
  confirmTheme: "primary",
  requireReason: false,
  requirePassword: false,
  reasonLabel: "操作原因",
  error: ""
});
const settlementArchiveForm = reactive({
  archiveFileId: "",
  downloadFileId: ""
});

const settlementDetailMetaView = computed(() => settlementDetail.value?.meta ?? []);
const settlementBaseInfoView = computed(() => settlementDetail.value?.baseInfo ?? []);
const settlementOverviewMetaView = computed(() => settlementDetailMetaView.value
  .filter((item) => !["当前状态", "责任部门", "下一步动作", "付款条款版本"].includes(item.label))
  .map((item) => item.label === "关联合同版本"
    ? { ...item, label: "依据合同", value: formatContractVersionLabel(item.value) }
    : item
  )
);
const settlementBaseInfoUniqueView = computed(() =>
  settlementOverviewBaseInfo(settlementBaseInfoView.value)
);
const settlementDetailHeaderView = computed(() => {
  const routeCode = String(route.params.settlementId ?? "").trim() || "-";
  if (!settlementDetail.value) {
    return {
      businessCode: routeCode,
      title: settlementDetailLoadError.value ? "结算详情暂不可用" : "正在加载结算详情",
      status: settlementDetailLoadError.value ? "读取失败" : "加载中",
      statusTone: settlementDetailLoadError.value ? "danger" as const : "default" as const,
      owner: "-",
      currentNode: "-",
      nextStep: "-",
      amount: "-"
    };
  }
  return buildSettlementDetailHeader(
    routeCode,
    settlementDetail.value.title,
    settlementDetailMetaView.value,
    settlementBaseInfoView.value
  );
});
const settlementEffectivenessStepsView = computed(() =>
  (settlementDetail.value?.effectivenessSteps ?? []).map((step) =>
    isGovernedSignatureFlow.value && step.label === "签字盖章归档上传"
      ? { ...step, label: "最终内部签名合成件", status: step.status === "已上传" ? "已冻结" : step.status }
      : step
  )
);
const settlementTaxFactSummaryView = computed(() => settlementDetail.value?.taxFactSummary ?? []);
const settlementArchiveResponsibilitiesView = computed(() => settlementDetail.value?.archiveResponsibilities ?? []);
const settlementPaymentRulesView = computed(() => settlementDetail.value?.paymentRules ?? []);
const settlementPayableCalculationView = computed(() => settlementDetail.value?.payableCalculation ?? {
  items: [],
  note: "详情读取成功后显示本期可付金额、已申请付款、已实付和剩余可申请金额。"
});
const settlementLinesView = computed(() => settlementDetail.value?.settlementLines ?? []);
const settlementPaymentBlockMessageView = computed(() =>
  settlementDetail.value?.paymentBlockMessage ?? "详情读取成功后显示付款申请规则。"
);
const settlementPaymentBlocked = computed(() =>
  /尚未|不可|暂不可|未生效|阻塞|限制/.test(settlementPaymentBlockMessageView.value)
);
const settlementDualStatusSummary = computed(() => {
  const steps = settlementEffectivenessStepsView.value;
  if (!steps.length) return [];
  const approvalStep = steps.find((step) => step.label.includes("审批")) ?? steps[0];
  const effectiveStep = steps.find((step) => step.label.includes("生效")) ?? steps[steps.length - 1];
  return [
    { label: "审批状态", value: approvalStep.status, tone: approvalStep.tone },
    { label: "归档生效状态", value: effectiveStep.status, tone: effectiveStep.tone }
  ];
});
const settlementDetailChainLinksView = computed(() => settlementDetail.value?.chainLinks ?? []);
const settlementArchiveFilesView = computed(() =>
  (settlementDetail.value?.archiveFiles ?? []).map((file) => ({
    ...file,
    businessRef: settlementDetail.value?.id ?? "当前结算",
    auditHint: "下载需当前密码、下载原因和短时效链接，并记录审计"
  }))
);
const settlementApprovalTimelineView = computed(() => settlementDetail.value?.approvalTimeline ?? []);
const settlementSignatureEvidenceFilesView = computed(() =>
  settlementArchiveFilesView.value.filter((file) =>
    file.purposeKey === "counterparty_signed_original" ||
    file.purposeKey === "final_internal_signed_copy"
  )
);
const isGovernedSignatureFlow = computed(() =>
  isGovernedSettlementEvidence(settlementDetail.value?.archiveFiles ?? []) ||
  settlementDetail.value?.availableActions.some(
    (action) => action.key === "retry_signed_document_generation"
  ) === true ||
  settlementDetailMetaView.value.some(
    (item) => item.label === "当前状态" && /(?:系统生成最终|最终结算文件)/u.test(item.value)
  )
);
const settlementSignatureGenerationStateView = computed(() =>
  settlementSignatureGenerationState(
    settlementDetail.value?.archiveFiles ?? [],
    settlementDetail.value?.availableActions ?? [],
    settlementDetailMetaView.value.find((item) => item.label === "当前状态")?.value ?? ""
  )
);
const settlementArchiveFileOptions = computed(() => settlementArchiveFilesView.value
  .filter((file) => file.canDownload)
  .map((file) => ({ label: `${file.fileName}（${file.statusLabel}）`, value: file.fileId }))
);
const settlementArchiveRecordOptions = computed(() => settlementArchiveFilesView.value.map((file) => ({
  label: `${file.fileName}（${file.statusLabel}）`,
  value: file.recordId
})));
const settlementActionByKey = computed(() =>
  new Map((settlementDetail.value?.availableActions ?? []).map((action) => [action.key, action]))
);
const canRegenerateSettlementSignatureEvidence = computed(() =>
  isSettlementActionEnabled("confirm_archive") &&
  settlementSignatureGenerationStateView.value === "completed"
);
const settlementHeaderPrimaryAction = computed(() => {
  const primaryAction = settlementDetail.value?.primaryAction;
  if (!primaryAction) return null;
  const action = settlementActionByKey.value.get(primaryAction);
  return action?.enabled ? action : null;
});
const canRunSettlementAction = computed(() => Boolean(settlementDetail.value?.settlementId));
const canRecordSettlementRecovery = computed(() =>
  auth.user?.roleKeys.includes("finance_staff") || auth.user?.globalRoleKeys.includes("finance_staff")
);
const showSettlementFileActions = computed(() =>
  canRunSettlementAction.value || isSettlementActionEnabled("generate_pdf_archive")
);
const selectedSettlementArchiveFile = computed(() => selectedUploadFile(settlementArchiveUploadFiles.value));
const coreArchiveUploadSizeLimit = {
  size: CORE_ARCHIVE_UPLOAD_POLICY.limitBytes,
  unit: "B" as const,
  message: `文件大小不能超过 ${CORE_ARCHIVE_UPLOAD_POLICY.limitText.replace("不超过 ", "")}`
};
const settlementArchiveFileSummary = computed(() => buildFileUploadSummary(
  selectedSettlementArchiveFile.value,
  archiveActionBusy.value === "upload",
  CORE_ARCHIVE_UPLOAD_POLICY.acceptText,
  CORE_ARCHIVE_UPLOAD_POLICY.limitText
));
const loadErrorState = computed<"error" | "permission">(() =>
  /无权|无权限|403|不可见/.test(settlementDetailLoadError.value) ? "permission" : "error"
);
const actionFeedbackState = computed<"success" | "error">(() =>
  archiveActionMessageTone.value === "success" ? "success" : "error"
);

function isSettlementActionEnabled(key: string) {
  return settlementActionByKey.value.get(key)?.enabled ?? false;
}

function buttonTheme(key: string) {
  return settlementDetail.value?.primaryAction === key ? "primary" : "default";
}

function buttonVariant(key: string) {
  return settlementDetail.value?.primaryAction === key ? "base" : "outline";
}

function openChainLink(to: string) {
  void router.push(to);
}

function openPrimaryAction() {
  const action = settlementHeaderPrimaryAction.value;
  if (!action) return;
  if (action.key === "create_payment") {
    void router.push("/付款工作台/新建");
    return;
  }
  activeTab.value = "evidence";
  requestAnimationFrame(() => {
    document.querySelector(".tab-content")?.scrollIntoView({ block: "start" });
  });
}

async function reloadSettlementDetail() {
  const requestId = ++settlementDetailRequestId;
  const settlementId = routeSettlementId();
  if (!settlementId) {
    settlementDetail.value = null;
    settlementDetailLoadError.value = "缺少结算编号，无法定位单据。请返回结算台账重新进入。";
    detailLoading.value = false;
    return false;
  }

  detailLoading.value = true;
  try {
    settlementDetailLoadError.value = "";
    const serverDetail = await fetchSettlementDetail(settlementId);
    if (requestId !== settlementDetailRequestId || settlementId !== routeSettlementId()) return false;
    const detail = structuredClone(serverDetail);
    settlementDetail.value = detail;
    const archiveRecordIds = detail.archiveFiles.map((file) => file.recordId);
    const governedFinalRecordId = detail.archiveFiles.find(
      (file) => file.purposeKey === "final_internal_signed_copy" && file.canDownload
    )?.recordId;
    const archiveFileIds = detail.archiveFiles.map((file) => file.fileId);
    if (!archiveRecordIds.includes(settlementArchiveForm.archiveFileId)) {
      settlementArchiveForm.archiveFileId = governedFinalRecordId ?? archiveRecordIds[0] ?? "";
    } else if (governedFinalRecordId) {
      settlementArchiveForm.archiveFileId = governedFinalRecordId;
    }
    if (!archiveFileIds.includes(settlementArchiveForm.downloadFileId)) {
      settlementArchiveForm.downloadFileId = archiveFileIds[0] ?? "";
    }
    return true;
  } catch (error) {
    if (requestId !== settlementDetailRequestId || settlementId !== routeSettlementId()) return false;
    settlementDetail.value = null;
    const reason = formatUnknownApiError(error, "读取结算详情失败");
    settlementDetailLoadError.value = `未能读取结算详情：${reason}。当前页面数据不能用于业务判断，请确认账号权限和网络状态后重试。`;
    return false;
  } finally {
    if (requestId === settlementDetailRequestId) detailLoading.value = false;
  }
}

watch(
  () => route.params.settlementId,
  (next, previous) => {
    if (next === previous) return;
    clearSettlementDetailTransientState();
    void reloadSettlementDetail();
  },
  { flush: "sync" }
);

function routeSettlementId() {
  const value = route.params.settlementId;
  return typeof value === "string" ? value.trim() : Array.isArray(value) ? String(value[0] ?? "").trim() : "";
}

function clearSettlementDetailTransientState() {
  settlementDetailRequestId += 1;
  settlementDetail.value = null;
  settlementDetailLoadError.value = "";
  activeTab.value = "overview";
  archiveActionMessage.value = "";
  archiveActionBusy.value = "";
  settlementArchiveUploadFiles.value = [];
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.error = "";
  settlementArchiveForm.archiveFileId = "";
  settlementArchiveForm.downloadFileId = "";
}

function requiredText(raw: string, label: string) {
  const value = raw.trim();
  if (!value) throw new Error(`${label}不能为空`);
  return value;
}

function currentSettlementId() {
  return requiredText(settlementDetail.value?.settlementId ?? "", "结算编号");
}

function returnedId(result: unknown) {
  if (result && typeof result === "object" && "id" in result) {
    return String((result as { id: unknown }).id);
  }
  return "";
}

function apiDownloadUrl(url: string) {
  return url.startsWith("/files/") ? `/api${url}` : url;
}

function selectedUploadFile(files: UploadFile[]) {
  const rawFile = files[0]?.raw;
  return rawFile instanceof File ? rawFile : null;
}

function setActionError(error: unknown, fallback: string) {
  archiveActionMessageTone.value = "danger";
  archiveActionMessage.value = `${formatUnknownApiError(error, fallback)}。请修正后重试。`;
}

function openSensitiveAction(
  kind: SensitiveActionKind,
  config: Pick<SensitiveActionState, "title" | "description"> &
    Partial<Pick<SensitiveActionState, "confirmText" | "confirmTheme" | "requireReason" | "requirePassword" | "reasonLabel">>
) {
  Object.assign(sensitiveAction, {
    visible: true,
    kind,
    title: config.title,
    description: config.description,
    confirmText: config.confirmText ?? "确认提交",
    confirmTheme: config.confirmTheme ?? "primary",
    requireReason: config.requireReason ?? false,
    requirePassword: config.requirePassword ?? false,
    reasonLabel: config.reasonLabel ?? "操作原因",
    error: ""
  });
}

async function runArchiveAction(key: string, action: () => Promise<unknown>) {
  archiveActionBusy.value = key;
  archiveActionMessage.value = "";
  try {
    await action();
    await reloadSettlementDetail();
    archiveActionMessageTone.value = "success";
    archiveActionMessage.value = "操作已提交，结算详情已刷新。";
    return true;
  } catch (error) {
    archiveActionMessageTone.value = "danger";
    const reason = formatUnknownApiError(error, "操作失败");
    archiveActionMessage.value = `操作未完成：${reason}。已保留当前输入，请核对后重试。`;
    return false;
  } finally {
    archiveActionBusy.value = "";
  }
}

async function downloadSettlementApprovalPdfWithCapability(
  settlementId: string,
  body: {
    confirmationPassword: string;
    downloadReason: string;
  }
) {
  const capability = await fetchSettlementActionCapability(settlementId);
  const matchesRequestedSettlement = capability.settlementId === settlementId;
  if (!matchesRequestedSettlement) throw new Error("结算已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes(
    "download_approval_form"
  );
  if (!operationAllowed) throw new Error("当前用户不能下载该结算单");
  return downloadSettlementLatestApprovalPdf(settlementId, body);
}

async function uploadSettlementArchiveWithCapability(
  settlementId: string,
  file: File
) {
  const capability = await fetchSettlementActionCapability(settlementId);
  const matchesRequestedSettlement = capability.settlementId === settlementId;
  if (!matchesRequestedSettlement) throw new Error("结算已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("upload_archive");
  if (!operationAllowed) throw new Error("当前用户不能上传该结算归档文件");
  const uploadedFile = await uploadSettlementArchivePrivateFile(
    settlementId,
    file,
    file.name
  );
  return uploadSettlementArchiveFile(settlementId, { fileId: uploadedFile.id });
}

async function confirmSettlementArchiveWithCapability(
  settlementId: string,
  body: {
    archiveFileId: string;
    confirmationPassword: string;
  }
) {
  const capability = await fetchSettlementActionCapability(settlementId);
  const matchesRequestedSettlement = capability.settlementId === settlementId;
  if (!matchesRequestedSettlement) throw new Error("结算已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("confirm_archive");
  if (!operationAllowed) throw new Error("当前用户不能确认该结算归档");
  return confirmSettlementArchive(settlementId, body);
}

async function regenerateSettlementSignedDocumentWithCapability(
  settlementId: string,
  body: {
    confirmPureRenderingIssue: true;
    reason: string;
    confirmationPassword: string;
  }
) {
  const capability = await fetchSettlementActionCapability(settlementId);
  const matchesRequestedSettlement = capability.settlementId === settlementId;
  if (!matchesRequestedSettlement) throw new Error("结算已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("confirm_archive");
  if (!operationAllowed) throw new Error("当前用户不能重新生成该签章结算单");
  return regenerateSettlementSignedDocument(settlementId, body);
}

async function retrySettlementSignedDocumentWithCapability(settlementId: string) {
  const capability = await fetchSettlementActionCapability(settlementId);
  const matchesRequestedSettlement = capability.settlementId === settlementId;
  if (!matchesRequestedSettlement) throw new Error("结算已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes(
    "retry_signed_document_generation"
  );
  if (!operationAllowed) throw new Error("当前用户不能重试生成该签章结算单");
  return retrySettlementSignedDocumentGeneration(settlementId);
}

async function generateSettlementPdfArchiveWithCapability(settlementId: string) {
  const capability = await fetchSettlementActionCapability(settlementId);
  const matchesRequestedSettlement = capability.settlementId === settlementId;
  if (!matchesRequestedSettlement) throw new Error("结算已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes(
    "generate_pdf_archive"
  );
  if (!operationAllowed) throw new Error("当前用户不能生成该结算 PDF 归档");
  return generateSettlementPdfArchive(settlementId);
}

async function downloadSettlementPrivateFileWithCapability(
  fileId: string,
  body: { confirmationPassword: string; downloadReason: string }
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("文件下载权限已变化，请刷新详情后重试");
  return createPrivateFileDownloadTicket(fileId, body);
}

async function submitSettlementArchiveUpload() {
  await runArchiveAction("upload", async () => {
    const file = selectedSettlementArchiveFile.value;
    if (!file) throw new Error("签章结算单文件不能为空");
    const result = await uploadSettlementArchiveWithCapability(
      currentSettlementId(),
      file
    );
    settlementArchiveForm.archiveFileId = returnedId(result);
    settlementArchiveUploadFiles.value = [];
  });
}

function requestSettlementArchiveConfirmation() {
  try {
    currentSettlementId();
    requiredText(settlementArchiveForm.archiveFileId, "归档文件");
  } catch (error) {
    setActionError(error, "确认归档信息不完整，请修正后重试。");
    return;
  }
  openSensitiveAction("archiveConfirm", {
    title: "确认结算归档？",
    description: "确认后当前结算将生效，并允许基于该结算发起付款申请。",
    confirmText: "确认归档并生效",
    requirePassword: true
  });
}

async function retrySettlementSignatureGeneration() {
  if (!isSettlementActionEnabled("retry_signed_document_generation")) return;
  await runArchiveAction("generationRetry", () =>
    retrySettlementSignedDocumentWithCapability(currentSettlementId())
  );
}

function requestSettlementSignatureRegeneration() {
  if (!canRegenerateSettlementSignatureEvidence.value) return;
  openSensitiveAction("generationRegeneration", {
    title: "仅修复渲染问题并重新生成？",
    description:
      "此操作只适用于错页、错位或签名显示异常等纯渲染问题，不会改变乙方原件、结算事实或审批结果。",
    confirmText: "确认重新生成",
    requireReason: true,
    requirePassword: true,
    reasonLabel: "渲染问题说明"
  });
}

function requestApprovalFormDownload() {
  try {
    currentSettlementId();
  } catch (error) {
    setActionError(error, "无法下载结算单，请刷新后重试。");
    return;
  }
  openSensitiveAction("approvalFormDownload", {
    title: "确认下载结算审批单？",
    description: "系统将校验当前密码，并记录下载人、单据、原因和下载时间。",
    confirmText: "确认下载",
    requireReason: true,
    requirePassword: true,
    reasonLabel: "下载原因"
  });
}

function requestSettlementFileDownload() {
  try {
    requiredText(settlementArchiveForm.downloadFileId, "结算归档文件");
  } catch (error) {
    setActionError(error, "请选择结算归档文件后重试。");
    return;
  }
  openSensitiveAction("fileDownload", {
    title: "确认下载敏感结算文件？",
    description: "系统将校验当前单据可见权限，签发短时效下载链接，并记录文件、单据和访问审计。",
    confirmText: "确认下载"
  });
}

function requestGovernedSettlementFileDownload(fileId: string) {
  settlementArchiveForm.downloadFileId = fileId;
  requestSettlementFileDownload();
}

async function executeSensitiveAction(values: { reason: string; password: string }) {
  sensitiveAction.error = "";
  let succeeded = false;
  try {
    switch (sensitiveAction.kind) {
      case "approvalFormDownload":
        succeeded = await runArchiveAction("approvalForm", () =>
          downloadSettlementApprovalPdfWithCapability(currentSettlementId(), {
            confirmationPassword: values.password,
            downloadReason: values.reason
          })
        );
        break;
      case "archiveConfirm":
        succeeded = await runArchiveAction("confirm", () =>
          confirmSettlementArchiveWithCapability(currentSettlementId(), {
            archiveFileId: requiredText(settlementArchiveForm.archiveFileId, "归档文件"),
            confirmationPassword: values.password
          })
        );
        break;
      case "generationRegeneration":
        succeeded = await runArchiveAction("regeneration", () =>
          regenerateSettlementSignedDocumentWithCapability(currentSettlementId(), {
            confirmPureRenderingIssue: true,
            reason: values.reason,
            confirmationPassword: values.password
          })
        );
        break;
      case "fileDownload":
        succeeded = await performSettlementFileDownload(values);
        break;
      default:
        throw new Error("未识别的结算操作，请关闭对话框后重试");
    }
  } catch (error) {
    setActionError(error, "操作未完成，请刷新后重试。");
  }

  if (succeeded) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    return;
  }
  sensitiveAction.error = archiveActionMessage.value || "操作未完成，请核对信息后重试。";
}

async function performSettlementFileDownload(values: { reason: string; password: string }) {
  const fileId = requiredText(settlementArchiveForm.downloadFileId, "结算归档文件");
  return runArchiveAction("download", async () => {
    const ticket = await downloadSettlementPrivateFileWithCapability(fileId, {
      confirmationPassword: values.password,
      downloadReason: values.reason
    });
    window.open(apiDownloadUrl(ticket.downloadUrl), "_blank", "noopener");
  });
}

async function submitSettlementPdfGeneration() {
  await runArchiveAction("pdf", () =>
    generateSettlementPdfArchiveWithCapability(currentSettlementId())
  );
}

async function downloadSettlementDraft() {
  await runArchiveAction("draftExcel", () => downloadSettlementDraftExcel(currentSettlementId()));
}

async function downloadSettlementAttachment(templateKey: string) {
  await runArchiveAction(`attachmentTemplate:${templateKey}`, () =>
    downloadSettlementAttachmentTemplate(currentSettlementId(), templateKey)
  );
}

function tagTheme(tone: SettlementDetailTone | CoreFlowTone) {
  return tone;
}

function frozenSnapshotDraft(snapshot: BusinessEntryFrozenSnapshot): BusinessEntryDraftPayload {
  return {
    sceneKey: snapshot.sceneKey,
    definitionVersion: snapshot.definitionVersion,
    target: snapshot.target,
    expectedRevision: snapshot.revision,
    values: snapshot.values
  };
}

function formatFrozenAt(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

onMounted(() => {
  void reloadSettlementDetail();
});

onBeforeUnmount(() => {
  settlementDetailRequestId += 1;
  clearSettlementDetailTransientState();
});
</script>

<style scoped>
.settlement-detail-page {
  display: grid;
  container-type: inline-size;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
  max-width: 1320px;
  color: var(--jg-text-strong);
}

.detail-navigation {
  min-width: 0;
  padding: 0 16px;
  background: var(--jg-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  overflow-x: auto;
}

.detail-navigation :deep(.t-tabs__nav-wrap) {
  padding: 0;
}

.detail-navigation :deep(.t-tabs__nav-container::after),
.detail-navigation :deep(.t-tabs__content) {
  display: none;
}

.tab-content {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.content-panel,
.content-panel--plain,
.rule-section {
  min-width: 0;
  padding: 20px 24px;
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-bg-panel);
}

.section-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: var(--jg-border-width-base) solid var(--jg-border);
}

.section-heading h2,
.section-heading p,
.calculation-note,
.business-boundary p,
.detail-loading-skeleton p {
  margin: 0;
}

.section-heading h2 {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--jg-text-strong);
}

.section-heading p {
  margin-top: 4px;
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px 24px;
  margin: 0;
}

.meta-grid > div {
  display: grid;
  align-content: start;
  gap: 4px;
}

.meta-grid dt,
.info-list dt,
.payable-item span {
  color: var(--jg-text-muted);
  font-size: 12px;
  font-weight: 400;
}

.meta-grid dd,
.info-list dd {
  margin: 0;
  color: var(--jg-text-strong);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
}

.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(280px, 0.9fr);
  gap: 0;
  padding: 0;
  overflow: hidden;
}

.entry-history {
  display: grid;
  gap: var(--jg-space-lg);
}

.entry-history__item {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-sm);
}

.entry-history__item > p {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.overview-section {
  min-width: 0;
  padding: 20px 24px;
}

.overview-section + .overview-section {
  border-inline-start: var(--jg-border-width-base) solid var(--jg-border);
  background: var(--jg-bg-muted);
}

.info-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 24px;
  margin: 0;
}

.info-list > div {
  display: grid;
  align-content: start;
  gap: 4px;
}

.info-list dd,
.meta-grid dd {
  overflow-wrap: anywhere;
}

.flow-list {
  display: grid;
  gap: 0;
}

.flow-row {
  display: grid;
  grid-template-columns: var(--jg-layout-detail-flow-marker-width) minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 6px 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-border);
  font-size: 13px;
  color: var(--jg-text-strong);
}

.flow-row:last-child {
  border-bottom: 0;
}

.flow-dot {
  width: var(--jg-layout-dot-sm);
  height: var(--jg-layout-dot-sm);
  border-radius: 50%;
  background: var(--jg-color-text-muted);
}

.flow-dot--primary {
  background: var(--jg-color-brand);
}

.flow-dot--warning {
  background: var(--jg-color-warning);
}

.flow-dot--danger {
  background: var(--jg-color-danger);
}

.flow-dot--success {
  background: var(--jg-color-success);
}

.payable-calculation {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-muted);
  overflow: hidden;
  font-variant-numeric: tabular-nums;
}

.payable-item {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payable-item span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payable-item:last-child {
  border-right: 0;
  border-inline-start: var(--jg-border-width-accent) solid var(--jg-color-brand);
  background: var(--jg-color-bg-surface);
}

.payable-item strong {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  line-height: 1.25;
  white-space: nowrap;
}

.tone-primary {
  color: var(--jg-color-brand);
}

.tone-warning {
  color: var(--jg-color-warning);
}

.tone-danger {
  color: var(--jg-color-danger);
}

.tone-success {
  color: var(--jg-color-success);
}

.calculation-note {
  margin-top: 12px;
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.business-boundary {
  display: grid;
  grid-template-columns: var(--jg-border-width-accent) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-brand-soft);
}

.business-boundary > span {
  width: var(--jg-border-width-accent);
  height: 100%;
  min-height: var(--jg-layout-dot-md);
  background: var(--jg-color-brand);
}

.business-boundary strong,
.business-boundary p,
.rule-list {
  font-size: var(--jg-font-size-body);
}

.business-boundary p {
  color: var(--jg-color-text-secondary);
}

.rule-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-xl);
  margin: 0;
  padding-left: var(--jg-space-section);
  color: var(--jg-color-text-secondary);
}

.action-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-detail-action-min-width), 1fr));
  gap: var(--jg-space-lg);
  margin-top: var(--jg-space-lg);
}

.action-group,
.action-fields,
.action-field,
.self-review-field {
  display: grid;
  gap: var(--jg-space-sm);
}

.action-group {
  align-content: start;
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.action-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.action-title strong {
  font-size: var(--jg-font-size-body);
}

.action-title span,
.action-field > small,
.template-actions > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.action-fields {
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-detail-action-field-min-width), 1fr));
}

.action-field--wide {
  grid-column: 1 / -1;
}

.action-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.action-field b {
  color: var(--jg-color-danger);
}

.action-buttons,
.template-actions,
.chain-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.action-buttons--end {
  justify-content: flex-end;
}

.template-actions {
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.table-panel {
  padding-right: 0;
  padding-left: 0;
  overflow: hidden;
}

.table-panel .section-heading {
  padding: 0 var(--jg-space-lg);
}

.table-panel :deep(.t-table__content) {
  overflow-x: auto;
}

.table-panel :deep(.t-table th) {
  height: var(--jg-layout-table-row-height);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-table-secondary);
}

.table-panel :deep(.t-table td) {
  height: var(--jg-layout-table-row-height);
  font-size: var(--jg-font-size-table-secondary);
}

.detail-loading-skeleton {
  display: grid;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg) 0;
}

.detail-loading-skeleton__tabs {
  display: flex;
  gap: var(--jg-space-xl);
  padding-bottom: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.detail-loading-skeleton__tabs span,
.detail-loading-skeleton__title,
.detail-loading-skeleton__text,
.detail-loading-skeleton__grid span {
  display: block;
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.detail-loading-skeleton__tabs span {
  width: 72px;
  height: 20px;
}

.detail-loading-skeleton__panel {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.detail-loading-skeleton__title {
  width: 160px;
  height: 22px;
}

.detail-loading-skeleton__text {
  width: min(100%, 440px);
  height: 16px;
}

.detail-loading-skeleton__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
}

.detail-loading-skeleton__grid span {
  height: 68px;
}

.detail-loading-skeleton p {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.dual-status-strip {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  margin-bottom: var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.dual-status-strip__item {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select-input:focus-within),
:deep(.t-textarea:focus-within),
:deep(.t-upload__trigger:focus-visible) {
  outline: 2px solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

@container (max-width: 850px) {
  .meta-grid,
  .info-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .overview-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .overview-section + .overview-section {
    border-inline-start: 0;
    border-top: var(--jg-border-width-base) solid var(--jg-border);
  }
}

@container (max-width: 580px) {
  .meta-grid,
  .info-list {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 980px) {
  .payable-calculation,
  .rule-list,
  .detail-loading-skeleton__grid {
    grid-template-columns: 1fr;
  }

  .payable-item {
    border-right: 0;
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  }

  .payable-item:last-child {
    border-bottom: 0;
  }

  .business-boundary {
    grid-template-columns: var(--jg-border-width-accent) 1fr;
  }

  .business-boundary p {
    grid-column: 2;
  }
}

@media (max-width: 720px) {
  .content-panel,
  .action-group {
    padding: var(--jg-space-md);
  }

  .action-title {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
