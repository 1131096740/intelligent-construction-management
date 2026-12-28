<template>
  <JgApprovalDetailShell
    :class="[
      'settlement-detail-page',
      'jg-responsive-flow',
      { 'settlement-detail-page--has-mobile-primary': Boolean(settlementDetail && isSettlementActionEnabled('confirm_archive')) }
    ]"
    :loading="detailLoading && !settlementDetail"
    loading-label="正在读取结算详情"
    loading-description="正在读取结算、审批、归档与付款关联信息，请稍候。"
    :skeleton-tab-count="settlementDetailTabs.length"
  >
    <template #header>
      <div class="detail-back-bar">
        <t-button
          variant="text"
          size="small"
          @click="goBackToSettlementList"
        >
          ← 返回结算工作台
        </t-button>
      </div>
      <JgDetailHeader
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
        <ApprovalDocumentDownload
          v-if="settlementDetail"
          business-type="settlement"
          :business-id="settlementDetail.settlementId || settlementDetail.id"
          :refresh-key="`${settlementDetail.settlementId || settlementDetail.id}:${settlementDetail.lifecycleUpdatedAt ?? ''}:${settlementDetailHeaderView.status}:${settlementDetail.approvalTimeline.length ?? 0}:${progressRefreshCounter}`"
          @availability-change="headerApprovalDocAvailable = $event.available"
        />
        <t-button
          v-if="!headerApprovalDocAvailable && isSettlementActionEnabled('download_approval_form')"
          variant="outline"
          :loading="archiveActionBusy === 'approvalForm'"
          @click="requestApprovalFormDownload"
        >
          {{ settlementDetail?.availableActions.find(action => action.key === "download_approval_form")?.label ?? "下载审批单 PDF" }}
        </t-button>
        <JgActionButton
          variant="text"
          :disabled="detailLoading || !settlementDetail"
          :disabled-reason="detailLoading ? '正在读取结算详情，请稍候' : !settlementDetail ? '结算详情尚未加载' : ''"
          @click="openChainLink('/audit')"
        >
          审计记录
        </JgActionButton>
      </template>
      </JgDetailHeader>
    </template>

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
      <JgApprovalRiskSummaryCard
        business-type="settlement"
        :business-id="settlementDetail.settlementId || settlementDetail.id"
        :refresh-key="`${settlementDetailHeaderView.status}:${progressRefreshCounter}`"
      />
      <DutySmsStatusPanel
        v-if="settlementDetail.settlementId && canConfirmSettlementArchive && isSettlementActionEnabled('confirm_archive')"
        domain="settlements"
        label="结算归档待办短信"
        :business-id="settlementDetail.settlementId"
      />
      <ApprovalRejectionBanner
        business-type="settlement"
        :business-id="settlementDetail.settlementId || settlementDetail.id"
        :refresh-key="`${settlementDetail.settlementId || settlementDetail.id}:${settlementDetail.lifecycleUpdatedAt}:${settlementDetailHeaderView.status}:${settlementDetail.approvalTimeline.length}:${progressRefreshCounter}`"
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
                <h2>结算核心信息</h2>
              </div>
            </header>
            <dl class="info-list">
              <div v-if="settlementProjectNameView">
                <dt>所属项目</dt>
                <dd>{{ settlementProjectNameView }}</dd>
              </div>
              <div v-if="settlementContractDisplayView">
                <dt>关联合同</dt>
                <dd>
                  <JgBusinessRecordLink
                    v-if="settlementContractLinkRoute"
                    :to="settlementContractLinkRoute"
                    :label="settlementContractDisplayView"
                    :new-tab="true"
                  />
                  <span v-else>{{ settlementContractDisplayView }}</span>
                </dd>
              </div>
              <div v-if="settlementCounterpartyView">
                <dt>相对方</dt>
                <dd>{{ settlementCounterpartyView }}</dd>
              </div>
              <div v-if="settlementApplicantNameView">
                <dt>经办人 / 创建人</dt>
                <dd>{{ settlementApplicantNameView }}</dd>
              </div>
              <div
                v-for="item in settlementCoreMetaItemsView"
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

        <section
          v-if="settlementPayableCalculationView.items.length"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>可付金额关系 <JgBusinessHelp term="可付余额" /></h2>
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
          <p
            v-if="settlementPayableCalculationView.note"
            class="calculation-note"
          >
            {{ settlementPayableCalculationView.note }}
          </p>
        </section>

        <section
          v-if="settlementTaxFactSummaryView.length"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>开票与税率信息</h2>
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

        <section
          v-if="settlementLinesView.length"
          class="content-panel table-panel"
          aria-label="结算明细概览"
        >
          <header class="section-heading">
            <div>
              <h2>结算明细（共 {{ settlementLinesView.length }} 项）</h2>
            </div>
          </header>
          <div
            v-if="!isMobile"
            class="jg-table-region jg-table-region--wide jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              table-layout="fixed"
              :columns="settlementLineColumns"
              :data="settlementLinesView"
              :foot-data="settlementLinesFootData"
            />
          </div>
          <div
            v-else
            class="settlement-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="line in settlementLinesView"
              :key="line.id"
              class="settlement-mobile-card"
            >
              <header class="settlement-mobile-card__head">
                <div class="settlement-mobile-card__title">
                  <t-tag
                    size="small"
                    variant="light"
                    theme="default"
                  >
                    {{ line.sourceLabel }}
                  </t-tag>
                  <strong>{{ line.name }}</strong>
                </div>
                <strong class="settlement-mobile-card__amount">{{ line.taxInclusiveAmount }}</strong>
              </header>
              <dl class="settlement-mobile-card__facts">
                <div>
                  <dt>单位 / 工程量</dt>
                  <dd>{{ line.quantity }} {{ line.unit }}</dd>
                </div>
                <div>
                  <dt>税率</dt>
                  <dd>{{ line.taxRate }}</dd>
                </div>
                <div>
                  <dt>含税单价</dt>
                  <dd>{{ line.taxInclusiveUnitPrice }}</dd>
                </div>
                <div>
                  <dt>不含税单价</dt>
                  <dd>{{ line.taxExclusiveUnitPrice }}</dd>
                </div>
                <div>
                  <dt>不含税金额</dt>
                  <dd>{{ line.taxExclusiveAmount }}</dd>
                </div>
                <div>
                  <dt>税额</dt>
                  <dd>{{ line.taxAmount }}</dd>
                </div>
                <div
                  v-if="line.reason && line.reason !== '—'"
                  class="settlement-mobile-card__wide"
                >
                  <dt>依据/原因</dt>
                  <dd>{{ line.reason }}</dd>
                </div>
                <div
                  v-if="line.overageReason && line.overageReason !== '—'"
                  class="settlement-mobile-card__wide"
                >
                  <dt>框架超量说明</dt>
                  <dd>{{ line.overageReason }}</dd>
                </div>
                <div
                  v-if="line.remark && line.remark !== '—'"
                  class="settlement-mobile-card__wide"
                >
                  <dt>备注</dt>
                  <dd>{{ line.remark }}</dd>
                </div>
              </dl>
            </article>
            <div
              v-if="settlementLinesFootData.length"
              class="settlement-mobile-summary"
            >
              <strong>{{ settlementLinesFootData[0].sourceLabel }}</strong>
              <span>含税 {{ settlementLinesFootData[0].taxInclusiveAmount }} · 不含税 {{ settlementLinesFootData[0].taxExclusiveAmount }} · 税额 {{ settlementLinesFootData[0].taxAmount }}</span>
            </div>
          </div>
        </section>

        <section
          v-if="isGovernedSignatureFlow"
          class="content-panel"
          aria-label="结算附件与凭证资料"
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

        <template v-else>
          <section
            v-if="hasSettlementArchiveActions"
            class="content-panel"
            aria-label="结算归档办理"
          >
            <header class="section-heading">
              <div>
                <h2>归档办理</h2>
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
                    v-if="canDownloadSettlementDraftExcel"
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
                  <strong>结算归档文件下载</strong>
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
            class="content-panel"
            aria-label="结算附件与凭证资料"
          >
            <header class="section-heading">
              <div>
                <h2>结算附件与归档资料（{{ settlementArchiveFilesView.length }} 份）</h2>
              </div>
            </header>
            <JgAttachmentPanel
              v-if="settlementArchiveFilesView.length"
              :files="settlementArchiveFilesView"
            />
            <JgResultState
              v-else
              empty-title="暂无归档资料"
              empty-description="归档文件上传并关联后，将在此显示文件状态和下载能力。"
            />
          </section>
        </template>
      </section>

      <section
        v-else
        class="tab-content"
        aria-label="关联付款与回收台账"
      >
        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>付款执行规则</h2>
            </div>
          </header>
          <div
            v-if="!isMobile && settlementPaymentRulesView.length"
            class="jg-table-region jg-table-region--standard jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              table-layout="fixed"
              :columns="settlementPaymentRuleColumns"
              :data="settlementPaymentRulesView"
            />
          </div>
          <div
            v-else-if="isMobile && settlementPaymentRulesView.length"
            class="settlement-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="rule in settlementPaymentRulesView"
              :key="rule.id"
              class="settlement-mobile-card"
            >
              <header class="settlement-mobile-card__head">
                <strong>{{ rule.stage }}</strong>
                <t-tag
                  size="small"
                  variant="light"
                  theme="default"
                >
                  {{ rule.paymentRequestStatus }}
                </t-tag>
              </header>
              <dl class="settlement-mobile-card__facts">
                <div>
                  <dt>付款比例</dt>
                  <dd>{{ rule.ratio }}</dd>
                </div>
                <div>
                  <dt>付款账期</dt>
                  <dd>{{ rule.accountPeriod }}</dd>
                </div>
                <div>
                  <dt>发票要求</dt>
                  <dd>{{ rule.invoiceRequirement }}</dd>
                </div>
                <div class="settlement-mobile-card__wide">
                  <dt>触发条件</dt>
                  <dd>{{ rule.triggerCondition }}</dd>
                </div>
              </dl>
            </article>
          </div>
          <JgResultState
            v-else
            empty-title="暂无付款规则"
            empty-description="当前结算没有可展示的付款阶段记录。"
          />
        </section>

        <section
          v-if="showRecoveryLedgerPanel"
          class="content-panel"
          aria-label="结算回收台账"
        >
          <SettlementRecoveryLedgerPanel
            :settlement-id="settlementDetail.settlementId || settlementDetail.id"
            :can-record="canRecordSettlementRecovery"
            :download-busy="archiveActionBusy === 'download'"
            @download="requestGovernedSettlementFileDownload"
          />
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>关联业务单据</h2>
            </div>
          </header>
          <div class="chain-links">
            <JgBusinessRecordLink
              v-for="link in settlementDetailChainLinksView"
              :key="link.to"
              :to="link.to"
              :label="link.label"
              :new-tab="true"
            />
          </div>
        </section>
      </section>

      <ApprovalProgressPanel
        business-type="settlement"
        :business-id="settlementDetail.settlementId || settlementDetail.id"
        :refresh-key="`${settlementDetail.settlementId || settlementDetail.id}:${settlementDetail.lifecycleUpdatedAt ?? ''}:${settlementDetailHeaderView.status}:${settlementDetail.approvalTimeline.length ?? 0}:${progressRefreshCounter}`"
        :fallback-to-viewable="true"
        @loaded="latestApprovalFlow = $event"
      />
      <ApprovalProgressPanel
        v-if="showSettlementArchiveProgress"
        business-type="settlement_archive"
        :business-id="settlementDetail.settlementId || settlementDetail.id"
        :refresh-key="`${settlementDetail.settlementId || settlementDetail.id}:archive:${settlementDetail.lifecycleUpdatedAt ?? ''}:${settlementDetailHeaderView.status}:${progressRefreshCounter}`"
        :fallback-to-viewable="true"
      />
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
      :error-code="sensitiveAction.errorCode"
      @confirm="executeSensitiveAction"
    />
    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="Boolean(settlementDetail && isSettlementActionEnabled('confirm_archive'))"
        summary-label="结算归档生效确认"
        primary-label="确认结算归档"
        :show-secondary="false"
        :primary-loading="archiveActionBusy === 'confirm'"
        @primary="requestSettlementArchiveConfirmation"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<script setup lang="ts">
import {
  canCreatePaymentFromSettlementStatus,
  canPerform,
  isSettlementPendingArchiveStatus,
  normalizeSettlementStatus,
  type CoreFlowTone,
  type SettlementDetailReadModel
} from "@jiangkong/shared-domain";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import {
  useContinuousApprovalStore,
  type ContinuousApprovalCompletionContext
} from "../../stores/continuous-approval.store";
import { formatContractVersionLabel } from "../contracts/contract-labels";
import { formatTenThousandthsBigIntYuan, sumDisplayAmountsScaled } from "../../lib/ledger-totals";
import type { UploadFile } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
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
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgAttachmentPanel from "../../components/JgAttachmentPanel.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { toastSuccess } from "../../lib/feedback-toast";
import { openRouteInNewTab, openUrlInNewTab } from "../../lib/new-tab-navigation";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import { buildFileUploadSummary } from "../../components/file-upload-summary.config";
import type { SettlementDetailTone } from "./settlement-detail.config";
import {
  buildSettlementDetailHeader,
  formatSettlementPaymentRequestStatus,
  formatSettlementTriggerCondition,
  isGovernedSettlementSignatureFlow,
  isSettlementDraftExcelAvailable,
  isSettlementNonPayable,
  isSettlementRemainingRequestableExhausted,
  sanitizeSettlementCodeDisplay,
  settlementNoPayableMessage,
  settlementAttachmentTemplates,
  settlementDetailTabs,
  settlementLineColumns,
  settlementOverviewBaseInfo,
  settlementPaymentRuleColumns,
  settlementSignatureGenerationState
} from "./settlement-detail.config";
import SettlementSignatureEvidencePanel from "./components/SettlementSignatureEvidencePanel.vue";
import SettlementRecoveryLedgerPanel from "./components/SettlementRecoveryLedgerPanel.vue";

type SettlementDetailWithEnhancedFields = SettlementDetailReadModel & {
  projectName?: string | null;
  contractId?: string | null;
  contractCode?: string | null;
  contractName?: string | null;
  counterpartyName?: string | null;
  applicantName?: string | null;
  isFinalSettlement?: boolean | null;
};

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
  errorCode: string | null;
}

const route = useRoute();
const progressRefreshCounter = ref(0);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const router = useRouter();
const auth = useAuthStore();
const isMobile = useCompactViewport();

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifySettlementContinuousApprovalCompleted(
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      businessType: "settlement",
      businessId: settlementDetail.value?.settlementId || settlementDetail.value?.id || routeSettlementId(),
      routeFullPath: route.fullPath,
      ...context
    },
    { userId: auth.user?.id }
  );
}

async function checkSettlementActionStolenError(
  error: unknown,
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return { handledAsStolen: false, errorMessage: formatUnknownApiError(error, "操作失败") };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    businessType: "settlement",
    businessId: settlementDetail.value?.settlementId || settlementDetail.value?.id || routeSettlementId(),
    routeFullPath: route.fullPath,
    ...context
  });
}
const settlementDetail = ref<SettlementDetailWithEnhancedFields | null>(null);
const detailLoading = ref(false);
const settlementDetailLoadError = ref("");
const settlementDetailLoadErrorStatus = ref<number | null>(null);
const activeTab = ref("overview");
const archiveActionBusy = ref("");
const headerApprovalDocAvailable = ref(false);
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
  error: "",
  errorCode: null
});
const settlementArchiveForm = reactive({
  archiveFileId: "",
  downloadFileId: ""
});

const settlementDetailMetaView = computed(() => settlementDetail.value?.meta ?? []);
const settlementBaseInfoView = computed(() => settlementDetail.value?.baseInfo ?? []);
const settlementProjectNameView = computed(() =>
  settlementDetail.value?.projectName?.trim() ||
  settlementBaseInfoView.value.find((item) => ["所属项目", "项目", "项目名称"].includes(item.label))?.value?.trim() ||
  ""
);
const settlementContractCodeView = computed(() => {
  const direct = settlementDetail.value?.contractCode?.trim();
  if (direct) return direct;
  const fromBase = settlementBaseInfoView.value.find((item) => item.label === "关联合同")?.value?.trim() ?? "";
  return fromBase.includes(" · ") ? fromBase.split(" · ")[0].trim() : "";
});
const settlementContractDisplayView = computed(() => {
  const code = settlementDetail.value?.contractCode?.trim() || "";
  const name = settlementDetail.value?.contractName?.trim() || "";
  if (code && name) return `${code} · ${name}`;
  if (name) return name;
  if (code) return code;
  return settlementBaseInfoView.value.find((item) => item.label === "关联合同")?.value?.trim() || "";
});
const settlementCounterpartyView = computed(() =>
  settlementDetail.value?.counterpartyName?.trim() ||
  settlementBaseInfoView.value.find((item) => ["相对方", "合作单位", "乙方"].includes(item.label))?.value?.trim() ||
  ""
);
const settlementApplicantNameView = computed(() => {
  const direct = settlementDetail.value?.applicantName?.trim();
  if (direct) return direct;
  const fromFlow =
    latestApprovalFlow.value?.applicantName?.trim() ||
    latestApprovalFlow.value?.handlerName?.trim() ||
    latestApprovalFlow.value?.applicant?.name?.trim();
  if (fromFlow) return fromFlow;
  const fromBase = settlementBaseInfoView.value.find((item) => ["创建人", "经办人", "申请人"].includes(item.label))?.value?.trim() ?? "";
  if (fromBase && !["项目经理", "合同部"].includes(fromBase)) return fromBase;
  return fromBase;
});
const settlementCoreMetaItemsView = computed(() =>
  settlementDetailMetaView.value
    .filter((item) => !["当前状态", "责任部门", "下一步动作", "付款条款版本"].includes(item.label))
    .map((item) =>
      item.label === "关联合同版本"
        ? { ...item, label: "依据合同", value: formatContractVersionLabel(item.value) }
        : item
    )
    .filter((item) => !(item.label === "依据合同" && item.value === "原合同" && settlementContractDisplayView.value))
);
const settlementBaseInfoUniqueView = computed(() =>
  settlementOverviewBaseInfo(settlementBaseInfoView.value)
    .filter((item) => !["所属项目", "项目", "项目名称", "关联合同", "相对方", "合作单位", "乙方", "创建人", "经办人", "申请人"].includes(item.label))
    .map((item) => {
      if (item.label === "是否最终结算" && typeof settlementDetail.value?.isFinalSettlement === "boolean") {
        return { ...item, value: settlementDetail.value.isFinalSettlement ? "是" : "否" };
      }
      return {
        ...item,
        value: sanitizeSettlementCodeDisplay(item.value, settlementContractCodeView.value, item.value)
      };
    })
);
const settlementFlowPendingHandlerNames = computed(() => {
  const flow = latestApprovalFlow.value;
  if (!flow) return [];
  if (["approved", "rejected", "returned", "returned_to_applicant", "withdrawn", "abandoned", "voided"].includes(flow.status)) {
    return [];
  }
  if (flow.currentHandlerNames?.length) {
    return flow.currentHandlerNames.map((name) => name.trim()).filter(Boolean);
  }
  if (flow.pendingRecipients?.length) {
    return flow.pendingRecipients.map((person) => person.name.trim()).filter(Boolean);
  }
  return [];
});

const settlementDetailHeaderView = computed(() => {
  const routeCode = sanitizeSettlementCodeDisplay(String(route.params.settlementId ?? ""), settlementContractCodeView.value, "—");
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
  const header = buildSettlementDetailHeader(
    routeCode,
    settlementDetail.value.title,
    settlementDetailMetaView.value,
    settlementBaseInfoView.value,
    {
      applicantName: settlementApplicantNameView.value || null,
      currentHandlerNames: settlementFlowPendingHandlerNames.value,
      currentNodeName: latestApprovalFlow.value?.currentNodeName ?? null,
      contractCode: settlementContractCodeView.value || null
    }
  );
  const createPaymentRequestedAsNextStep =
    settlementDetail.value.primaryAction === "create_payment" ||
    settlementDetail.value.availableActions.some(
      (action) => action.key === "create_payment" && action.enabled
    );
  const nextStep =
    (settlementNonPayableState.value !== null || settlementRemainingRequestableExhausted.value) &&
    createPaymentRequestedAsNextStep
      ? settlementNoPayableReason.value
      : header.nextStep;
  return {
    ...header,
    businessCode: sanitizeSettlementCodeDisplay(header.businessCode, settlementContractCodeView.value, "—"),
    nextStep
  };
});
usePageTitle(
  () =>
    settlementDetail.value
      ? buildRecordPageTitle({
          code: settlementDetailHeaderView.value.businessCode,
          name: settlementDetailHeaderView.value.title,
          fallback: "结算详情"
        })
      : "结算详情",
  { fallback: "结算详情" }
);
const settlementEffectivenessStepsView = computed(() =>
  (settlementDetail.value?.effectivenessSteps ?? []).map((step) =>
    isGovernedSignatureFlow.value && step.label === "签字盖章归档上传"
      ? { ...step, label: "最终内部签名合成件", status: step.status === "已上传" ? "已归档留存" : step.status }
      : step
  )
);
const settlementTaxFactSummaryView = computed(() => settlementDetail.value?.taxFactSummary ?? []);
const settlementPaymentRulesView = computed(() =>
  (settlementDetail.value?.paymentRules ?? []).map((rule) => ({
    ...rule,
    triggerCondition: formatSettlementTriggerCondition(rule.triggerCondition),
    paymentRequestStatus: formatSettlementPaymentRequestStatus(rule.paymentRequestStatus)
  }))
);
const settlementPayableCalculationView = computed(() => settlementDetail.value?.payableCalculation ?? {
  items: [],
  note: "详情读取成功后显示本期可付金额、已申请付款、已实付和剩余可申请金额。"
});
const settlementNonPayableState = computed<"negative" | "zero" | null>(() => {
  const payableState = settlementDetail.value?.paymentEligibility?.payableState;
  if (payableState === "non_payable_negative") return "negative";
  if (payableState === "non_payable_zero") return "zero";
  if (payableState === "available" || payableState === "exhausted") return null;
  return isSettlementNonPayable(settlementPayableCalculationView.value.items);
});
const settlementRemainingRequestableExhausted = computed(() => {
  const payableState = settlementDetail.value?.paymentEligibility?.payableState;
  if (payableState !== undefined) return payableState === "exhausted";
  return isSettlementRemainingRequestableExhausted(settlementPayableCalculationView.value.items);
});
const settlementNoPayableReason = computed(() =>
  settlementNoPayableMessage(
    settlementPayableCalculationView.value.items,
    settlementDetail.value?.paymentEligibility
  )
);
const settlementLinesView = computed(() => settlementDetail.value?.settlementLines ?? []);
const settlementLinesFootData = computed(() => {
  const lines = settlementLinesView.value;
  if (!lines.length) return [];
  const inclusive = sumDisplayAmountsScaled(lines.map((line) => line.taxInclusiveAmount));
  const exclusive = sumDisplayAmountsScaled(lines.map((line) => line.taxExclusiveAmount));
  const tax = sumDisplayAmountsScaled(lines.map((line) => line.taxAmount));
  return [
    {
      sourceLabel: `合计（${lines.length} 项）`,
      taxInclusiveAmount:
        inclusive.count > 0 ? formatTenThousandthsBigIntYuan(inclusive.totalTenThousandths) : "—",
      taxExclusiveAmount:
        exclusive.count > 0 ? formatTenThousandthsBigIntYuan(exclusive.totalTenThousandths) : "—",
      taxAmount: tax.count > 0 ? formatTenThousandthsBigIntYuan(tax.totalTenThousandths) : "—"
    }
  ];
});
const settlementPaymentBlockMessageView = computed(() => {
  const detail = settlementDetail.value;
  const rawMessage = detail?.paymentBlockMessage ?? "详情读取成功后显示付款申请规则。";
  if (detail?.paymentEligibility) {
    if (detail.paymentBlockMessage.trim()) return detail.paymentBlockMessage;
    return detail.paymentEligibility.blocked ? settlementNoPayableReason.value : rawMessage;
  }
  const hasPayableRestriction =
    settlementNonPayableState.value !== null || settlementRemainingRequestableExhausted.value;
  const legacyCreatePaymentOpen =
    detail?.primaryAction === "create_payment" ||
    detail?.availableActions.some((action) => action.key === "create_payment" && action.enabled) === true ||
    (detail?.status !== undefined &&
      canCreatePaymentFromSettlementStatus(normalizeSettlementStatus(detail.status)));
  if (hasPayableRestriction && legacyCreatePaymentOpen) {
    return settlementNoPayableReason.value;
  }
  return rawMessage;
});
const settlementPaymentBlocked = computed(() => {
  const detail = settlementDetail.value;
  if (!detail) return true;
  if (detail.paymentEligibility) {
    return detail.paymentEligibility.blocked;
  }
  if (settlementNonPayableState.value !== null || settlementRemainingRequestableExhausted.value) {
    return true;
  }
  if (detail.status) {
    return !canCreatePaymentFromSettlementStatus(normalizeSettlementStatus(detail.status));
  }
  const createPaymentAction = detail.availableActions.find(
    (action) => action.key === "create_payment"
  );
  return createPaymentAction ? !createPaymentAction.enabled : true;
});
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
const settlementContractLinkRoute = computed(() => {
  const fromChain = settlementDetailChainLinksView.value.find(
    (link) => link.to.startsWith("/contracts/") || link.to.startsWith("/合同管理/")
  );
  if (fromChain) return fromChain.to;
  if (settlementDetail.value?.contractId) {
    return `/合同管理/${encodeURIComponent(settlementDetail.value.contractId)}`;
  }
  return null;
});
const showSettlementArchiveProgress = computed(() => {
  const detail = settlementDetail.value;
  if (!detail) return false;
  if (typeof detail.archiveProgressVisible === "boolean") {
    return detail.archiveProgressVisible || isSettlementActionEnabled("confirm_archive");
  }
  return (
    isSettlementPendingArchiveStatus(detail.status) ||
    detail.status === "approved_pending_archive" ||
    isSettlementActionEnabled("confirm_archive")
  );
});
const showRecoveryLedgerPanel = computed(() =>
  settlementNonPayableState.value === "negative" || canRecordSettlementRecovery.value
);
const hasSettlementArchiveActions = computed(() =>
  showSettlementFileActions.value ||
  isSettlementActionEnabled("upload_archive") ||
  isSettlementActionEnabled("confirm_archive") ||
  isSettlementActionEnabled("download_archive")
);
const settlementArchiveFilesView = computed(() =>
  (settlementDetail.value?.archiveFiles ?? []).map((file) => ({
    ...file,
    businessRef: settlementDetail.value?.id ?? "当前结算"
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
  isGovernedSettlementSignatureFlow(settlementDetail.value)
);
const settlementSignatureGenerationStateView = computed(() =>
  settlementSignatureGenerationState(
    settlementDetail.value?.archiveFiles ?? [],
    settlementDetail.value?.availableActions ?? [],
    {
      signatureGenerationState: settlementDetail.value?.signatureGenerationState,
      status: settlementDetail.value?.status
    }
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
const settlementAvailableActionsView = computed(() =>
  (settlementDetail.value?.availableActions ?? []).map((action) =>
    (settlementNonPayableState.value !== null || settlementRemainingRequestableExhausted.value) &&
    action.key === "create_payment"
      ? {
          ...action,
          enabled: false,
          disabledReason: settlementNoPayableReason.value
        }
      : action
  )
);
const settlementActionByKey = computed(() =>
  new Map(settlementAvailableActionsView.value.map((action) => [action.key, action]))
);
const canRegenerateSettlementSignatureEvidence = computed(() =>
  isSettlementActionEnabled("confirm_archive") &&
  settlementSignatureGenerationStateView.value === "completed"
);
const settlementHeaderPrimaryAction = computed(() => {
  const primaryAction = settlementDetail.value?.primaryAction;
  if (!primaryAction) return null;
  if (
    (settlementNonPayableState.value !== null || settlementRemainingRequestableExhausted.value) &&
    primaryAction === "create_payment"
  ) {
    return null;
  }
  const action = settlementActionByKey.value.get(primaryAction);
  return action?.enabled ? action : null;
});
const canRunSettlementAction = computed(() => Boolean(settlementDetail.value?.settlementId));
const canDownloadSettlementDraftExcel = computed(
  () =>
    canRunSettlementAction.value &&
    isSettlementDraftExcelAvailable({
      draftExcelAvailable: settlementDetail.value?.draftExcelAvailable,
      status: settlementDetail.value?.status
    })
);
const userRoleKeys = computed(() => [
  ...(auth.user?.roleKeys ?? []),
  ...(auth.user?.globalRoleKeys ?? [])
]);
const canUploadSettlementArchive = computed(() =>
  canPerform("settlement.archive.upload", userRoleKeys.value)
);
const canConfirmSettlementArchive = computed(() =>
  canPerform("settlement.archive.confirm", userRoleKeys.value)
);
const canRecordSettlementRecovery = computed(() =>
  userRoleKeys.value.includes("finance_staff")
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
  settlementDetailLoadErrorStatus.value === 403 ? "permission" : "error"
);
const actionFeedbackState = computed<"success" | "error">(() =>
  archiveActionMessageTone.value === "success" ? "success" : "error"
);

function isSettlementActionEnabled(key: string) {
  if ((key === "upload_archive" || key === "generate_pdf_archive") && !canUploadSettlementArchive.value) {
    return false;
  }
  if ((key === "confirm_archive" || key === "retry_signed_document_generation") && !canConfirmSettlementArchive.value) {
    return false;
  }
  return settlementActionByKey.value.get(key)?.enabled ?? false;
}

function buttonTheme(key: string) {
  return settlementDetail.value?.primaryAction === key ? "primary" : "default";
}

function buttonVariant(key: string) {
  return settlementDetail.value?.primaryAction === key ? "base" : "outline";
}

function openChainLink(to: string) {
  openRouteInNewTab(router, to);
}

function openPrimaryAction() {
  const action = settlementHeaderPrimaryAction.value;
  if (!action) return;
  if (action.key === "create_payment") {
    openRouteInNewTab(router, "/付款工作台/新建");
    return;
  }
  activeTab.value = "overview";
  requestAnimationFrame(() => {
    document.querySelector('[aria-label="结算归档办理"], [aria-label="结算附件与凭证资料"]')?.scrollIntoView({ block: "start" });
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
    settlementDetailLoadErrorStatus.value = null;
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
    settlementDetailLoadErrorStatus.value =
      typeof (error as { status?: unknown })?.status === "number"
        ? (error as { status: number }).status
        : null;
    const reason = formatUnknownApiError(error, "读取结算详情失败");
    settlementDetailLoadError.value = `未能读取结算详情：${reason}。当前页面数据不能用于业务判断，请确认账号权限和网络状态后重试。`;
    return false;
  } finally {
    if (requestId === settlementDetailRequestId) detailLoading.value = false;
  }
}

watch(activeTab, () => {
  archiveActionMessage.value = "";
});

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
  settlementDetailLoadErrorStatus.value = null;
  activeTab.value = "overview";
  archiveActionMessage.value = "";
  archiveActionBusy.value = "";
  settlementArchiveUploadFiles.value = [];
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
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
    error: "",
    errorCode: null
  });
}

async function runArchiveAction(
  key: string,
  action: () => Promise<unknown>,
  options: { checkStolenContext?: ContinuousApprovalCompletionContext } = {}
): Promise<{ succeeded: boolean; handledAsStolen: boolean; errorCode: string | null }> {
  archiveActionBusy.value = key;
  archiveActionMessage.value = "";
  try {
    await action();
    await reloadSettlementDetail();
    archiveActionMessageTone.value = "success";
    archiveActionMessage.value = "操作已提交，结算详情已刷新。";
    return { succeeded: true, handledAsStolen: false, errorCode: null };
  } catch (error) {
    if (options.checkStolenContext) {
      const stolenCheck = await checkSettlementActionStolenError(error, options.checkStolenContext);
      if (stolenCheck.handledAsStolen) {
        archiveActionMessageTone.value = "success";
        archiveActionMessage.value = stolenCheck.errorMessage;
        return { succeeded: false, handledAsStolen: true, errorCode: null };
      }
    }
    archiveActionMessageTone.value = "danger";
    const reason = formatUnknownApiError(error, "操作失败");
    archiveActionMessage.value = `操作未完成：${reason}。已保留当前输入，请核对后重试。`;
    return { succeeded: false, handledAsStolen: false, errorCode: extractApiErrorCode(error) };
  } finally {
    archiveActionBusy.value = "";
  }
}

async function runReadOnlyDownloadAction(key: string, action: () => Promise<unknown>) {
  archiveActionBusy.value = key;
  archiveActionMessage.value = "";
  try {
    await action();
    toastSuccess("文件已开始下载");
    return true;
  } catch (error) {
    archiveActionMessageTone.value = "danger";
    const reason = formatUnknownApiError(error, "下载失败");
    archiveActionMessage.value = `下载未完成：${reason}。请核对后重试。`;
    return false;
  } finally {
    archiveActionBusy.value = "";
  }
}

async function downloadSettlementApprovalPdfWithCapability(
  settlementId: string,
  body: {
    confirmationPassword?: string;
    downloadReason?: string;
  } = {}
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
  body: { confirmationPassword?: string; downloadReason?: string } = {}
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

async function requestApprovalFormDownload() {
  try {
    currentSettlementId();
  } catch (error) {
    setActionError(error, "无法下载结算单，请刷新后重试。");
    return;
  }
  await runReadOnlyDownloadAction("approvalForm", () =>
    downloadSettlementApprovalPdfWithCapability(currentSettlementId(), {
      downloadReason: "结算审批单下载"
    })
  );
}

async function requestSettlementFileDownload() {
  try {
    requiredText(settlementArchiveForm.downloadFileId, "结算归档文件");
  } catch (error) {
    setActionError(error, "请选择结算归档文件后重试。");
    return;
  }
  await performSettlementFileDownload();
}

async function requestGovernedSettlementFileDownload(fileId: string) {
  settlementArchiveForm.downloadFileId = fileId;
  await requestSettlementFileDownload();
}

async function executeSensitiveAction(values: { reason: string; password: string }) {
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
  const actionKind = sensitiveAction.kind;
  let result: { succeeded: boolean; handledAsStolen: boolean; errorCode: string | null } = {
    succeeded: false,
    handledAsStolen: false,
    errorCode: null
  };
  let caughtErrorCode: string | null = null;
  try {
    switch (actionKind) {
      case "archiveConfirm":
        result = await runArchiveAction(
          "confirm",
          () =>
            confirmSettlementArchiveWithCapability(currentSettlementId(), {
              archiveFileId: requiredText(settlementArchiveForm.archiveFileId, "归档文件"),
              confirmationPassword: values.password
            }),
          {
            checkStolenContext: {
              action: "confirm_archive",
              businessType: "settlement"
            }
          }
        );
        break;
      case "generationRegeneration":
        result = await runArchiveAction("regeneration", () =>
          regenerateSettlementSignedDocumentWithCapability(currentSettlementId(), {
            confirmPureRenderingIssue: true,
            reason: values.reason,
            confirmationPassword: values.password
          })
        );
        break;
      default:
        throw new Error("未识别的结算操作，请关闭对话框后重试");
    }
  } catch (error) {
    caughtErrorCode = extractApiErrorCode(error);
    setActionError(error, "操作未完成，请刷新后重试。");
  }

  if (result.handledAsStolen) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    sensitiveAction.errorCode = null;
    progressRefreshCounter.value += 1;
    return;
  }

  if (result.succeeded) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    sensitiveAction.errorCode = null;
    progressRefreshCounter.value += 1;
    // 仅业务归档确认完成后上报连审；generationRegeneration 属于渲染修复重生成，不得误触发连审完成
    if (actionKind === "archiveConfirm") {
      await notifySettlementContinuousApprovalCompleted({
        action: "confirm_archive",
        businessType: "settlement"
      });
    }
    return;
  }
  sensitiveAction.error = archiveActionMessage.value || "操作未完成，请核对信息后重试。";
  sensitiveAction.errorCode = caughtErrorCode ?? result.errorCode;
}

async function performSettlementFileDownload() {
  const fileId = requiredText(settlementArchiveForm.downloadFileId, "结算归档文件");
  return runReadOnlyDownloadAction("download", async () => {
    const ticket = await downloadSettlementPrivateFileWithCapability(fileId, {
      downloadReason: "结算归档资料下载"
    });
    openUrlInNewTab(apiDownloadUrl(ticket.downloadUrl));
  });
}

async function submitSettlementPdfGeneration() {
  await runArchiveAction("pdf", () =>
    generateSettlementPdfArchiveWithCapability(currentSettlementId())
  );
}

async function downloadSettlementDraft() {
  await runReadOnlyDownloadAction("draftExcel", () => downloadSettlementDraftExcel(currentSettlementId()));
}

async function downloadSettlementAttachment(templateKey: string) {
  await runReadOnlyDownloadAction(`attachmentTemplate:${templateKey}`, () =>
    downloadSettlementAttachmentTemplate(currentSettlementId(), templateKey)
  );
}

function goBackToSettlementList() {
  const back = typeof window.history.state?.back === "string" ? window.history.state.back : "";
  if (back && back.startsWith("/") && !back.startsWith("//")) {
    router.back();
    return;
  }
  void router.push("/结算工作台");
}

function tagTheme(tone: SettlementDetailTone | CoreFlowTone) {
  return tone;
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
  max-width: min(100%, var(--jg-layout-detail-max-width));
}

.detail-cockpit {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  align-items: start;
  min-width: 0;
}

.detail-cockpit__main,
.detail-cockpit__aside {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  align-content: start;
  min-width: 0;
}

.detail-cockpit__main {
  container: settlement-main / inline-size;
}

@container jg-page (min-width: 960px) {
  .detail-cockpit {
    grid-template-columns: minmax(0, 1.85fr) minmax(320px, 1fr);
  }

  .detail-cockpit__aside {
    position: sticky;
    top: calc(76px + var(--jg-layout-continuous-bar-offset, 0px));
    max-height: calc(100dvh - 96px - var(--jg-layout-continuous-bar-offset, 0px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}

@media (max-width: 767px) {
  .settlement-detail-page--has-mobile-primary :deep(.jg-detail-header__actions > .t-button--theme-primary) {
    display: none;
  }

  .detail-back-bar {
    flex-wrap: wrap;
  }

  .settlement-detail-page :deep(.jg-detail-header__layout) {
    padding: var(--jg-space-md);
    gap: var(--jg-space-sm);
  }

  .settlement-detail-page :deep(.jg-detail-header__actions) {
    width: 100%;
    gap: var(--jg-space-xs);
  }

  .settlement-detail-page :deep(.jg-detail-header__actions > .t-button) {
    flex: 1 1 auto;
    min-width: 0;
  }
}

.rule-section {
  min-width: 0;
  padding: var(--jg-space-lg-plus) var(--jg-space-xl);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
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
  font-size: var(--jg-font-size-meta);
}

.overview-section {
  min-width: 0;
  padding: var(--jg-space-lg-plus) var(--jg-space-xl);
}

.overview-section + .overview-section {
  border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.info-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-lg) var(--jg-space-xl);
  margin: 0;
}

.info-list > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
}

.info-list dt {
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
}

.info-list dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.payable-calculation {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(165px, 1fr));
  gap: var(--jg-border-width-base);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-border);
  font-variant-numeric: tabular-nums;
}

.payable-item {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
}

.payable-item span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payable-item:last-child {
  border-inline-start: var(--jg-border-width-accent) solid var(--jg-color-brand);
  background: var(--jg-color-bg-surface);
}

.payable-item strong {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.calculation-note {
  margin: var(--jg-space-md) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.rule-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-xl);
  margin: 0;
  padding-left: var(--jg-space-section);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.self-review-field {
  display: grid;
  gap: var(--jg-space-sm);
}

.template-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.template-actions > span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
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

.detail-back-bar {
  display: flex;
  align-items: center;
  margin-bottom: var(--jg-space-xs);
}

.settlement-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  min-width: 0;
}

.settlement-mobile-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}

.settlement-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.settlement-mobile-card__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.settlement-mobile-card__amount {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}

.settlement-mobile-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.settlement-mobile-card__facts > div {
  min-width: 0;
}

.settlement-mobile-card__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.settlement-mobile-card__facts dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
}

.settlement-mobile-card__wide {
  grid-column: 1 / -1;
}

.settlement-mobile-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

@container settlement-main (max-width: 850px) {
  .meta-grid,
  .info-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .overview-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .overview-section + .overview-section {
    border-inline-start: 0;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  }
}

@container settlement-main (max-width: 580px) {
  .meta-grid,
  .info-list {
    grid-template-columns: minmax(0, 1fr);
  }
}

.detail-snapshot-collapse summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.detail-snapshot-collapse[open] summary {
  margin-bottom: var(--jg-space-sm);
}

@media (max-width: 1023px) {
  .rule-list {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 767px) {
  .payable-calculation,
  .overview-grid,
  .meta-grid,
  .info-list {
    grid-template-columns: minmax(0, 1fr);
  }

  .overview-section + .overview-section {
    border-inline-start: 0;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  }
}
</style>
