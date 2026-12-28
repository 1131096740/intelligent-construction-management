<template>
  <JgApprovalDetailShell class="project-expense-approval-detail-page jg-responsive-detail">
    <template #header>
      <JgDetailHeader
        collapsible
        :business-code="detail?.code ?? String(route.params.expenseRequestId ?? '项目支出')"
        :title="detail?.title || '项目支出审批详情'"
        :status="detail?.statusLabel || (errorMessage ? '加载失败' : '加载中')"
        :status-tone="headerStatusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="detail?.reason || ''"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="detail?.paymentSubject || '项目经办'"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/项目经营"
        back-label="返回项目经营"
      >
        <template #actions>
          <t-button
            v-if="projectExpenseExecutionEnabled"
            href="#project-expense-execution"
            theme="primary"
          >
            办理实付
          </t-button>
          <t-button
            v-else-if="projectExpenseFinanceEnabled"
            href="#project-expense-finance"
            theme="primary"
          >
            办理入账
          </t-button>
          <t-button
            v-else-if="projectExpenseReviewEnabled"
            href="#project-expense-review"
            theme="primary"
          >
            办理审批
          </t-button>
          <ApprovalDocumentDownload
            v-if="detail"
            business-type="project_expense_request"
            :business-id="String(route.params.expenseRequestId ?? detail.id)"
            :refresh-key="`${detail.id}:${detail.lifecycleUpdatedAt ?? ''}:${detail.status ?? ''}:${detail.approvalTimeline.length ?? 0}`"
          />
          <t-button
            v-if="detail"
            href="#project-expense-progress"
            variant="outline"
          >
            查看审批进度
          </t-button>
          <t-button
            variant="outline"
            @click="goToProjectOperating"
          >
            返回项目经营
          </t-button>
        </template>
      </JgDetailHeader>
    </template>

    <div
      v-if="errorMessage"
      class="expense-detail-error"
    >
      <t-alert
        theme="error"
        :message="errorMessage"
      />
      <div class="expense-detail-error__actions">
        <t-button
          variant="outline"
          @click="goToProjectOperating"
        >
          ← 返回项目经营
        </t-button>
        <t-button
          theme="primary"
          variant="outline"
          @click="goToHome"
        >
          返回首页
        </t-button>
      </div>
    </div>
    <t-card
      v-else-if="!detail"
      title="审批详情"
      :bordered="true"
    >
      正在加载审批详情
    </t-card>

    <template v-else>
      <t-alert
        v-if="actionMessage"
        class="project-expense-action-alert"
        :theme="actionTone"
        :message="actionMessage"
        data-testid="project-expense-action-message"
      />
      <ApprovalRejectionBanner
        business-type="project_expense_request"
        :business-id="String(route.params.expenseRequestId ?? '')"
        :active="['draft', 'rejected', 'returned'].includes(detail.status)"
        :refresh-key="`${detail.id}:${detail.status}`"
      />
      <t-card
        class="section-card"
        title="支出信息"
        :bordered="true"
      >
        <dl class="summary-grid">
          <div>
            <dt>单号</dt><dd>{{ detail.code }}</dd>
          </div>
          <div>
            <dt>状态</dt><dd><JgStatusTag :label="detail.statusLabel" /></dd>
          </div>
          <div>
            <dt>{{ detail.isParallel ? "审批方式" : "当前待办人" }}</dt><dd>{{ sanitizeLedgerDisplayText(detail.currentNodeName, "流程已结束") }}</dd>
          </div>
          <div>
            <dt>费用类型</dt><dd>{{ detail.expenseTypeLabel }} · {{ detail.expenseSubtypeLabel }}</dd>
          </div>
          <div>
            <dt>付款主体</dt><dd>{{ detail.paymentSubject }}</dd>
          </div>
          <div class="summary-amount">
            <dt>申请金额</dt><dd>{{ formatCents(detail.requestedAmountCents) }}</dd>
          </div>
          <div class="summary-amount">
            <dt>批准金额</dt><dd>{{ detail.approvedAmountCents ? formatCents(detail.approvedAmountCents) : "待终审" }}</dd>
          </div>
          <div class="summary-amount">
            <dt>累计实付</dt><dd>{{ formatCents(detail.paidAmountCents) }}</dd>
          </div>
          <div class="summary-amount">
            <dt>已入账金额</dt><dd>{{ formatCents(detail.financeRecordedAmountCents) }}</dd>
          </div>
          <div class="summary-amount">
            <dt>待入账金额</dt><dd>{{ formatCents(detail.financeRemainingAmountCents) }}</dd>
          </div>
          <div v-if="detail.receiptConfirmedAt">
            <dt>收货状态</dt><dd>已确认 · {{ formatDateTime(detail.receiptConfirmedAt) }}</dd>
          </div>
          <div class="summary-wide">
            <dt>付款事由</dt><dd>{{ detail.reason }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        v-if="draftEditEnabled"
        class="section-card"
        title="草稿编辑与重新提交"
        :bordered="true"
      >
        <t-form label-align="top">
          <div class="execution-form">
            <t-form-item label="付款主体" required-mark>
              <t-input
                v-model="draftForm.paymentSubject"
                :disabled="draftSubmitting"
                placeholder="请填写付款主体"
              />
            </t-form-item>
            <t-form-item label="申请金额（元）" required-mark>
              <JgMoneyInput
                v-model="draftForm.requestedAmountYuan"
                unit="yuan"
                aria-label="草稿申请金额"
                :disabled="draftSubmitting"
              />
            </t-form-item>
            <t-form-item label="付款方式" required-mark>
              <t-select
                v-model="draftForm.paymentMethod"
                :options="projectExpensePaymentMethodOptions"
                :disabled="draftSubmitting"
              />
            </t-form-item>
            <t-form-item label="收款方名称">
              <t-input
                v-model="draftForm.counterpartyName"
                :disabled="draftSubmitting"
                placeholder="选填"
              />
            </t-form-item>
            <t-form-item label="账户名称">
              <t-input
                v-model="draftForm.counterpartyAccountName"
                :disabled="draftSubmitting"
                placeholder="选填"
              />
            </t-form-item>
            <t-form-item label="开户银行">
              <t-input
                v-model="draftForm.counterpartyBankName"
                :disabled="draftSubmitting"
                placeholder="选填"
              />
            </t-form-item>
            <t-form-item label="银行账号">
              <t-input
                v-model="draftForm.counterpartyBankAccount"
                :disabled="draftSubmitting"
                placeholder="选填"
              />
            </t-form-item>
            <t-form-item
              class="execution-field--wide"
              label="付款事由"
              required-mark
            >
              <t-textarea
                v-model="draftForm.reason"
                :disabled="draftSubmitting"
                :maxlength="500"
                :autosize="{ minRows: 3, maxRows: 5 }"
                placeholder="请填写付款事由"
              />
            </t-form-item>
          </div>
          <t-alert
            v-if="draftValidationError"
            theme="error"
            :message="draftValidationError"
          />
          <div class="review-buttons">
            <t-button
              v-if="draftActionEnabled('abandon_draft')"
              theme="danger"
              variant="outline"
              :disabled="draftSubmitting"
              @click="openAbandonDraftDialog"
            >
              放弃申请
            </t-button>
            <t-button
              variant="outline"
              :loading="draftSubmitting"
              :disabled="draftSubmitting"
              @click="saveProjectExpenseDraft"
            >
              保存草稿
            </t-button>
            <t-button
              v-if="draftActionEnabled('resubmit')"
              theme="primary"
              :loading="draftSubmitting"
              :disabled="draftSubmitting"
              @click="saveAndResubmitProjectExpenseDraft"
            >
              重新提交审批
            </t-button>
          </div>
        </t-form>
      </t-card>

      <SensitiveActionDialog
        v-model="abandonDialogVisible"
        title="放弃项目支出草稿"
        description="放弃后本单据将转为已作废历史记录，不再进入审批或台账待付，确认放弃？"
        confirm-text="确认放弃"
        confirm-theme="danger"
        :require-reason="false"
        reason-label="放弃原因（选填）"
        :loading="draftSubmitting"
        :error="abandonDialogError"
        @confirm="confirmAbandonDraft"
        @cancel="abandonDialogError = ''"
      />

      <t-card
        v-if="withdrawalEnabled || voidActionEnabled"
        class="section-card"
        title="申请处理"
        :bordered="true"
      >
        <div class="review-buttons">
          <t-button
            v-if="withdrawalEnabled"
            variant="outline"
            :disabled="withdrawalSubmitting"
            @click="openProjectExpenseWithdrawal"
          >
            撤回项目支出申请
          </t-button>
          <t-button
            v-if="voidActionEnabled"
            theme="danger"
            variant="outline"
            :disabled="voidSubmitting"
            @click="openVoidDialog"
          >
            作废申请
          </t-button>
        </div>
      </t-card>

      <SensitiveActionDialog
        v-if="voidActionEnabled"
        v-model="voidDialogVisible"
        title="确认作废项目支出申请？"
        description="作废后将保留审批、金额与审计历史，不会删除业务记录。"
        confirm-text="确认作废"
        confirm-theme="danger"
        require-reason
        reason-label="作废原因"
        reason-placeholder="请填写作废原因"
        :loading="voidSubmitting"
        :error="voidDialogError"
        @confirm="confirmVoidProjectExpense"
        @cancel="voidDialogError = ''"
      />

      <ApprovalWithdrawDialog
        v-if="projectExpenseWithdrawalActionEnabled('withdraw') && withdrawalConfirmation.visible"
        :key="`project-expense-withdraw-${withdrawalDialogGeneration}`"
        :visible="withdrawalConfirmation.visible"
        title="确认撤回项目支出申请"
        :facts="withdrawalDialogFacts"
        extra-hint="撤回后本次申请占用的融资/资金额度将立即释放。"
        :loading="withdrawalSubmitting"
        :error="withdrawalConfirmation.error"
        @update:visible="(val) => { if (!val) cancelProjectExpenseWithdrawal(); }"
        @confirm="confirmProjectExpenseWithdrawal"
        @cancel="cancelProjectExpenseWithdrawal"
      />

      <t-card
        v-if="projectExpenseExecutionEnabled"
        class="section-card"
        id="project-expense-execution"
        title="实付办理"
        tabindex="-1"
        :bordered="true"
      >
        <div class="execution-form">
          <div class="execution-field">
            <span>实付金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
            <JgMoneyInput
              v-model="executionForm.amountYuan"
              unit="yuan"
              aria-label="实付金额"
              required
            />
          </div>
          <label class="execution-field">
            <span>实付时间 <b aria-hidden="true">*</b></span>
            <t-date-picker
              v-model="executionForm.paidAt"
              enable-time-picker
              need-confirm
              format="YYYY-MM-DD HH:mm"
              value-type="YYYY-MM-DD HH:mm:ss"
              :disabled="executionSubmitting"
            />
          </label>
          <div class="execution-field execution-field--wide">
            <span>实付凭证 <b aria-hidden="true">*</b></span>
            <t-upload
              v-model="executionVoucherFiles"
              theme="file-input"
              :auto-upload="false"
              :max="1"
              :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
              :size-limit="coreArchiveUploadSizeLimit"
              :disabled="executionSubmitting"
              placeholder="选择实付凭证文件"
            />
            <small>{{ executionVoucherFileSummary }}</small>
          </div>
        </div>
        <t-alert
          v-if="executionValidationError"
          theme="error"
          :message="executionValidationError"
        />
        <div class="execution-actions">
          <t-button
            theme="primary"
            :loading="executionSubmitting"
            :disabled="executionSubmitting"
            @click="requestProjectExpenseExecution"
          >
            确认登记实付
          </t-button>
        </div>
      </t-card>

      <SensitiveActionDialog
        v-if="projectExpenseExecutionActionEnabled() && executionConfirmation.visible"
        :key="`project-expense-execution-${executionConfirmation.dialogGeneration}`"
        v-model="executionConfirmation.visible"
        title="确认登记项目支出实付？"
        description="提交后将在同一业务链中记录实付金额、付款时间、凭证和经办人，并更新项目资金余额。"
        confirm-text="确认登记实付"
        confirm-theme="primary"
        require-password
        :loading="executionSubmitting"
        :error="executionConfirmation.error"
        @confirm="confirmProjectExpenseExecution"
        @cancel="cancelProjectExpenseExecution"
      />

      <t-card
        v-if="projectExpenseFinanceEnabled"
        class="section-card"
        id="project-expense-finance"
        title="财务入账"
        tabindex="-1"
        :bordered="true"
      >
        <div class="execution-form">
          <div class="execution-field">
            <span>本次入账金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
            <JgMoneyInput
              v-model="financeForm.amountYuan"
              unit="yuan"
              aria-label="本次入账金额"
              required
            />
          </div>
          <label class="execution-field">
            <span>入账时间 <b aria-hidden="true">*</b></span>
            <t-date-picker
              v-model="financeForm.occurredAt"
              enable-time-picker
              need-confirm
              format="YYYY-MM-DD HH:mm"
              value-type="YYYY-MM-DD HH:mm:ss"
              :disabled="financeSubmitting"
            />
          </label>
        </div>
        <t-alert
          v-if="financeValidationError"
          theme="error"
          :message="financeValidationError"
        />
        <div class="execution-actions">
          <t-button
            theme="primary"
            :loading="financeSubmitting"
            :disabled="financeSubmitting"
            @click="requestProjectExpenseFinance"
          >
            确认财务入账
          </t-button>
        </div>
      </t-card>

      <SensitiveActionDialog
        v-if="projectExpenseFinanceActionEnabled() && financeConfirmation.visible"
        :key="`project-expense-finance-${financeConfirmation.dialogGeneration}`"
        v-model="financeConfirmation.visible"
        title="确认项目支出财务入账？"
        description="提交后将记录本次入账金额、时间和经办人；支出全额实付且入账完整覆盖后会生成财务入账凭证。"
        confirm-text="确认财务入账"
        confirm-theme="primary"
        require-password
        :loading="financeSubmitting"
        :error="financeConfirmation.error"
        @confirm="confirmProjectExpenseFinance"
        @cancel="cancelProjectExpenseFinance"
      />

      <div
        v-if="projectExpenseReviewEnabled"
        id="project-expense-review"
        ref="reviewSectionRef"
        tabindex="-1"
      >
        <t-card
          class="section-card"
          :title="detail.isParallel ? '并签岗位审批办理' : '审批办理'"
          :bordered="true"
        >
          <div class="review-form">
            <div
              v-if="pendingDuties.length > 1"
              class="execution-field"
            >
              <span>选择本次办理的审批岗位 <b aria-hidden="true">*</b></span>
              <t-radio-group
                v-model="selectedDutyNodeIndex"
                variant="default-filled"
                :disabled="reviewSubmitting"
              >
                <t-radio-button
                  v-for="duty in pendingDuties"
                  :key="duty.nodeIndex"
                  :value="duty.nodeIndex"
                >
                  {{ duty.name }}
                </t-radio-button>
              </t-radio-group>
            </div>
            <div
              v-else-if="pendingDuties.length === 1"
              class="execution-field"
            >
              <span>当前审批岗位</span>
              <t-space
                align="center"
                size="small"
              >
                <JgStatusTag
                  :label="pendingDuties[0].name"
                  tone="primary"
                  size="small"
                />
                <JgStatusTag
                  v-if="detail.isParallel"
                  label="多人审批"
                  tone="default"
                  size="small"
                />
              </t-space>
            </div>
            <div
              ref="reviewCommentFieldRef"
              class="execution-field"
            >
              <span>审批意见</span>
              <t-textarea
                v-model="form.comment"
                :status="reviewCommentError ? 'error' : 'default'"
                :tips="reviewCommentError || undefined"
                :disabled="reviewSubmitting"
                placeholder="审批意见；驳回或退回上一节点时必填"
              />
            </div>
            <div
              v-if="selectedDutyCanSetApprovedAmount"
              ref="reviewApprovedAmountFieldRef"
              class="execution-field"
            >
              <span>{{ detail.isParallel ? "董事长/总经理批准金额" : "终审批准金额" }}</span>
              <JgMoneyInput
                v-model="form.approvedAmountYuan"
                unit="yuan"
                :disabled="reviewSubmitting"
                :placeholder="detail.isParallel ? '批准金额（元，不填则按申请金额）' : '终审批准金额（元，不填则按申请金额）'"
              />
              <small
                v-if="reviewApprovedAmountError"
                class="tone-danger"
                role="alert"
                data-testid="project-expense-approved-amount-error"
              >
                {{ reviewApprovedAmountError }}
              </small>
            </div>
            <div
              v-if="requiresProjectExpenseSelfReviewConfirmation"
              ref="reviewSelfReasonFieldRef"
              class="approval-self-review-fields"
            >
              <t-alert
                theme="warning"
                title="本人申请审批二次确认"
                message="当前单据由您本人发起，请说明独立复核依据；当前密码将在确认对话框中输入。"
              />
              <div class="execution-field">
                <span>独立复核依据</span>
                <t-textarea
                  v-model="form.selfReviewReason"
                  :status="reviewSelfReasonError ? 'error' : 'default'"
                  :tips="reviewSelfReasonError || undefined"
                  :disabled="reviewSubmitting"
                  placeholder="请填写独立的自审原因"
                />
              </div>
            </div>
            <div class="review-buttons">
              <JgActionButton
                theme="primary"
                :disabled="reviewSubmitting || reviewConfirmation.visible"
                :disabled-reason="reviewSubmitting ? '正在提交审批结果，请稍候' : reviewConfirmation.visible ? '请先完成当前确认弹窗' : ''"
                :loading="reviewSubmitting && reviewConfirmation.kind === 'approve'"
                @click="requestProjectExpenseReview('approve')"
              >
                审批通过
              </JgActionButton>
              <JgActionButton
                v-if="canReturnToPrevious && !detail.isParallel"
                variant="outline"
                :disabled="reviewSubmitting || reviewConfirmation.visible"
                :disabled-reason="reviewSubmitting ? '正在提交审批结果，请稍候' : reviewConfirmation.visible ? '请先完成当前确认弹窗' : ''"
                :loading="reviewSubmitting && reviewConfirmation.kind === 'return_to_previous'"
                @click="requestProjectExpenseReview('return_to_previous')"
              >
                退回上一审批节点重审
              </JgActionButton>
              <JgActionButton
                theme="danger"
                variant="outline"
                :disabled="reviewSubmitting || reviewConfirmation.visible"
                :disabled-reason="reviewSubmitting ? '正在提交审批结果，请稍候' : reviewConfirmation.visible ? '请先完成当前确认弹窗' : ''"
                :loading="reviewSubmitting && reviewConfirmation.kind === 'reject'"
                @click="requestProjectExpenseReview('reject')"
              >
                审批驳回
              </JgActionButton>
            </div>
          </div>
        </t-card>
      </div>

      <SensitiveActionDialog
        v-if="projectExpenseReviewActionEnabled('review_approval') && projectExpenseReviewEnabled && reviewConfirmation.kind === 'approve'"
        :key="`project-expense-review-approve-${reviewConfirmation.dialogGeneration}`"
        v-model="reviewConfirmation.visible"
        title="确认通过项目支出审批？"
        :description="detail?.isParallel ? '通过后将记录本岗位审批意见；全部审批岗位通过后进入已批待付。' : '通过后将推进当前审批流程；只有终审通过后才进入已批待付。'"
        confirm-text="确认通过"
        confirm-theme="primary"
        :require-password="reviewConfirmation.requiresSelfReviewConfirmation"
        :loading="reviewSubmitting"
        :error="reviewConfirmation.error"
        @confirm="confirmProjectExpenseReviewApprove"
        @cancel="cancelProjectExpenseReview"
      />
      <SensitiveActionDialog
        v-if="projectExpenseReviewActionEnabled('review_approval') && projectExpenseReviewEnabled && reviewConfirmation.kind === 'return_to_previous'"
        :key="`project-expense-review-return-${reviewConfirmation.dialogGeneration}`"
        v-model="reviewConfirmation.visible"
        title="确认退回上一审批节点重审？"
        description="退回后流程将回到上一审批节点重新审核，退回意见和审批坐标将写入历史。"
        confirm-text="确认退回上一节点"
        confirm-theme="danger"
        :require-password="reviewConfirmation.requiresSelfReviewConfirmation"
        :loading="reviewSubmitting"
        :error="reviewConfirmation.error"
        @confirm="confirmProjectExpenseReviewReturnToPrevious"
        @cancel="cancelProjectExpenseReview"
      />
      <SensitiveActionDialog
        v-if="projectExpenseReviewActionEnabled('review_approval') && projectExpenseReviewEnabled && reviewConfirmation.kind === 'reject'"
        :key="`project-expense-review-reject-${reviewConfirmation.dialogGeneration}`"
        v-model="reviewConfirmation.visible"
        title="确认驳回项目支出审批？"
        description="驳回后本轮审批将结束，驳回意见和审批坐标将写入历史。"
        confirm-text="确认驳回"
        confirm-theme="danger"
        :require-password="reviewConfirmation.requiresSelfReviewConfirmation"
        :loading="reviewSubmitting"
        :error="reviewConfirmation.error"
        @confirm="confirmProjectExpenseReviewReject"
        @cancel="cancelProjectExpenseReview"
      />
    </template>
    <ApprovalProgressPanel
      id="project-expense-progress"
      tabindex="-1"
      business-type="project_expense_request"
      :business-id="String(route.params.expenseRequestId ?? '')"
      :refresh-key="`${detail?.id ?? ''}:${detail?.lifecycleUpdatedAt ?? ''}:${detail?.status ?? ''}:${detail?.approvalTimeline.length ?? 0}`"
      @loaded="handleApprovalProgressLoaded"
    />
    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="reviewStickyBarVisible"
        :hidden-by-target="reviewSectionInView"
        summary-label="项目支出审批"
        primary-label="审批通过"
        secondary-label="审批驳回"
        :primary-loading="reviewSubmitting && reviewConfirmation.kind === 'approve'"
        :secondary-loading="reviewSubmitting && reviewConfirmation.kind === 'reject'"
        :primary-disabled="reviewSubmitting || reviewConfirmation.visible"
        :secondary-disabled="reviewSubmitting || reviewConfirmation.visible"
        :primary-disabled-reason="reviewStickyDisabledReason"
        :secondary-disabled-reason="reviewStickyDisabledReason"
        @primary="requestProjectExpenseReview('approve', { fromStickyBar: true })"
        @secondary="requestProjectExpenseReview('reject', { fromStickyBar: true })"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<script setup lang="ts">
import { chinaDateTimeInput, requiredPastChinaDate } from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../api/error-message";
import { useElementInViewport } from "../../composables/useElementInViewport";
import { formatBeijingDateTime } from "../../lib/date-display";
import { toastWarning } from "../../lib/feedback-toast";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import type { UploadFile } from "tdesign-vue-next";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import type { BusinessSummaryTone } from "../../components/business-status-summary.config";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import { CORE_ARCHIVE_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import { buildFileUploadSummary } from "../../components/file-upload-summary.config";
import {
  createProjectExpenseExecutionRecordAttemptState,
  createProjectExpenseFinanceRecordAttemptState,
  executeProjectExpenseApprovalReviewAction,
  executeProjectExpenseWithdrawalAction,
  fetchProjectExpenseActionCapability,
  fetchProjectExpenseApprovalDetail,
  prepareProjectExpenseApprovalReviewAction,
  prepareProjectExpenseWithdrawalAction,
  projectExpenseFinanceCompletionIsAuthoritative,
  projectExpenseFinanceFailureDisposition,
  recordProjectExpenseFinanceWithPreflight,
  recordProjectExpenseExecutionWithUpload,
  voidProjectExpenseRequest,
  type PrepareProjectExpenseApprovalReviewActionResult,
  type PrepareProjectExpenseWithdrawalActionResult,
  type ProjectExpenseApprovalReviewActionContext,
  type ProjectExpenseApprovalReviewActionDecision,
  type ProjectExpenseApprovalLifecycleDetailReadModel,
  type ProjectExpenseExecutionRecordAttemptState,
  type ProjectExpenseFinanceRecordAttemptState,
  type ProjectExpenseFinanceRecordReadModel,
  type ProjectExpensePendingDuty,
  type ProjectExpenseWithdrawalActionContext
} from "../../api/core-flow-read.api";
import {
  abandonProjectExpenseDraft,
  resubmitProjectExpenseDraft,
  updateProjectExpenseDraft
} from "../../api/project-expense.api";
import { centsTextToInputYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";
import { projectExpenseApprovedAmountCents } from "./project-expense-approval.config";

interface ProjectExpenseExecutionSelection {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  capabilityGeneration: number;
  projectId: string;
  expenseRequestId: string;
  expectedExpenseUpdatedAt: string;
  amountCents: string;
  paidAt: string;
  idempotencyKey: string;
  file: File;
  fileName: string;
  attemptState: ProjectExpenseExecutionRecordAttemptState;
}

interface ProjectExpenseFinanceSelection {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  capabilityGeneration: number;
  projectId: string;
  expenseRequestId: string;
  expectedExpenseUpdatedAt: string;
  expectedPaidAmountCents: string;
  expectedFinanceRecordedAmountCents: string;
  expectedFinanceRemainingAmountCents: string;
  amountCents: string;
  occurredAt: string;
  idempotencyKey: string;
  attemptState: ProjectExpenseFinanceRecordAttemptState;
}

const route = useRoute();
const router = useRouter();

function getAuthUserIdSafe(): string | undefined {
  try {
    return useAuthStore().user?.id;
  } catch {
    return undefined;
  }
}

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyProjectExpenseContinuousApprovalCompleted(
  action: string,
  expenseRequestId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType: "project_expense_request",
      businessId: expenseRequestId,
      routeFullPath: route.fullPath
    },
    { userId: getAuthUserIdSafe() }
  );
}

async function checkProjectExpenseStolenError(
  error: unknown,
  action: string,
  expenseRequestId: string
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, "项目支出审批操作失败")
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    action,
    businessType: "project_expense_request",
    businessId: expenseRequestId,
    routeFullPath: route.fullPath
  });
}
function goToProjectOperating() {
  void router?.push("/项目经营");
}
function goToHome() {
  void router?.push("/首页");
}
const detail = ref<ProjectExpenseApprovalLifecycleDetailReadModel | null>(null);

const headerStatusTone = computed<BusinessSummaryTone>(() => {
  const status = detail.value?.status;
  if (!status) return "default";
  if (status === "paid" || status === "finance_recorded" || status === "completed") return "success";
  if (status === "approval_pending" || status === "approved_pending_payment" || status === "partially_paid") return "warning";
  if (status === "rejected" || status === "returned" || status === "voided") return "danger";
  return "default";
});

const headerEyebrowItems = computed<string[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    [row.expenseTypeLabel, row.expenseSubtypeLabel].filter(Boolean).join(" · "),
    row.isParallel ? "多人审批" : ""
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "付款主体", value: row.paymentSubject },
    ...(row.counterpartyName ? [{ label: "收款方", value: row.counterpartyName }] : []),
    { label: "费用类型", value: `${row.expenseTypeLabel} · ${row.expenseSubtypeLabel}` },
    {
      label: row.isParallel ? "审批方式" : "当前待办人",
      value: sanitizeLedgerDisplayText(row.currentNodeName, "流程已结束")
    }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "申请金额", cents: row.requestedAmountCents, isHero: true, tone: "outflow" },
    ...(row.approvedAmountCents
      ? [{ label: "批准金额", cents: row.approvedAmountCents }]
      : []),
    { label: "累计实付", cents: row.paidAmountCents },
    { label: "已入账金额", cents: row.financeRecordedAmountCents }
  ];
});

const headerCurrentNode = computed(() => {
  const row = detail.value;
  if (!row) return "";
  return sanitizeLedgerDisplayText(row.currentNodeName, row.statusLabel || "流程已结束");
});

const headerNextStep = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (projectExpenseExecutionEnabled.value) return "由财务人员核对凭证并登记实付";
  if (projectExpenseFinanceEnabled.value) return "由财务人员完成支出入账确认";
  if (projectExpenseReviewEnabled.value) return "核对付款事由与金额后办理审批";
  if (row.status === "paid" || row.status === "finance_recorded") return "支出与入账记录已完成，审批单可随时查阅";
  return row.statusLabel || "按流程状态办理";
});
const projectExpenseWithdrawalCapability =
  shallowRef<ProjectExpenseApprovalLifecycleDetailReadModel | null>(null);
let projectExpenseCapabilityGeneration = 0;
const loading = ref(false);
const errorMessage = ref("");
const actionMessage = ref("");
const actionTone = ref<"success" | "error">("success");
const executionValidationError = ref("");
const financeValidationError = ref("");
let executionDialogGeneration = 0;
let executionOperationSequence = 0;
let executionBusyOwnerId = 0;
let executionComponentActive = true;
let executionDialogReady = false;
let executionSelection:
  | Readonly<ProjectExpenseExecutionSelection>
  | null = null;
let executionOperationPromise: Promise<unknown> | null = null;
const executionOwnerScope = globalThis.crypto.randomUUID();
const executionSubmitting = ref(false);
const executionVoucherFiles = ref<UploadFile[]>([]);
const executionConfirmation = reactive({
  visible: false,
  error: "",
  dialogGeneration: -1
});
const executionForm = reactive({
  amountYuan: "",
  paidAt: toDatetimePickerValue(new Date())
});
let financeDialogGeneration = 0;
let financeOperationSequence = 0;
let financeBusyOwnerId = 0;
let financeComponentActive = true;
let financeDialogReady = false;
let financeSelection:
  | Readonly<ProjectExpenseFinanceSelection>
  | null = null;
let financeOperationPromise: Promise<unknown> | null = null;
const financeOwnerScope = globalThis.crypto.randomUUID();
const financeSubmitting = ref(false);
const financeConfirmation = reactive({
  visible: false,
  error: "",
  dialogGeneration: -1
});
const financeForm = reactive({
  amountYuan: "",
  occurredAt: toDatetimePickerValue(new Date())
});
let reviewDialogGeneration = 0;
let reviewOperationSequence = 0;
let reviewBusyOwnerId = 0;
let reviewComponentActive = true;
const reviewOwnerScope = globalThis.crypto.randomUUID();
const reviewSubmitting = ref(false);
const reviewConfirmation = reactive({
  visible: false,
  kind: null as ProjectExpenseApprovalReviewActionDecision | null,
  error: "",
  dialogGeneration: -1,
  projectId: "",
  expenseRequestId: "",
  expectedExpenseUpdatedAt: "",
  expectedApprovalInstanceId: "",
  expectedNodeIndex: -1,
  expectedApprovalUpdatedAt: "",
  requiresSelfReviewConfirmation: false
});
const withdrawalDialogGeneration = ref(0);
let detailRouteGeneration = 0;
let detailLoadRequestId = 0;
let detailEpoch = 0;
let withdrawalOperationSequence = 0;
let withdrawalBusyOwnerId = 0;
let withdrawalComponentActive = true;
const withdrawalOwnerScope = globalThis.crypto.randomUUID();
const withdrawalSubmitting = ref(false);
const withdrawalConfirmation = reactive({
  visible: false,
  error: "",
  reason: "",
  dialogGeneration: -1,
  projectId: "",
  expenseRequestId: "",
  expectedExpenseUpdatedAt: "",
  expectedApprovalInstanceId: "",
  expectedNodeIndex: -1,
  expectedApprovalUpdatedAt: ""
});

const projectExpensePaymentMethodOptions = [
  { label: "银行转账", value: "bank_transfer" },
  { label: "现金", value: "cash" },
  { label: "微信", value: "wechat" },
  { label: "支付宝", value: "alipay" },
  { label: "其他", value: "other" }
] as const;

const draftSubmitting = ref(false);
const draftValidationError = ref("");
const abandonDialogVisible = ref(false);
const abandonDialogError = ref("");
const voidSubmitting = ref(false);
const voidDialogVisible = ref(false);
const voidDialogError = ref("");
const canReturnToPrevious = ref(false);

function handleApprovalProgressLoaded(payload: { canReturnToPrevious?: boolean } | null) {
  canReturnToPrevious.value = Boolean(payload?.canReturnToPrevious);
}
const draftForm = reactive({
  paymentSubject: "",
  reason: "",
  requestedAmountYuan: "",
  paymentMethod: "bank_transfer" as "cash" | "wechat" | "alipay" | "bank_transfer" | "other",
  counterpartyName: "",
  counterpartyAccountName: "",
  counterpartyBankName: "",
  counterpartyBankAccount: ""
});

const withdrawalDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = detail.value;
  if (!row) return [];
  return [
    { label: "支出单号", value: row.code },
    { label: "付款主体", value: row.paymentSubject },
    { label: "申请金额", value: formatCents(row.requestedAmountCents), emphasis: true }
  ];
});

function draftActionEnabled(key: "edit_draft" | "resubmit" | "abandon_draft") {
  return Boolean(
    detail.value?.availableActions.some((action) => action.key === key && action.enabled)
  );
}

const draftEditEnabled = computed(
  () =>
    detail.value?.status === "draft" &&
    Boolean(detail.value.draftContext) &&
    draftActionEnabled("edit_draft")
);

watch(
  () => detail.value,
  (next) => {
    if (!next || next.status !== "draft") return;
    draftForm.paymentSubject = next.paymentSubject ?? "";
    draftForm.reason = next.reason ?? "";
    draftForm.requestedAmountYuan = centsTextToInputYuanText(next.requestedAmountCents);
    const method = next.draftContext?.paymentMethod ?? next.paymentMethod ?? "bank_transfer";
    draftForm.paymentMethod =
      method === "cash" || method === "wechat" || method === "alipay" || method === "other"
        ? method
        : "bank_transfer";
    draftForm.counterpartyName = next.draftContext?.counterpartyName ?? next.counterpartyName ?? "";
    draftForm.counterpartyAccountName =
      next.draftContext?.counterpartyAccountName ?? next.counterpartyAccountName ?? "";
    draftForm.counterpartyBankName =
      next.draftContext?.counterpartyBankName ?? next.counterpartyBankName ?? "";
    draftForm.counterpartyBankAccount =
      next.draftContext?.counterpartyBankAccount ?? next.counterpartyBankAccount ?? "";
    draftValidationError.value = "";
  },
  { immediate: true }
);
const form = reactive({
  comment: "",
  approvedAmountYuan: "",
  selfReviewReason: ""
});
const selectedDutyNodeIndex = ref<number | undefined>(undefined);
const reviewSectionRef = ref<HTMLElement | null>(null);
const reviewCommentFieldRef = ref<HTMLElement | null>(null);
const reviewApprovedAmountFieldRef = ref<HTMLElement | null>(null);
const reviewSelfReasonFieldRef = ref<HTMLElement | null>(null);
const reviewCommentError = ref("");
const reviewApprovedAmountError = ref("");
const reviewSelfReasonError = ref("");

let releaseReviewModalHold: (() => void) | null = null;

function releaseReviewCountdownHold() {
  if (!releaseReviewModalHold) return;
  const release = releaseReviewModalHold;
  releaseReviewModalHold = null;
  release();
}

function acquireReviewCountdownHold() {
  releaseReviewCountdownHold();
  const store = getContinuousApprovalStoreSafe() as {
    acquireModalCountdownHold?: (reason?: string) => () => void;
  } | null;
  if (typeof store?.acquireModalCountdownHold === "function") {
    releaseReviewModalHold = store.acquireModalCountdownHold("正在办理项目支出审批确认");
  }
}

function clearReviewFieldErrors() {
  reviewCommentError.value = "";
  reviewApprovedAmountError.value = "";
  reviewSelfReasonError.value = "";
}

function scrollToReviewSection() {
  if (reviewSectionRef.value && typeof reviewSectionRef.value.scrollIntoView === "function") {
    reviewSectionRef.value.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function scrollAndFocusReviewField(fieldEl: HTMLElement | null, selector: string) {
  const scrollTarget = fieldEl ?? reviewSectionRef.value;
  if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
    scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const host = fieldEl ?? reviewSectionRef.value;
  if (host && typeof host.querySelector === "function") {
    const control = host.querySelector<HTMLElement>(selector);
    if (control && typeof control.focus === "function") {
      control.focus({ preventScroll: true });
    }
  }
}

watch(
  () => form.comment,
  () => {
    reviewCommentError.value = "";
  }
);

watch(
  () => form.approvedAmountYuan,
  () => {
    reviewApprovedAmountError.value = "";
  }
);

watch(
  () => form.selfReviewReason,
  () => {
    reviewSelfReasonError.value = "";
  }
);

watch(
  () => reviewConfirmation.visible,
  (visible) => {
    if (visible) {
      acquireReviewCountdownHold();
    } else {
      releaseReviewCountdownHold();
    }
  }
);

const selectedExecutionVoucherFile = computed(() => {
  const rawFile = executionVoucherFiles.value[0]?.raw;
  return rawFile instanceof File ? rawFile : null;
});
const coreArchiveUploadSizeLimit = {
  size: CORE_ARCHIVE_UPLOAD_POLICY.limitBytes,
  unit: "B" as const,
  message: `文件大小不能超过 ${CORE_ARCHIVE_UPLOAD_POLICY.limitText.replace("不超过 ", "")}`
};
const executionVoucherFileSummary = computed(() =>
  buildFileUploadSummary(
    selectedExecutionVoucherFile.value,
    executionSubmitting.value,
    CORE_ARCHIVE_UPLOAD_POLICY.acceptText,
    CORE_ARCHIVE_UPLOAD_POLICY.limitText
  )
);

function projectExpenseReviewActionEnabled(key: "review_approval") {
  return Boolean(
    projectExpenseWithdrawalCapability.value?.availableActions.some(
      (action) => action.key === key && action.enabled
    )
  );
}

const voidActionEnabled = computed(() =>
  Boolean(detail.value?.availableActions.some((action) => action.key === "void" && action.enabled))
);

const pendingDuties = computed<ProjectExpensePendingDuty[]>(
  () => detail.value?.pendingDuties ?? []
);

const selectedDuty = computed<ProjectExpensePendingDuty | null>(() => {
  if (!pendingDuties.value.length) return null;
  return (
    pendingDuties.value.find(
      (duty) => duty.nodeIndex === selectedDutyNodeIndex.value
    ) ??
    pendingDuties.value[0] ??
    null
  );
});

const selectedDutyCanSetApprovedAmount = computed(() => {
  if (selectedDuty.value) {
    return selectedDuty.value.canSetApprovedAmount;
  }
  return Boolean(detail.value?.canSetApprovedAmount);
});

watch(selectedDutyNodeIndex, () => {
  clearReviewFieldErrors();
  if (!selectedDutyCanSetApprovedAmount.value) {
    form.approvedAmountYuan = "";
  }
  if (reviewConfirmation.visible && reviewBusyOwnerId === 0) {
    invalidateProjectExpenseReviewDialog(true);
  }
});

const requiresProjectExpenseSelfReviewConfirmation = computed(() => {
  if (selectedDuty.value) {
    return selectedDuty.value.requiresSelfReviewConfirmation === true;
  }
  return (
    projectExpenseWithdrawalCapability.value?.availableActions.some(
      (action) =>
        action.key === "review_approval" &&
        action.enabled &&
        action.requiresSelfReviewConfirmation === true
    ) === true
  );
});

const projectExpenseReviewEnabled = computed(() => {
  const capability = projectExpenseWithdrawalCapability.value;
  const coordinates = capability?.reviewApprovalContext;
  const currentDetail = detail.value;
  const { projectId, expenseRequestId } = routeIds();
  const enabledActionCount =
    capability?.availableActions.filter(
      (action) => action.key === "review_approval" && action.enabled
    ).length ?? 0;
  if (
    !capability ||
    !coordinates ||
    capability.projectId !== projectId ||
    capability.id !== expenseRequestId ||
    currentDetail?.projectId !== capability.projectId ||
    currentDetail.id !== capability.id ||
    typeof capability.lifecycleUpdatedAt !== "string" ||
    !capability.lifecycleUpdatedAt ||
    coordinates.expectedExpenseUpdatedAt !== capability.lifecycleUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    return false;
  }
  return (
    enabledActionCount === 1 &&
    projectExpenseReviewActionEnabled("review_approval")
  );
});

const reviewStickyBarVisible = computed(() =>
  Boolean(detail.value && projectExpenseReviewEnabled.value)
);

const reviewStickyDisabledReason = computed(() => {
  if (reviewSubmitting.value) return "正在提交审批结果，请稍候";
  if (reviewConfirmation.visible) return "请先完成当前确认弹窗";
  return "";
});

const reviewViewportResetKey = computed(() => {
  const { projectId, expenseRequestId } = routeIds();
  return `${projectId}:${expenseRequestId}:${detail.value?.lifecycleUpdatedAt ?? ""}:${detail.value?.status ?? ""}`;
});

const { isInViewport: reviewSectionInView } = useElementInViewport(reviewSectionRef, {
  enabled: reviewStickyBarVisible,
  resetKey: reviewViewportResetKey
});

function projectExpenseWithdrawalActionEnabled(key: "withdraw") {
  return Boolean(
    projectExpenseWithdrawalCapability.value?.availableActions.some(
      (action) => action.key === key && action.enabled
    )
  );
}

function projectExpenseExecutionActionEnabled() {
  return Boolean(
    projectExpenseWithdrawalCapability.value?.availableActions.some(
      (action) =>
        action.key === "record_execution" && action.enabled
    )
  );
}

function projectExpenseFinanceActionEnabled() {
  return Boolean(
    projectExpenseWithdrawalCapability.value?.availableActions.some(
      (action) =>
        action.key === "record_finance" && action.enabled
    )
  );
}

const withdrawalEnabled = computed(() => {
  const capability = projectExpenseWithdrawalCapability.value;
  const coordinates = capability?.withdrawalContext;
  const currentDetail = detail.value;
  const { projectId, expenseRequestId } = routeIds();
  const enabledActionCount =
    projectExpenseWithdrawalCapability.value?.availableActions.filter(
      (action) => action.key === "withdraw" && action.enabled
    ).length ?? 0;
  if (
    !capability ||
    !coordinates ||
    capability.projectId !== projectId ||
    capability.id !== expenseRequestId ||
    currentDetail?.projectId !== capability.projectId ||
    currentDetail.id !== capability.id ||
    typeof capability.lifecycleUpdatedAt !== "string" ||
    !capability.lifecycleUpdatedAt ||
    coordinates.expectedExpenseUpdatedAt !== capability.lifecycleUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    return false;
  }
  return (
    enabledActionCount === 1 &&
    projectExpenseWithdrawalActionEnabled("withdraw")
  );
});

const projectExpenseExecutionEnabled = computed(() => {
  const capability = projectExpenseWithdrawalCapability.value;
  const executionContext = capability?.executionContext;
  const currentDetail = detail.value;
  const { projectId, expenseRequestId } = routeIds();
  const enabledActionCount =
    capability?.availableActions.filter(
      (action) =>
        action.key === "record_execution" && action.enabled
    ).length ?? 0;
  if (
    !capability ||
    !executionContext ||
    capability.projectId !== projectId ||
    capability.id !== expenseRequestId ||
    currentDetail?.projectId !== capability.projectId ||
    currentDetail.id !== capability.id ||
    typeof capability.lifecycleUpdatedAt !== "string" ||
    !capability.lifecycleUpdatedAt ||
    executionContext.expectedExpenseUpdatedAt !==
      capability.lifecycleUpdatedAt
  ) {
    return false;
  }
  return (
    enabledActionCount === 1 &&
    projectExpenseExecutionActionEnabled()
  );
});

const projectExpenseFinanceEnabled = computed(() => {
  const capability = projectExpenseWithdrawalCapability.value;
  const financeContext = capability?.financeContext;
  const currentDetail = detail.value;
  const { projectId, expenseRequestId } = routeIds();
  const enabledActionCount =
    capability?.availableActions.filter(
      (action) =>
        action.key === "record_finance" && action.enabled
    ).length ?? 0;
  if (
    !capability ||
    !financeContext ||
    capability.projectId !== projectId ||
    capability.id !== expenseRequestId ||
    currentDetail?.projectId !== capability.projectId ||
    currentDetail.id !== capability.id ||
    typeof capability.lifecycleUpdatedAt !== "string" ||
    !capability.lifecycleUpdatedAt ||
    financeContext.expectedExpenseUpdatedAt !==
      capability.lifecycleUpdatedAt
  ) {
    return false;
  }
  return (
    enabledActionCount === 1 &&
    projectExpenseFinanceActionEnabled()
  );
});

function routeIds() {
  return {
    projectId: routeParam(route.params.projectId),
    expenseRequestId: routeParam(route.params.expenseRequestId)
  };
}

function routeParam(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] ?? "" : value ?? "").trim();
}

function formatCents(value: string) {
  return formatCentsDisplay(value);
}

async function loadDetail(): Promise<boolean> {
  const { projectId, expenseRequestId } = routeIds();
  const routeGeneration = detailRouteGeneration;
  const requestId = ++detailLoadRequestId;
  detailEpoch += 1;
  invalidateProjectExpenseReviewDialog(true);
  invalidateProjectExpenseWithdrawalDialog(true);
  invalidateProjectExpenseExecutionDialog(true);
  invalidateProjectExpenseFinanceDialog(true);
  projectExpenseCapabilityGeneration += 1;
  projectExpenseWithdrawalCapability.value = null;
  canReturnToPrevious.value = false;
  if (!projectId || !expenseRequestId) {
    detail.value = null;
    errorMessage.value = "项目支出审批路由参数缺失";
    return false;
  }
  loading.value = true;
  errorMessage.value = "";
  try {
    const serverDetail = await fetchProjectExpenseApprovalDetail(
      projectId,
      expenseRequestId
    );
    if (
      !detailLoadIsCurrent(
        requestId,
        routeGeneration,
        projectId,
        expenseRequestId
      ) ||
      serverDetail.projectId !== projectId ||
      serverDetail.id !== expenseRequestId
    ) {
      return false;
    }
    const viewDetail = structuredClone(serverDetail);
    projectExpenseCapabilityGeneration += 1;
    projectExpenseWithdrawalCapability.value = serverDetail;
    detail.value = viewDetail;
    const duties = viewDetail.pendingDuties ?? [];
    if (duties.length > 0) {
      const stillValid = duties.some(
        (duty) => duty.nodeIndex === selectedDutyNodeIndex.value
      );
      selectedDutyNodeIndex.value = stillValid
        ? selectedDutyNodeIndex.value
        : duties[0]!.nodeIndex;
    } else {
      selectedDutyNodeIndex.value = undefined;
    }
    return true;
  } catch (error) {
    if (
      !detailLoadIsCurrent(
        requestId,
        routeGeneration,
        projectId,
        expenseRequestId
      )
    ) {
      return false;
    }
    projectExpenseCapabilityGeneration += 1;
    projectExpenseWithdrawalCapability.value = null;
    detail.value = null;
    errorMessage.value = formatUnknownApiError(error, "项目支出审批详情读取失败");
    return false;
  } finally {
    if (
      detailLoadIsCurrent(
        requestId,
        routeGeneration,
        projectId,
        expenseRequestId
      )
    ) {
      loading.value = false;
    }
  }
}

function detailLoadIsCurrent(
  requestId: number,
  routeGeneration: number,
  projectId: string,
  expenseRequestId: string
) {
  const currentRoute = routeIds();
  return (
    withdrawalComponentActive &&
    reviewComponentActive &&
    executionComponentActive &&
    financeComponentActive &&
    requestId === detailLoadRequestId &&
    routeGeneration === detailRouteGeneration &&
    currentRoute.projectId === projectId &&
    currentRoute.expenseRequestId === expenseRequestId
  );
}

function clearProjectExpenseRouteContext() {
  detailRouteGeneration += 1;
  detailLoadRequestId += 1;
  detailEpoch += 1;
  reviewBusyOwnerId = 0;
  reviewSubmitting.value = false;
  invalidateProjectExpenseReviewDialog(true);
  withdrawalBusyOwnerId = 0;
  withdrawalSubmitting.value = false;
  invalidateProjectExpenseWithdrawalDialog(true);
  executionBusyOwnerId = 0;
  executionSubmitting.value = false;
  executionOperationPromise = null;
  invalidateProjectExpenseExecutionDialog(true);
  executionVoucherFiles.value = [];
  executionForm.amountYuan = "";
  executionForm.paidAt = toDatetimePickerValue(new Date());
  financeBusyOwnerId = 0;
  financeSubmitting.value = false;
  financeOperationPromise = null;
  invalidateProjectExpenseFinanceDialog(true);
  financeForm.amountYuan = "";
  financeForm.occurredAt = toDatetimePickerValue(new Date());
  projectExpenseCapabilityGeneration += 1;
  projectExpenseWithdrawalCapability.value = null;
  canReturnToPrevious.value = false;
  detail.value = null;
  loading.value = false;
  errorMessage.value = "";
  actionMessage.value = "";
  executionValidationError.value = "";
  financeValidationError.value = "";
  clearReviewFieldErrors();
  releaseReviewCountdownHold();
  form.comment = "";
  form.approvedAmountYuan = "";
  form.selfReviewReason = "";
  selectedDutyNodeIndex.value = undefined;
}

function clearProjectExpenseReviewConfirmation() {
  Object.assign(reviewConfirmation, {
    kind: null,
    error: "",
    dialogGeneration: -1,
    projectId: "",
    expenseRequestId: "",
    expectedExpenseUpdatedAt: "",
    expectedApprovalInstanceId: "",
    expectedNodeIndex: -1,
    expectedApprovalUpdatedAt: "",
    requiresSelfReviewConfirmation: false
  });
}

function invalidateProjectExpenseReviewDialog(close: boolean) {
  reviewDialogGeneration += 1;
  clearProjectExpenseReviewConfirmation();
  if (close) reviewConfirmation.visible = false;
}

function clearProjectExpenseWithdrawalConfirmation() {
  Object.assign(withdrawalConfirmation, {
    error: "",
    dialogGeneration: -1,
    projectId: "",
    expenseRequestId: "",
    expectedExpenseUpdatedAt: "",
    expectedApprovalInstanceId: "",
    expectedNodeIndex: -1,
    expectedApprovalUpdatedAt: ""
  });
}

function invalidateProjectExpenseWithdrawalDialog(close: boolean) {
  withdrawalDialogGeneration.value += 1;
  clearProjectExpenseWithdrawalConfirmation();
  if (close) withdrawalConfirmation.visible = false;
}

function invalidateProjectExpenseExecutionDialog(close: boolean) {
  executionDialogGeneration += 1;
  executionDialogReady = false;
  executionSelection = null;
  executionConfirmation.error = "";
  executionConfirmation.dialogGeneration = -1;
  if (close) executionConfirmation.visible = false;
}

function invalidateProjectExpenseFinanceDialog(close: boolean) {
  financeDialogGeneration += 1;
  financeDialogReady = false;
  financeSelection = null;
  financeConfirmation.error = "";
  financeConfirmation.dialogGeneration = -1;
  if (close) financeConfirmation.visible = false;
}

function scheduleRouteDetailLoad() {
  const expectedGeneration = detailRouteGeneration;
  void Promise.resolve().then(() => {
    if (
      withdrawalComponentActive &&
      reviewComponentActive &&
      executionComponentActive &&
      financeComponentActive &&
      expectedGeneration === detailRouteGeneration
    ) {
      void loadDetail();
    }
  });
}

function requestProjectExpenseExecution() {
  const capability = projectExpenseWithdrawalCapability.value;
  const executionContext = capability?.executionContext;
  const { projectId, expenseRequestId } = routeIds();
  try {
    if (
      !projectExpenseExecutionEnabled.value ||
      !capability ||
      !executionContext ||
      capability.projectId !== projectId ||
      capability.id !== expenseRequestId
    ) {
      throw new Error(
        "项目支出实付资格或版本未读取，请刷新详情后重试"
      );
    }
    if (executionBusyOwnerId !== 0 || executionSubmitting.value) {
      throw new Error(
        "当前项目支出实付正在提交，请等待本次操作完成"
      );
    }
    const file = selectedExecutionVoucherFile.value;
    if (!file) throw new Error("项目支出实付凭证不能为空");
    const amountCents = parseExecutionYuanAmount(
      executionForm.amountYuan
    );
    const paidAt = toExecutionIsoDatetime(
      executionForm.paidAt
    );
    executionDialogGeneration += 1;
    executionSelection = Object.freeze({
      ownerScope: executionOwnerScope,
      routeGeneration: detailRouteGeneration,
      detailEpoch,
      dialogGeneration: executionDialogGeneration,
      capabilityGeneration: projectExpenseCapabilityGeneration,
      projectId,
      expenseRequestId,
      expectedExpenseUpdatedAt:
        executionContext.expectedExpenseUpdatedAt,
      amountCents,
      paidAt,
      idempotencyKey: globalThis.crypto.randomUUID(),
      file,
      fileName: file.name,
      attemptState:
        createProjectExpenseExecutionRecordAttemptState()
    });
    executionDialogReady = true;
    Object.assign(executionConfirmation, {
      visible: true,
      error: "",
      dialogGeneration: executionDialogGeneration
    });
    executionValidationError.value = "";
    actionMessage.value = "";
  } catch (error) {
    executionValidationError.value =
      formatUnknownApiError(error, "项目支出实付信息不完整");
  }
}

function projectExpenseExecutionSelectionIsCurrent(
  selection: Readonly<ProjectExpenseExecutionSelection>
) {
  const currentDetail = detail.value;
  const currentRoute = routeIds();
  return (
    executionComponentActive &&
    selection.ownerScope === executionOwnerScope &&
    selection.routeGeneration === detailRouteGeneration &&
    selection.detailEpoch === detailEpoch &&
    selection.dialogGeneration === executionDialogGeneration &&
    selection.projectId === currentRoute.projectId &&
    selection.expenseRequestId === currentRoute.expenseRequestId &&
    executionSelection === selection &&
    executionDialogReady &&
    executionConfirmation.visible &&
    executionConfirmation.dialogGeneration ===
      selection.dialogGeneration &&
    selection.capabilityGeneration ===
      projectExpenseCapabilityGeneration &&
    currentDetail?.projectId === selection.projectId &&
    currentDetail.id === selection.expenseRequestId
  );
}

function confirmProjectExpenseExecution(values: {
  reason: string;
  password: string;
}) {
  if (executionOperationPromise) {
    return executionOperationPromise;
  }
  const selection = executionSelection;
  if (!selection || !executionDialogReady) {
    executionConfirmation.error =
      "项目支出实付上下文已失效，请重新打开确认窗口";
    return Promise.resolve({ status: "not_started" });
  }
  if (executionBusyOwnerId !== 0) {
    executionConfirmation.error =
      "当前项目支出实付正在提交，请等待本次操作完成";
    return Promise.resolve({ status: "not_started" });
  }

  const ownerId = ++executionOperationSequence;
  executionBusyOwnerId = ownerId;
  executionSubmitting.value = true;
  actionMessage.value = "";
  executionConfirmation.error = "";
  const request = recordProjectExpenseExecutionWithUpload(
    selection.projectId,
    selection.expenseRequestId,
    {
      amountCents: selection.amountCents,
      paidAt: selection.paidAt,
      confirmationPassword: values.password,
      expectedExpenseUpdatedAt:
        selection.expectedExpenseUpdatedAt,
      idempotencyKey: selection.idempotencyKey,
      file: selection.file,
      fileName: selection.fileName,
      context: selection,
      isCurrent: projectExpenseExecutionSelectionIsCurrent
    },
    selection.attemptState
  );
  let operation!: Promise<unknown>;
  operation = request
    .then((result) =>
      completeProjectExpenseExecution(selection, result)
    )
    .catch((error) => {
      if (projectExpenseExecutionSelectionIsCurrent(selection)) {
        const reason =
          formatUnknownApiError(error, "项目支出实付登记失败");
        actionTone.value = "error";
        actionMessage.value =
          `操作未完成：${reason}。已保留当前凭证与防重复提交凭证，可直接重试。`;
        executionConfirmation.error = reason;
      }
      return { status: "failed" as const };
    })
    .finally(() => {
      if (executionBusyOwnerId === ownerId) {
        executionBusyOwnerId = 0;
        executionSubmitting.value = false;
      }
      if (executionOperationPromise === operation) {
        executionOperationPromise = null;
      }
    });
  executionOperationPromise = operation;
  return operation;
}

async function completeProjectExpenseExecution(
  selection: Readonly<ProjectExpenseExecutionSelection>,
  response: unknown
) {
  if (!projectExpenseExecutionSelectionIsCurrent(selection)) {
    return { status: "stale" as const };
  }
  const serverDetail = await fetchProjectExpenseApprovalDetail(
    selection.projectId,
    selection.expenseRequestId
  );
  if (!projectExpenseExecutionSelectionIsCurrent(selection)) {
    return { status: "stale" as const };
  }
  const enabledActions = serverDetail.availableActions.filter(
    (action) =>
      action.key === "record_execution" && action.enabled
  );
  const contextMatches =
    enabledActions.length === 1
      ? serverDetail.executionContext
          ?.expectedExpenseUpdatedAt ===
        serverDetail.lifecycleUpdatedAt
      : enabledActions.length === 0 &&
        serverDetail.executionContext === null;
  if (
    serverDetail.projectId !== selection.projectId ||
    serverDetail.id !== selection.expenseRequestId ||
    typeof serverDetail.lifecycleUpdatedAt !== "string" ||
    !serverDetail.lifecycleUpdatedAt ||
    enabledActions.length > 1 ||
    !contextMatches
  ) {
    throw new Error(
      "项目支出实付后的权威详情不完整，请刷新后核对"
    );
  }
  if (
    serverDetail.lifecycleUpdatedAt ===
    selection.expectedExpenseUpdatedAt
  ) {
    throw new Error(
      "项目支出实付后的权威详情尚未反映本次写入，请直接重试"
    );
  }
  projectExpenseCapabilityGeneration += 1;
  projectExpenseWithdrawalCapability.value = serverDetail;
  detail.value = structuredClone(serverDetail);
  detailEpoch += 1;
  executionVoucherFiles.value = [];
  executionForm.amountYuan = "";
  executionForm.paidAt = toDatetimePickerValue(new Date());
  actionTone.value = "success";
  actionMessage.value =
    "项目支出实付已登记，权威详情已刷新。";
  invalidateProjectExpenseExecutionDialog(true);
  return { status: "completed" as const, response };
}

function cancelProjectExpenseExecution() {
  if (executionBusyOwnerId !== 0) {
    executionConfirmation.visible = true;
    executionConfirmation.error =
      "当前项目支出实付正在提交，请等待本次操作完成";
    return;
  }
  invalidateProjectExpenseExecutionDialog(true);
}

function requestProjectExpenseFinance() {
  const capability = projectExpenseWithdrawalCapability.value;
  const financeContext = capability?.financeContext;
  const { projectId, expenseRequestId } = routeIds();
  try {
    if (
      !projectExpenseFinanceEnabled.value ||
      !capability ||
      !financeContext ||
      capability.projectId !== projectId ||
      capability.id !== expenseRequestId
    ) {
      throw new Error(
        "项目支出财务入账资格或版本未读取，请刷新详情后重试"
      );
    }
    if (financeBusyOwnerId !== 0 || financeSubmitting.value) {
      throw new Error(
        "当前项目支出财务入账正在提交，请等待本次操作完成"
      );
    }
    const amountCents = parseFinanceYuanAmount(
      financeForm.amountYuan
    );
    if (
      BigInt(amountCents) >
      BigInt(capability.financeRemainingAmountCents)
    ) {
      throw new Error("本次入账金额不能超过待入账金额");
    }
    const occurredAt = toFinanceIsoDatetime(
      financeForm.occurredAt
    );
    financeDialogGeneration += 1;
    financeSelection = Object.freeze({
      ownerScope: financeOwnerScope,
      routeGeneration: detailRouteGeneration,
      detailEpoch,
      dialogGeneration: financeDialogGeneration,
      capabilityGeneration: projectExpenseCapabilityGeneration,
      projectId,
      expenseRequestId,
      expectedExpenseUpdatedAt:
        financeContext.expectedExpenseUpdatedAt,
      expectedPaidAmountCents: capability.paidAmountCents,
      expectedFinanceRecordedAmountCents:
        capability.financeRecordedAmountCents,
      expectedFinanceRemainingAmountCents:
        capability.financeRemainingAmountCents,
      amountCents,
      occurredAt,
      idempotencyKey: globalThis.crypto.randomUUID(),
      attemptState:
        createProjectExpenseFinanceRecordAttemptState()
    });
    financeDialogReady = true;
    Object.assign(financeConfirmation, {
      visible: true,
      error: "",
      dialogGeneration: financeDialogGeneration
    });
    financeValidationError.value = "";
    actionMessage.value = "";
  } catch (error) {
    financeValidationError.value =
      formatUnknownApiError(error, "项目支出财务入账信息不完整");
  }
}

function projectExpenseFinanceSelectionIsCurrent(
  selection: Readonly<ProjectExpenseFinanceSelection>
) {
  const currentDetail = detail.value;
  const currentRoute = routeIds();
  return (
    financeComponentActive &&
    selection.ownerScope === financeOwnerScope &&
    selection.routeGeneration === detailRouteGeneration &&
    selection.detailEpoch === detailEpoch &&
    selection.dialogGeneration === financeDialogGeneration &&
    selection.projectId === currentRoute.projectId &&
    selection.expenseRequestId === currentRoute.expenseRequestId &&
    financeSelection === selection &&
    financeDialogReady &&
    financeConfirmation.visible &&
    financeConfirmation.dialogGeneration ===
      selection.dialogGeneration &&
    selection.capabilityGeneration ===
      projectExpenseCapabilityGeneration &&
    currentDetail?.projectId === selection.projectId &&
    currentDetail.id === selection.expenseRequestId
  );
}

function confirmProjectExpenseFinance(values: {
  reason: string;
  password: string;
}) {
  if (financeOperationPromise) {
    return financeOperationPromise;
  }
  const selection = financeSelection;
  if (!selection || !financeDialogReady) {
    financeConfirmation.error =
      "项目支出财务入账上下文已失效，请重新打开确认窗口";
    return Promise.resolve({ status: "not_started" });
  }
  if (financeBusyOwnerId !== 0) {
    financeConfirmation.error =
      "当前项目支出财务入账正在提交，请等待本次操作完成";
    return Promise.resolve({ status: "not_started" });
  }

  const ownerId = ++financeOperationSequence;
  financeBusyOwnerId = ownerId;
  financeSubmitting.value = true;
  actionMessage.value = "";
  financeConfirmation.error = "";
  const request = recordProjectExpenseFinanceWithPreflight(
    selection.projectId,
    selection.expenseRequestId,
    {
      amountCents: selection.amountCents,
      occurredAt: selection.occurredAt,
      confirmationPassword: values.password,
      expectedExpenseUpdatedAt:
        selection.expectedExpenseUpdatedAt,
      idempotencyKey: selection.idempotencyKey,
      context: selection,
      isCurrent: projectExpenseFinanceSelectionIsCurrent
    },
    selection.attemptState
  );
  let operation!: Promise<unknown>;
  operation = request
    .then((result) =>
      completeProjectExpenseFinance(selection, result)
    )
    .catch(async (error) => {
      if (projectExpenseFinanceSelectionIsCurrent(selection)) {
        const reason =
          formatUnknownApiError(error, "项目支出财务入账失败");
        const disposition =
          projectExpenseFinanceFailureDisposition(error);
        actionTone.value = "error";
        if (disposition === "restart") {
          actionMessage.value =
            `操作未完成：${reason}。权威状态可能已变化，已刷新，请重新确认。`;
          invalidateProjectExpenseFinanceDialog(true);
          await loadDetail();
        } else {
          actionMessage.value =
            disposition === "password_only"
              ? `操作未完成：${reason}。请更正当前密码后重试，入账事实保持不变。`
              : `操作未完成：${reason}。已保留同一入账信息与防重复提交凭证，可直接重试。`;
          financeConfirmation.error = reason;
        }
      }
      return { status: "failed" as const };
    })
    .finally(() => {
      if (financeBusyOwnerId === ownerId) {
        financeBusyOwnerId = 0;
        financeSubmitting.value = false;
      }
      if (financeOperationPromise === operation) {
        financeOperationPromise = null;
      }
    });
  financeOperationPromise = operation;
  return operation;
}

async function completeProjectExpenseFinance(
  selection: Readonly<ProjectExpenseFinanceSelection>,
  response: ProjectExpenseFinanceRecordReadModel
) {
  if (!projectExpenseFinanceSelectionIsCurrent(selection)) {
    return { status: "stale" as const };
  }
  const serverDetail = await fetchProjectExpenseApprovalDetail(
    selection.projectId,
    selection.expenseRequestId
  );
  if (!projectExpenseFinanceSelectionIsCurrent(selection)) {
    return { status: "stale" as const };
  }
  if (
    !projectExpenseFinanceCompletionIsAuthoritative(
      serverDetail,
      selection
    )
  ) {
    throw new Error(
      "项目支出财务入账后的权威详情不完整，请刷新后核对"
    );
  }
  financeForm.amountYuan = "";
  financeForm.occurredAt = toDatetimePickerValue(new Date());
  actionTone.value = "success";
  actionMessage.value =
    "项目支出财务入账已登记，权威详情已刷新。";
  invalidateProjectExpenseFinanceDialog(true);
  await loadDetail();
  return { status: "completed" as const, response };
}

function cancelProjectExpenseFinance() {
  if (financeBusyOwnerId !== 0) {
    financeConfirmation.visible = true;
    financeConfirmation.error =
      "当前项目支出财务入账正在提交，请等待本次操作完成";
    return;
  }
  invalidateProjectExpenseFinanceDialog(true);
}

function parseFinanceYuanAmount(raw: string) {
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(raw.trim());
  } catch {
    throw new Error("入账金额必须为正数，最多两位小数");
  }
  if (amountCents === "0") {
    throw new Error("入账金额必须为正数，最多两位小数");
  }
  return amountCents;
}

function toFinanceIsoDatetime(raw: string) {
  return requiredPastChinaDate(raw, "入账时间").toISOString();
}

function parseExecutionYuanAmount(raw: string) {
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(raw.trim());
  } catch {
    throw new Error("实付金额必须为正数，最多两位小数");
  }
  if (amountCents === "0") {
    throw new Error("实付金额必须为正数，最多两位小数");
  }
  return amountCents;
}

function toExecutionIsoDatetime(raw: string) {
  return requiredPastChinaDate(raw, "实付时间").toISOString();
}

function toDatetimePickerValue(date: Date) {
  return chinaDateTimeInput(date);
}

function notifyReviewValidationWarning(message: string) {
  try {
    toastWarning(message);
  } catch {
    // Non-DOM test environments without mocked feedback-toast ignore TDesign DOM attach errors.
  }
}

function requestProjectExpenseReview(
  decision: ProjectExpenseApprovalReviewActionDecision,
  options?: { fromStickyBar?: boolean }
) {
  const capability = projectExpenseWithdrawalCapability.value;
  const coordinates = capability?.reviewApprovalContext;
  const { projectId, expenseRequestId } = routeIds();
  if (reviewConfirmation.visible && reviewBusyOwnerId === 0 && !reviewSubmitting.value) {
    return;
  }
  clearReviewFieldErrors();
  let invalidField: "comment" | "approvedAmount" | "selfReviewReason" | null = null;
  try {
    if (
      !projectExpenseReviewEnabled.value ||
      !capability ||
      !coordinates ||
      capability.projectId !== projectId ||
      capability.id !== expenseRequestId
    ) {
      throw new Error(
        "项目支出审批资格或坐标未读取，请刷新详情后重试"
      );
    }
    if (reviewBusyOwnerId !== 0 || reviewSubmitting.value) {
      throw new Error("当前审批正在提交，请等待本次操作完成");
    }
    const comment = form.comment.trim();
    if ((decision === "reject" || decision === "return_to_previous") && !comment) {
      invalidField = "comment";
      throw new Error(
        decision === "return_to_previous"
          ? "退回上一审批节点时请填写审批意见"
          : "审批驳回时请填写审批意见"
      );
    }
    if (decision !== "return_to_previous") {
      try {
        projectExpenseApprovedAmountCents(
          selectedDutyCanSetApprovedAmount.value,
          decision,
          form.approvedAmountYuan
        );
      } catch (err) {
        invalidField = "approvedAmount";
        throw err;
      }
    }
    if (requiresProjectExpenseSelfReviewConfirmation.value) {
      try {
        buildApprovalSelfReviewPayload(true, {
          selfReviewReason: form.selfReviewReason,
          confirmationPassword: "validation"
        });
      } catch (err) {
        invalidField = "selfReviewReason";
        throw err;
      }
    }
  } catch (error) {
    const message = formatUnknownApiError(error, "项目支出审批信息不完整");
    actionTone.value = "error";
    actionMessage.value = message;
    notifyReviewValidationWarning(message);
    if (invalidField === "comment") {
      reviewCommentError.value = message;
      scrollAndFocusReviewField(reviewCommentFieldRef.value, "textarea");
    } else if (invalidField === "approvedAmount") {
      reviewApprovedAmountError.value = message;
      scrollAndFocusReviewField(reviewApprovedAmountFieldRef.value, "input");
    } else if (invalidField === "selfReviewReason") {
      reviewSelfReasonError.value = message;
      scrollAndFocusReviewField(reviewSelfReasonFieldRef.value, "textarea");
    }
    return;
  }

  if (options?.fromStickyBar) {
    scrollToReviewSection();
  }

  reviewDialogGeneration += 1;
  Object.assign(reviewConfirmation, {
    visible: true,
    kind: decision,
    error: "",
    dialogGeneration: reviewDialogGeneration,
    projectId,
    expenseRequestId,
    expectedExpenseUpdatedAt: coordinates.expectedExpenseUpdatedAt,
    expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
    expectedNodeIndex: selectedDuty.value
      ? selectedDuty.value.nodeIndex
      : coordinates.expectedNodeIndex,
    expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
    requiresSelfReviewConfirmation:
      requiresProjectExpenseSelfReviewConfirmation.value
  });
  actionMessage.value = "";
}

function cancelProjectExpenseReview() {
  if (reviewBusyOwnerId !== 0) return;
  invalidateProjectExpenseReviewDialog(true);
  actionMessage.value = "";
}

function projectExpenseReviewCapabilityMatches(
  context: ProjectExpenseApprovalReviewActionContext
) {
  const capability = projectExpenseWithdrawalCapability.value;
  const coordinates = capability?.reviewApprovalContext;
  const currentDetail = detail.value;
  const enabledActions = capability?.availableActions.filter(
    (action) => action.key === "review_approval" && action.enabled
  );
  const hasPendingDuties = (capability?.pendingDuties?.length ?? 0) > 0;
  const dutyMatches = hasPendingDuties
    ? capability?.pendingDuties?.some(
        (duty) =>
          duty.nodeIndex === context.expectedNodeIndex &&
          duty.requiresSelfReviewConfirmation ===
            context.requiresSelfReviewConfirmation
      ) === true
    : Boolean(
        capability?.availableActions.some(
          (action) =>
            action.key === "review_approval" &&
            action.enabled &&
            action.requiresSelfReviewConfirmation ===
              context.requiresSelfReviewConfirmation
        ) &&
        coordinates?.expectedNodeIndex === context.expectedNodeIndex
      );
  return (
    capability?.projectId === context.projectId &&
    capability.id === context.expenseRequestId &&
    currentDetail?.projectId === context.projectId &&
    currentDetail.id === context.expenseRequestId &&
    capability.lifecycleUpdatedAt === context.expectedExpenseUpdatedAt &&
    enabledActions?.length === 1 &&
    dutyMatches &&
    coordinates?.expectedExpenseUpdatedAt ===
      context.expectedExpenseUpdatedAt &&
    coordinates.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    coordinates.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt
  );
}

function projectExpenseReviewSelectionMatches(
  context: ProjectExpenseApprovalReviewActionContext
) {
  return (
    reviewConfirmation.visible &&
    reviewConfirmation.kind === context.decision &&
    reviewConfirmation.dialogGeneration === context.dialogGeneration &&
    reviewConfirmation.projectId === context.projectId &&
    reviewConfirmation.expenseRequestId === context.expenseRequestId &&
    reviewConfirmation.expectedExpenseUpdatedAt ===
      context.expectedExpenseUpdatedAt &&
    reviewConfirmation.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    reviewConfirmation.expectedNodeIndex === context.expectedNodeIndex &&
    reviewConfirmation.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt &&
    reviewConfirmation.requiresSelfReviewConfirmation ===
      context.requiresSelfReviewConfirmation
  );
}

function projectExpenseReviewContextIsCurrent(
  context: ProjectExpenseApprovalReviewActionContext
) {
  const currentRoute = routeIds();
  return (
    reviewComponentActive &&
    context.ownerScope === reviewOwnerScope &&
    context.routeGeneration === detailRouteGeneration &&
    context.detailEpoch === detailEpoch &&
    context.dialogGeneration === reviewDialogGeneration &&
    context.operationId === reviewBusyOwnerId &&
    context.projectId === currentRoute.projectId &&
    context.expenseRequestId === currentRoute.expenseRequestId &&
    projectExpenseReviewSelectionMatches(context) &&
    projectExpenseReviewCapabilityMatches(context)
  );
}

function captureProjectExpenseReviewContext(
  decision: ProjectExpenseApprovalReviewActionDecision,
  password: string
): ProjectExpenseApprovalReviewActionContext | null {
  const coordinates = reviewConfirmation;
  const capability = projectExpenseWithdrawalCapability.value;
  const { projectId, expenseRequestId } = routeIds();
  if (
    reviewBusyOwnerId !== 0 ||
    reviewSubmitting.value ||
    !reviewConfirmation.visible ||
    reviewConfirmation.kind !== decision ||
    coordinates.dialogGeneration !== reviewDialogGeneration ||
    !projectExpenseReviewEnabled.value ||
    !capability ||
    coordinates.projectId !== projectId ||
    coordinates.expenseRequestId !== expenseRequestId ||
    !coordinates.expectedExpenseUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    reviewConfirmation.error =
      "审批上下文已失效，请重新打开确认。";
    return null;
  }

  try {
    const comment = form.comment.trim() || undefined;
    if ((decision === "reject" || decision === "return_to_previous") && !comment) {
      throw new Error(
        decision === "return_to_previous"
          ? "退回上一审批节点时请填写审批意见"
          : "审批驳回时请填写审批意见"
      );
    }
    const approvedAmountCents =
      decision === "return_to_previous"
        ? undefined
        : projectExpenseApprovedAmountCents(
            selectedDutyCanSetApprovedAmount.value,
            decision,
            form.approvedAmountYuan
          );
    const selfReview = buildApprovalSelfReviewPayload(
      coordinates.requiresSelfReviewConfirmation,
      {
        selfReviewReason: form.selfReviewReason,
        confirmationPassword: password
      }
    );
    const context = Object.freeze({
      ownerScope: reviewOwnerScope,
      routeGeneration: detailRouteGeneration,
      detailEpoch,
      dialogGeneration: coordinates.dialogGeneration,
      operationId: ++reviewOperationSequence,
      projectId,
      expenseRequestId,
      expectedExpenseUpdatedAt: coordinates.expectedExpenseUpdatedAt,
      expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
      expectedNodeIndex: coordinates.expectedNodeIndex,
      expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
      decision,
      requiresSelfReviewConfirmation:
        coordinates.requiresSelfReviewConfirmation,
      ...(approvedAmountCents ? { approvedAmountCents } : {}),
      ...(comment ? { comment } : {}),
      ...selfReview
    });
    reviewBusyOwnerId = context.operationId;
    reviewSubmitting.value = true;
    reviewConfirmation.error = "";
    actionMessage.value = "";
    return context;
  } catch (error) {
    reviewConfirmation.error =
      formatUnknownApiError(error, "项目支出审批信息不完整");
    return null;
  }
}

function sameProjectExpenseReviewContext(
  left: ProjectExpenseApprovalReviewActionContext,
  right: ProjectExpenseApprovalReviewActionContext
) {
  return (
    left.ownerScope === right.ownerScope &&
    left.routeGeneration === right.routeGeneration &&
    left.detailEpoch === right.detailEpoch &&
    left.dialogGeneration === right.dialogGeneration &&
    left.operationId === right.operationId &&
    left.projectId === right.projectId &&
    left.expenseRequestId === right.expenseRequestId &&
    left.expectedExpenseUpdatedAt === right.expectedExpenseUpdatedAt &&
    left.expectedApprovalInstanceId === right.expectedApprovalInstanceId &&
    left.expectedNodeIndex === right.expectedNodeIndex &&
    left.expectedApprovalUpdatedAt === right.expectedApprovalUpdatedAt &&
    left.decision === right.decision &&
    left.requiresSelfReviewConfirmation ===
      right.requiresSelfReviewConfirmation &&
    left.approvedAmountCents === right.approvedAmountCents &&
    left.comment === right.comment &&
    left.selfReviewReason === right.selfReviewReason &&
    left.confirmationPassword === right.confirmationPassword
  );
}

function preparedProjectExpenseReviewIsCurrent(
  context: ProjectExpenseApprovalReviewActionContext,
  prepared: PrepareProjectExpenseApprovalReviewActionResult
) {
  return (
    prepared.status === "ready" &&
    sameProjectExpenseReviewContext(context, prepared.context) &&
    projectExpenseReviewContextIsCurrent(context)
  );
}

async function completeProjectExpenseReview(
  context: ProjectExpenseApprovalReviewActionContext
) {
  if (!projectExpenseReviewContextIsCurrent(context)) return;
  invalidateProjectExpenseReviewDialog(true);
  clearReviewFieldErrors();
  form.comment = "";
  form.approvedAmountYuan = "";
  form.selfReviewReason = "";
  actionTone.value = "success";
  actionMessage.value =
    context.decision === "approve"
      ? "项目支出审批已通过，详情已刷新。"
      : context.decision === "return_to_previous"
        ? "项目支出审批已退回上一审批节点重审，详情已刷新。"
        : "项目支出审批已驳回，详情已刷新。";
  await loadDetail();
  await notifyProjectExpenseContinuousApprovalCompleted(
    context.decision,
    context.expenseRequestId || routeIds().expenseRequestId
  );
}

async function failProjectExpenseReview(
  context: ProjectExpenseApprovalReviewActionContext,
  error: unknown
) {
  if (!projectExpenseReviewContextIsCurrent(context)) return;
  const stolenCheck = await checkProjectExpenseStolenError(
    error,
    context.decision,
    context.expenseRequestId || routeIds().expenseRequestId
  );
  if (!projectExpenseReviewContextIsCurrent(context)) return;
  if (stolenCheck.handledAsStolen) {
    invalidateProjectExpenseReviewDialog(true);
    actionTone.value = "success";
    actionMessage.value = stolenCheck.errorMessage;
    await loadDetail();
    return;
  }
  const reason = stolenCheck.errorMessage;
  actionTone.value = "error";
  actionMessage.value = reason;
  reviewConfirmation.error = reason;
}

function finishProjectExpenseReview(
  context: ProjectExpenseApprovalReviewActionContext
) {
  if (
    context.ownerScope === reviewOwnerScope &&
    context.operationId === reviewBusyOwnerId
  ) {
    reviewBusyOwnerId = 0;
    reviewSubmitting.value = false;
  }
}

function confirmProjectExpenseReviewApprove(values: {
  reason: string;
  password: string;
}) {
  return executeProjectExpenseApprovalReviewAction({
    decision: "approve",
    capture: () =>
      captureProjectExpenseReviewContext("approve", values.password),
    preflight: (context) =>
      prepareProjectExpenseApprovalReviewAction({
        ...context,
        decision: "approve",
        isCurrent: projectExpenseReviewContextIsCurrent
      }),
    current: preparedProjectExpenseReviewIsCurrent,
    complete: completeProjectExpenseReview,
    fail: failProjectExpenseReview,
    finish: finishProjectExpenseReview
  });
}

function confirmProjectExpenseReviewReturnToPrevious(values: {
  reason: string;
  password: string;
}) {
  return executeProjectExpenseApprovalReviewAction({
    decision: "return_to_previous",
    capture: () =>
      captureProjectExpenseReviewContext("return_to_previous", values.password),
    preflight: (context) =>
      prepareProjectExpenseApprovalReviewAction({
        ...context,
        decision: "return_to_previous",
        isCurrent: projectExpenseReviewContextIsCurrent
      }),
    current: preparedProjectExpenseReviewIsCurrent,
    complete: completeProjectExpenseReview,
    fail: failProjectExpenseReview,
    finish: finishProjectExpenseReview
  });
}

function confirmProjectExpenseReviewReject(values: {
  reason: string;
  password: string;
}) {
  return executeProjectExpenseApprovalReviewAction({
    decision: "reject",
    capture: () =>
      captureProjectExpenseReviewContext("reject", values.password),
    preflight: (context) =>
      prepareProjectExpenseApprovalReviewAction({
        ...context,
        decision: "reject",
        isCurrent: projectExpenseReviewContextIsCurrent
      }),
    current: preparedProjectExpenseReviewIsCurrent,
    complete: completeProjectExpenseReview,
    fail: failProjectExpenseReview,
    finish: finishProjectExpenseReview
  });
}

function openProjectExpenseWithdrawal() {
  const capability = projectExpenseWithdrawalCapability.value;
  const coordinates = capability?.withdrawalContext;
  const { projectId, expenseRequestId } = routeIds();
  if (
    !withdrawalEnabled.value ||
    !capability ||
    !coordinates ||
    capability.projectId !== projectId ||
    capability.id !== expenseRequestId ||
    withdrawalBusyOwnerId !== 0
  ) {
    return;
  }
  withdrawalDialogGeneration.value += 1;
  Object.assign(withdrawalConfirmation, {
    visible: true,
    error: "",
    reason: "",
    dialogGeneration: withdrawalDialogGeneration.value,
    projectId,
    expenseRequestId,
    expectedExpenseUpdatedAt: coordinates.expectedExpenseUpdatedAt,
    expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
    expectedNodeIndex: coordinates.expectedNodeIndex,
    expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt
  });
}

function cancelProjectExpenseWithdrawal() {
  if (withdrawalBusyOwnerId !== 0) return;
  invalidateProjectExpenseWithdrawalDialog(true);
}

function withdrawalCapabilityMatches(
  context: ProjectExpenseWithdrawalActionContext
) {
  const capability = projectExpenseWithdrawalCapability.value;
  const coordinates = capability?.withdrawalContext;
  const currentDetail = detail.value;
  const enabledActions = capability?.availableActions.filter(
    (action) => action.key === "withdraw" && action.enabled
  );
  return (
    capability?.projectId === context.projectId &&
    capability.id === context.expenseRequestId &&
    currentDetail?.projectId === context.projectId &&
    currentDetail.id === context.expenseRequestId &&
    capability.lifecycleUpdatedAt === context.expectedExpenseUpdatedAt &&
    enabledActions?.length === 1 &&
    coordinates?.expectedExpenseUpdatedAt ===
      context.expectedExpenseUpdatedAt &&
    coordinates.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    coordinates.expectedNodeIndex === context.expectedNodeIndex &&
    coordinates.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt
  );
}

function withdrawalSelectionMatches(
  context: ProjectExpenseWithdrawalActionContext
) {
  return (
    withdrawalConfirmation.visible &&
    withdrawalConfirmation.dialogGeneration === context.dialogGeneration &&
    withdrawalConfirmation.projectId === context.projectId &&
    withdrawalConfirmation.expenseRequestId === context.expenseRequestId &&
    withdrawalConfirmation.expectedExpenseUpdatedAt ===
      context.expectedExpenseUpdatedAt &&
    withdrawalConfirmation.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    withdrawalConfirmation.expectedNodeIndex === context.expectedNodeIndex &&
    withdrawalConfirmation.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt
  );
}

function withdrawalContextIsCurrent(
  context: ProjectExpenseWithdrawalActionContext
) {
  const currentRoute = routeIds();
  return (
    withdrawalComponentActive &&
    context.ownerScope === withdrawalOwnerScope &&
    context.routeGeneration === detailRouteGeneration &&
    context.detailEpoch === detailEpoch &&
    context.dialogGeneration === withdrawalDialogGeneration.value &&
    context.operationId === withdrawalBusyOwnerId &&
    context.projectId === currentRoute.projectId &&
    context.expenseRequestId === currentRoute.expenseRequestId &&
    withdrawalSelectionMatches(context) &&
    withdrawalCapabilityMatches(context)
  );
}

function captureProjectExpenseWithdrawalContext(
  action: "withdraw"
): ProjectExpenseWithdrawalActionContext | null {
  const coordinates = withdrawalConfirmation;
  const { projectId, expenseRequestId } = routeIds();
  if (
    action !== "withdraw" ||
    withdrawalBusyOwnerId !== 0 ||
    !withdrawalConfirmation.visible ||
    coordinates.dialogGeneration !== withdrawalDialogGeneration.value ||
    !withdrawalEnabled.value ||
    coordinates.projectId !== projectId ||
    coordinates.expenseRequestId !== expenseRequestId ||
    !coordinates.expectedExpenseUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    withdrawalConfirmation.error =
      "撤回上下文已失效，请重新打开确认。";
    return null;
  }
  const context = Object.freeze({
    action,
    ownerScope: withdrawalOwnerScope,
    routeGeneration: detailRouteGeneration,
    detailEpoch,
    dialogGeneration: coordinates.dialogGeneration,
    operationId: ++withdrawalOperationSequence,
    projectId,
    expenseRequestId,
    expectedExpenseUpdatedAt: coordinates.expectedExpenseUpdatedAt,
    expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
    expectedNodeIndex: coordinates.expectedNodeIndex,
    expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
    ...((coordinates.reason ?? "").trim()
      ? { reason: (coordinates.reason ?? "").trim() }
      : {})
  });
  withdrawalBusyOwnerId = context.operationId;
  withdrawalSubmitting.value = true;
  withdrawalConfirmation.error = "";
  return context;
}

function sameWithdrawalContext(
  left: ProjectExpenseWithdrawalActionContext,
  right: ProjectExpenseWithdrawalActionContext
) {
  return (
    left.action === right.action &&
    left.ownerScope === right.ownerScope &&
    left.routeGeneration === right.routeGeneration &&
    left.detailEpoch === right.detailEpoch &&
    left.dialogGeneration === right.dialogGeneration &&
    left.operationId === right.operationId &&
    left.projectId === right.projectId &&
    left.expenseRequestId === right.expenseRequestId &&
    left.expectedExpenseUpdatedAt === right.expectedExpenseUpdatedAt &&
    left.expectedApprovalInstanceId === right.expectedApprovalInstanceId &&
    left.expectedNodeIndex === right.expectedNodeIndex &&
    left.expectedApprovalUpdatedAt === right.expectedApprovalUpdatedAt
  );
}

function preparedWithdrawalIsCurrent(
  context: ProjectExpenseWithdrawalActionContext,
  prepared: PrepareProjectExpenseWithdrawalActionResult
) {
  return (
    prepared.status === "ready" &&
    sameWithdrawalContext(context, prepared.context) &&
    withdrawalContextIsCurrent(context)
  );
}

async function completeProjectExpenseWithdrawal(
  context: ProjectExpenseWithdrawalActionContext
) {
  if (!withdrawalContextIsCurrent(context)) return;
  withdrawalConfirmation.visible = false;
  withdrawalConfirmation.error = "";
  withdrawalConfirmation.reason = "";
  actionTone.value = "success";
  actionMessage.value = "项目支出申请已撤回为草稿，可编辑后重新提交或放弃。";
  await loadDetail();
}

function failProjectExpenseWithdrawal(
  context: ProjectExpenseWithdrawalActionContext,
  error: unknown
) {
  if (!withdrawalContextIsCurrent(context)) return;
  const reason =
    formatUnknownApiError(error, "项目支出申请撤回失败");
  actionTone.value = "error";
  actionMessage.value = reason;
  withdrawalConfirmation.error = reason;
}

function finishProjectExpenseWithdrawal(
  context: ProjectExpenseWithdrawalActionContext
) {
  if (
    context.ownerScope === withdrawalOwnerScope &&
    context.operationId === withdrawalBusyOwnerId
  ) {
    withdrawalBusyOwnerId = 0;
    withdrawalSubmitting.value = false;
  }
}

function confirmProjectExpenseWithdrawal(reason?: string) {
  return executeProjectExpenseWithdrawalAction({
    action: "withdraw",
    capture: () => {
      withdrawalConfirmation.reason = typeof reason === "string" ? reason.trim() : "";
      return captureProjectExpenseWithdrawalContext("withdraw");
    },
    preflight: (context) =>
      prepareProjectExpenseWithdrawalAction({
        ...context,
        isCurrent: withdrawalContextIsCurrent
      }),
    current: preparedWithdrawalIsCurrent,
    complete: completeProjectExpenseWithdrawal,
    fail: failProjectExpenseWithdrawal,
    finish: finishProjectExpenseWithdrawal
  });
}

function buildValidatedDraftPayload() {
  const paymentSubject = draftForm.paymentSubject.trim();
  const reason = draftForm.reason.trim();
  if (!paymentSubject) {
    draftValidationError.value = "请填写付款主体";
    return null;
  }
  if (!reason) {
    draftValidationError.value = "请填写付款事由";
    return null;
  }
  let cents: string;
  try {
    cents = yuanTextToCentsText(draftForm.requestedAmountYuan.trim());
  } catch (error) {
    draftValidationError.value = formatUnknownApiError(error, "请输入有效的申请金额");
    return null;
  }
  if (!cents || BigInt(cents) <= 0n) {
    draftValidationError.value = "申请金额必须大于零";
    return null;
  }
  draftValidationError.value = "";
  return {
    expectedExpenseUpdatedAt: detail.value?.draftContext?.expectedExpenseUpdatedAt,
    paymentSubject,
    reason,
    requestedAmountCents: cents,
    paymentMethod: draftForm.paymentMethod,
    counterpartyName: draftForm.counterpartyName.trim() || null,
    counterpartyAccountName: draftForm.counterpartyAccountName.trim() || null,
    counterpartyBankName: draftForm.counterpartyBankName.trim() || null,
    counterpartyBankAccount: draftForm.counterpartyBankAccount.trim() || null
  };
}

async function saveProjectExpenseDraft() {
  if (draftSubmitting.value || !draftEditEnabled.value) return;
  const payload = buildValidatedDraftPayload();
  if (!payload) return;
  const { projectId, expenseRequestId } = routeIds();
  draftSubmitting.value = true;
  try {
    await updateProjectExpenseDraftWithCapability(projectId, expenseRequestId, payload);
    actionTone.value = "success";
    actionMessage.value = "项目支出草稿已保存。";
    await loadDetail();
  } catch (error) {
    draftValidationError.value = formatUnknownApiError(error, "保存项目支出草稿失败");
  } finally {
    draftSubmitting.value = false;
  }
}

async function saveAndResubmitProjectExpenseDraft() {
  if (draftSubmitting.value || !draftEditEnabled.value) return;
  const payload = buildValidatedDraftPayload();
  if (!payload) return;
  const { projectId, expenseRequestId } = routeIds();
  draftSubmitting.value = true;
  try {
    const saved = (await updateProjectExpenseDraftWithCapability(
      projectId,
      expenseRequestId,
      payload
    )) as { updatedAt?: string } | null;
    const resubmitBody = saved?.updatedAt
      ? { expectedExpenseUpdatedAt: saved.updatedAt }
      : {};
    await resubmitProjectExpenseDraftWithCapability(projectId, expenseRequestId, resubmitBody);
    actionTone.value = "success";
    actionMessage.value = "项目支出已重新提交审批，开启新一轮审批流程。";
    await loadDetail();
  } catch (error) {
    draftValidationError.value = formatUnknownApiError(error, "重新提交项目支出审批失败");
  } finally {
    draftSubmitting.value = false;
  }
}

function openAbandonDraftDialog() {
  if (draftSubmitting.value) return;
  abandonDialogError.value = "";
  abandonDialogVisible.value = true;
}

async function confirmAbandonDraft(payload?: { reason?: string }) {
  if (draftSubmitting.value) return;
  const { projectId, expenseRequestId } = routeIds();
  draftSubmitting.value = true;
  abandonDialogError.value = "";
  try {
    const abandonBody = {
      expectedExpenseUpdatedAt: detail.value?.draftContext?.expectedExpenseUpdatedAt,
      ...(payload?.reason?.trim() ? { reason: payload.reason.trim() } : {})
    };
    await abandonProjectExpenseDraftWithCapability(projectId, expenseRequestId, abandonBody);
    abandonDialogVisible.value = false;
    actionTone.value = "success";
    actionMessage.value = "项目支出草稿已放弃并归入历史记录。";
    await loadDetail();
  } catch (error) {
    abandonDialogError.value = formatUnknownApiError(error, "放弃项目支出草稿失败");
  } finally {
    draftSubmitting.value = false;
  }
}

async function updateProjectExpenseDraftWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof updateProjectExpenseDraft>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(
    projectId,
    expenseRequestId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("edit_draft");
  if (!operationAllowed) throw new Error("当前用户不能编辑该项目支出草稿");
  return updateProjectExpenseDraft(projectId, expenseRequestId, body);
}

async function resubmitProjectExpenseDraftWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof resubmitProjectExpenseDraft>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(
    projectId,
    expenseRequestId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("resubmit");
  if (!operationAllowed) throw new Error("当前用户不能重新提交该项目支出草稿");
  return resubmitProjectExpenseDraft(projectId, expenseRequestId, body);
}

async function abandonProjectExpenseDraftWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof abandonProjectExpenseDraft>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(
    projectId,
    expenseRequestId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("abandon_draft");
  if (!operationAllowed) throw new Error("当前用户不能放弃该项目支出草稿");
  return abandonProjectExpenseDraft(projectId, expenseRequestId, body);
}

function openVoidDialog() {
  if (voidSubmitting.value || !voidActionEnabled.value) return;
  voidDialogError.value = "";
  voidDialogVisible.value = true;
}

async function confirmVoidProjectExpense(payload: { reason: string; password: string }) {
  if (voidSubmitting.value || !voidActionEnabled.value) return;
  const { projectId, expenseRequestId } = routeIds();
  voidSubmitting.value = true;
  voidDialogError.value = "";
  try {
    await voidProjectExpenseRequestWithCapability(projectId, expenseRequestId, {
      reason: payload.reason
    });
    voidDialogVisible.value = false;
    actionTone.value = "success";
    actionMessage.value = "项目支出申请已作废，审批和金额历史已保留。";
    await loadDetail();
  } catch (error) {
    voidDialogError.value = formatUnknownApiError(error, "作废项目支出申请失败");
  } finally {
    voidSubmitting.value = false;
  }
}

async function voidProjectExpenseRequestWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof voidProjectExpenseRequest>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(
    projectId,
    expenseRequestId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) {
    throw new Error("项目支出已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes("void");
  if (!operationAllowed) throw new Error("当前用户不能作废该项目支出申请");
  return voidProjectExpenseRequest(projectId, expenseRequestId, body);
}

function formatDateTime(value: string | null | undefined) {
  return formatBeijingDateTime(value);
}

watch(
  () => [routeIds().projectId, routeIds().expenseRequestId] as const,
  () => {
    clearProjectExpenseRouteContext();
    scheduleRouteDetailLoad();
  },
  { flush: "sync" }
);

onMounted(() => {
  void loadDetail();
});

onBeforeUnmount(() => {
  reviewComponentActive = false;
  withdrawalComponentActive = false;
  executionComponentActive = false;
  financeComponentActive = false;
  clearProjectExpenseRouteContext();
});
</script>

<style scoped>
.review-form,
.approval-self-review-fields {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-lg);
}

.review-buttons {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
}

.summary-grid div {
  display: grid;
  align-content: start;
  min-width: 0;
  gap: var(--jg-space-xs);
}

.summary-grid dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.summary-grid dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.expense-detail-error {
  display: grid;
  gap: var(--jg-space-md);
}

.expense-detail-error__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.summary-amount {
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.summary-amount dd {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.summary-wide {
  grid-column: 1 / -1;
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.execution-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
  min-width: 0;
}

.execution-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.execution-field--wide {
  grid-column: 1 / -1;
}

.execution-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--jg-space-md);
}

@container jg-page (max-width: 840px) {
  .summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .execution-form {
    grid-template-columns: minmax(0, 1fr);
  }

  .review-buttons {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .execution-actions {
    display: grid;
  }
}

@media (max-width: 767px) {
  .summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .execution-form {
    grid-template-columns: minmax(0, 1fr);
  }

  .review-buttons {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .execution-actions {
    display: grid;
  }

  .review-form :deep(.t-radio-group--filled) {
    display: flex;
    flex-wrap: wrap;
    width: 100%;
    gap: var(--jg-space-xs);
  }

  .review-form :deep(.t-radio-group--filled .t-radio-group__bg-block) {
    display: none;
  }

  .review-form :deep(.t-radio-group--filled .t-radio-button) {
    flex: 1 1 auto;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    white-space: normal;
    text-align: center;
  }

  .review-form :deep(.t-radio-group--filled .t-radio-button::before) {
    display: none;
  }

  .review-form :deep(.t-radio-group--filled .t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-surface);
    border-radius: var(--jg-radius-control);
    color: var(--jg-color-text-primary);
  }
}
</style>
