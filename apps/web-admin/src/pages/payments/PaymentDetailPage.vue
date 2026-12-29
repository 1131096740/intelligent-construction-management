<template>
  <JgApprovalDetailShell
    class="payment-detail-page jg-responsive-detail"
    :class="{ 'payment-detail-page--review': paymentReviewEnabled }"
    :loading="detailLoading && !paymentDetail"
    loading-label="正在读取付款详情"
    loading-description="正在读取审批、实付、凭证与关联记录，请稍候。"
    :skeleton-tab-count="2"
  >
    <template #header>
      <div
        v-if="paymentDetailBackTarget"
        class="detail-back-bar"
      >
        <t-button
          variant="text"
          size="small"
          @click="goBackToPaymentLedger"
        >
          {{ paymentDetailBackTarget.label }}
        </t-button>
      </div>
      <div
        ref="paymentHeaderWrapRef"
        class="payment-header-wrap"
      >
        <JgDetailHeader
          collapsible
          status-variant="dot"
          :business-code="paymentDetailHeaderView.businessCode"
          :title="paymentDetailHeaderView.title"
          :status="paymentDetailHeaderView.status"
          :status-tone="paymentDetailHeaderView.statusTone"
          :owner="paymentDetailHeaderView.owner"
          :current-node="paymentDetailHeaderView.currentNode"
          :next-step="paymentDetailHeaderView.nextStep"
          :requested-amount="paymentRequestedAmountView"
          :eyebrow-items="paymentHeaderEyebrowItems"
          :party-facts="paymentHeaderPartyFacts"
          :kpi-items="paymentHeaderKpiItems"
          :primary-action-label="paymentHeaderPrimaryActionLabel"
          :primary-action-disabled="detailLoading"
          @primary-action="openPrimaryAction"
        >
          <template #actions>
            <ApprovalDocumentDownload
              v-if="paymentDetail"
              business-type="payment_request"
              :business-id="paymentDetail.paymentId || paymentDetail.id"
              :refresh-key="`${paymentDetail.paymentId || paymentDetail.id}:${paymentDetail.lifecycleUpdatedAt ?? ''}:${paymentDetailHeaderView.status}:${paymentDetail.approvalTimeline.length ?? 0}:${paymentDetail.reviewApprovalContext?.expectedApprovalInstanceId ?? ''}:${progressRefreshCounter}`"
              @availability-change="headerApprovalDocAvailable = $event.available"
            />
            <t-button
              v-if="!headerApprovalDocAvailable && isPaymentActionEnabled('download_approval_form')"
              variant="outline"
              :loading="actionBusy === 'approvalForm'"
              @click="requestApprovalFormDownload"
            >
              {{ paymentDetail?.availableActions.find(action => action.key === "download_approval_form")?.label ?? "下载审批单 PDF" }}
            </t-button>
            <JgActionButton
              class="payment-header-audit-btn"
              variant="text"
              :disabled="detailLoading || !paymentDetail"
              :disabled-reason="detailLoading ? '正在读取付款详情，请稍候' : !paymentDetail ? '付款详情尚未加载' : ''"
              @click="openChainLink('/audit')"
            >
              审计记录
            </JgActionButton>
          </template>
        </JgDetailHeader>
        <div
          v-if="paymentDetail && paymentMobileSummarySignals.length"
          class="payment-mobile-signals"
          role="status"
          aria-label="付款首屏核查摘要"
          data-testid="payment-mobile-signals"
        >
          <span
            v-for="signal in paymentMobileSummarySignals"
            :key="signal.key"
            class="payment-mobile-signals__item"
            :class="`payment-mobile-signals__item--${signal.tone}`"
          >
            {{ signal.label }}
          </span>
        </div>
      </div>
    </template>

    <BusinessFeedback
      v-if="paymentDetailLoadError"
      :state="loadErrorState"
      :title="loadErrorState === 'permission' ? '当前账号无权查看此付款' : '付款详情读取失败'"
      :description="paymentDetailLoadError"
      action-label="重新加载"
      @action="reloadPaymentDetail"
    />

    <BusinessFeedback
      v-if="actionMessage"
      :state="actionFeedbackState"
      :title="actionFeedbackState === 'success' ? '操作已完成' : '操作未完成'"
      :description="actionMessage"
    />

    <template v-if="paymentDetail">
      <JgApprovalRiskSummaryCard
        business-type="payment_request"
        :business-id="paymentDetail.paymentId || paymentDetail.id"
        :refresh-key="`${paymentDetailHeaderView.status}:${progressRefreshCounter}`"
      />
      <ApprovalRejectionBanner
        :business-type="paymentProgressBusinessType"
        :business-id="paymentProgressBusinessId"
        :active="!paymentReviewEnabled"
        :refresh-key="`${paymentProgressBusinessType}:${paymentProgressBusinessId}:${paymentDetail.lifecycleUpdatedAt ?? ''}:${paymentDetailHeaderView.status}:${paymentDetail.approvalTimeline.length}:${paymentDetail.reviewApprovalContext?.expectedApprovalInstanceId ?? ''}:${progressRefreshCounter}`"
      />
      <t-alert
        v-if="paymentVoidedRemainingNotice"
        theme="info"
        :title="paymentVoidedRemainingNotice.title"
        :message="paymentVoidedRemainingNotice.message"
      />
      <t-alert
        v-if="paymentDetail.paymentPlanId"
        theme="info"
        data-testid="payment-detail-plan-source-banner"
        :title="`来自资金计划：${paymentDetail.paymentPlanCode || paymentDetail.paymentPlanTitle || '项目资金计划'}`"
        :message="paymentPlanSourceNoticeMessage"
      >
        <template #operation>
          <div class="payment-plan-banner-actions">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="project_fund_plan"
              :record-id="paymentDetail.paymentPlanId"
              :label="`查看资金计划 ${paymentDetail.paymentPlanCode || ''}`"
              appearance="button-outline"
              size="small"
            />
            <t-button
              v-if="canReadPaymentPlan"
              size="small"
              theme="primary"
              variant="outline"
              :loading="actionBusy === 'parentPlanApprovalForm'"
              data-testid="payment-detail-parent-plan-pdf-btn"
              @click="downloadParentPlanApprovalPdf"
            >
              查看父计划审批单 PDF
            </t-button>
          </div>
        </template>
      </t-alert>
      <t-alert
        v-if="affiliatePaymentExecutionNotice"
        theme="warning"
        title="施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）"
        :message="affiliatePaymentExecutionNotice"
      >
        <template v-if="affiliateRecordPaymentChainLink" #operation>
          <t-button
            size="small"
            theme="primary"
            variant="outline"
            @click="openChainLink(affiliateRecordPaymentChainLink.to)"
          >
            {{ affiliateRecordPaymentChainLink.label }}
          </t-button>
        </template>
      </t-alert>
      <t-alert
        v-if="paymentDetail.advanceWarning?.exceedsThreshold"
        theme="error"
        :title="paymentDetail.advanceWarning.label || '预付超 30% 重点关注'"
        :message="paymentDetail.advanceWarning.message || ''"
      />
      <t-alert
        v-else-if="paymentDetail.advanceWarning?.unlimitedContractTotal"
        theme="info"
        :title="paymentDetail.advanceWarning.label || '无固定总价合同'"
        :message="paymentDetail.advanceWarning.message || ''"
      />

      <DutySmsStatusPanel
        v-if="auth.user?.id && paymentReviewEnabled"
        :key="`${auth.user.id}:${paymentDetail.paymentId || paymentDetail.id}:${paymentApprovalCapability?.reviewApprovalContext?.expectedApprovalInstanceId}:${paymentApprovalCapability?.reviewApprovalContext?.expectedNodeIndex}:${paymentApprovalCapability?.reviewApprovalContext?.expectedApprovalUpdatedAt}`"
        domain="payments"
        label="付款审批待办短信"
        :business-id="paymentDetail.paymentId || paymentDetail.id"
      />
      <nav
        class="detail-navigation"
        aria-label="付款详情分区"
      >
        <t-tabs v-model="activeTab">
          <t-tab-panel
            v-for="tab in visiblePaymentDetailTabs"
            :key="tab.value"
            :value="tab.value"
            :label="tab.label"
          />
        </t-tabs>
      </nav>

      <template v-if="activeTab === 'overview'">
        <PaymentDetailOverviewTab
          :overview-meta="paymentOverviewMetaView"
          :base-info="paymentBaseInfoUniqueView"
          :project-name="paymentDetail.projectName"
          :contract-code="paymentDetail.contractCode"
          :contract-name="paymentDetail.contractName"
          :contract-route="paymentContractLinkRoute"
          :payer-company-name="paymentDetail.payerCompanyName"
          :is-affiliate-payment="isAffiliatePayment"
          :payee-name="paymentDetail.payeeName"
          :payee-account-name="paymentDetail.payeeAccountName"
          :payee-bank-name="paymentDetail.payeeBankName"
          :payee-bank-account="paymentDetail.payeeBankAccount"
          :applicant-name="paymentApplicantNameView"
          :submitted-at="paymentDetail.submittedAt"
          :payment-matter="paymentDetail.paymentMatter"
          :amount-calculation-explanation="paymentDetail.amountCalculationExplanation"
        />

        <section
          v-if="paymentEvidenceFilesView.length"
          class="content-panel"
          aria-label="付款依据与凭证附件"
        >
          <header class="section-heading">
            <div>
              <h2>付款依据与凭证附件（{{ paymentEvidenceFilesView.length }} 份）</h2>
            </div>
          </header>
          <EvidenceFileCards
            class="payment-evidence-cards"
            :files="paymentEvidenceFilesView"
          >
            <template #actions="{ file }">
              <t-button
                v-if="file.fileId && file.canDownload && isPaymentActionEnabled('download_file')"
                size="small"
                variant="outline"
                :loading="actionBusy === 'download' && paymentActionForm.downloadFileId === file.fileId"
                :disabled="Boolean(actionBusy)"
                @click="requestPaymentFileDownload(file.fileId)"
              >
                下载文件
              </t-button>
            </template>
          </EvidenceFileCards>
        </section>

        <section
          v-if="hasMainScreenActions"
          class="content-panel payment-action-section"
          aria-label="付款流程办理"
        >
          <div
            v-if="showPaymentApprovalActions"
            id="payment-inline-approval-panel"
            ref="inlineApprovalSectionRef"
            tabindex="-1"
            class="payment-inline-approval-wrap"
          >
            <JgInlineApprovalPanel
              v-if="paymentReviewActionEnabled('review_approval') && paymentReviewEnabled"
              ref="inlineApprovalPanelRef"
              :reset-key="paymentApprovalPanelResetKey"
              v-model:comment="paymentActionForm.approvalComment"
              v-model:self-review-reason="paymentActionForm.selfReviewReason"
              v-model:confirmation-password="paymentActionForm.selfReviewPassword"
              :decision-summary="paymentApprovalDecisionSummary"
              title="付款审批"
              :node-label="paymentReviewNodeView !== '-' ? paymentReviewNodeView : ''"
              :next-step-hint="
                parallelPaymentReview
                  ? '所有待办岗位都通过后，付款申请才进入已批待付。'
                  : '全部审批通过后，仍需财务或出纳登记实际付款。'
              "
              :busy="actionBusy === 'approval'"
              :error="paymentReviewInlineError"
              :error-code="paymentReviewInlineErrorCode"
              :comment-placeholder="parallelPaymentReview ? '驳回或退回时必须填写意见' : '驳回或退回时必须填写原因'"
              :show-approve="paymentReviewEnabled"
              approve-label="通过"
              :approve-confirm-text="paymentApproveConfirmText"
              approve-confirm-btn="确认通过"
              :show-return="Boolean(paymentReviewEnabled && paymentApprovalCapability?.reviewApprovalContext?.canReturnForRevision)"
              return-label="驳回（退回修改）"
              :show-reject="Boolean(paymentReviewEnabled && !parallelPaymentReview)"
              reject-label="驳回"
              :reject-require-confirm="true"
              reject-confirm-text="驳回后本轮审批将终止，驳回原因会写入审批历史，确认驳回？"
              reject-confirm-btn="确认驳回"
              :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
              :requires-self-review="requiresPaymentSelfReviewConfirmation"
              @approve="confirmPaymentApprovalApprove"
              @return="confirmPaymentApprovalReturn"
              @reject="confirmPaymentApprovalReject"
              @clear-error="clearPaymentReviewInlineError"
            >
              <template #extra>
                <div class="payment-review-amount">
                  <template v-if="canAdjustApprovedAmount && editingApprovedAmount">
                    <div class="action-field">
                      <span>审批金额（可选）</span>
                      <JgMoneyInput
                        v-model="paymentActionForm.approvedAmountYuan"
                        unit="yuan"
                        aria-label="审批金额（可选）"
                        :placeholder="paymentRequestedAmountInput || '输入调整后的金额'"
                      />
                    </div>
                    <t-button variant="text" theme="primary" @click="useRequestedApprovalAmount">
                      按申请金额
                    </t-button>
                  </template>
                  <template v-else>
                    <dl class="payment-review-fixed-amount">
                      <dt>审批金额</dt>
                      <dd>{{ paymentRequestedAmountView }}</dd>
                    </dl>
                    <t-button
                      v-if="canAdjustApprovedAmount"
                      variant="text"
                      theme="primary"
                      @click="editingApprovedAmount = true"
                    >
                      调整金额
                    </t-button>
                  </template>
                </div>
              </template>
            </JgInlineApprovalPanel>
          </div>

          <div
            v-if="paymentDetail.revisionSubmissionContext && isPaymentActionEnabled('revise_and_submit')"
            class="action-group"
          >
            <div class="action-title">
              <strong>修改并重新提交</strong>
            </div>
            <div class="action-fields">
              <div class="action-field">
                <span>申请金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
                <JgMoneyInput
                  v-model="paymentRevisionForm.amountYuan"
                  unit="yuan"
                  aria-label="申请金额"
                  required
                />
              </div>
              <label class="action-field action-field--wide">
                <span>付款事项</span>
                <t-input
                  v-model="paymentRevisionForm.paymentMatter"
                  :maxlength="500"
                />
              </label>
              <label class="action-field action-field--wide">
                <span>金额计算说明</span>
                <t-textarea
                  v-model="paymentRevisionForm.amountCalculationExplanation"
                  :maxlength="2000"
                />
              </label>
            </div>
            <div class="action-buttons">
              <t-button
                variant="outline"
                :loading="actionBusy === 'saveDraft'"
                :disabled="Boolean(actionBusy)"
                @click="savePaymentDraft"
              >
                保存草稿
              </t-button>
              <t-button
                theme="primary"
                :loading="actionBusy === 'revision'"
                :disabled="Boolean(actionBusy)"
                @click="submitPaymentRevision"
              >
                保存并提交审批
              </t-button>
              <t-button
                variant="outline"
                :disabled="Boolean(actionBusy)"
                @click="openFullPaymentDraftEditor"
              >
                修改项目 / 合同 / 付款来源
              </t-button>
              <t-button
                v-if="isPaymentActionEnabled('abandon_application')"
                theme="danger"
                variant="outline"
                :loading="actionBusy === 'abandonApplication'"
                :disabled="Boolean(actionBusy)"
                @click="requestAbandonPayment"
              >
                放弃申请
              </t-button>
            </div>
          </div>

          <div
            v-else-if="isPaymentActionEnabled('abandon_application')"
            class="action-group"
          >
            <div class="action-title">
              <strong>结束本笔申请</strong>
              <span>放弃后审批、附件与操作历史继续保留</span>
            </div>
            <div class="action-buttons">
              <t-button
                theme="danger"
                variant="outline"
                :loading="actionBusy === 'abandonApplication'"
                :disabled="Boolean(actionBusy)"
                @click="requestAbandonPayment"
              >
                放弃申请
              </t-button>
            </div>
          </div>

          <div
            v-if="paymentDetail.remainderWithdrawalContext && isPaymentActionEnabled('withdraw_remainder')"
            class="action-group"
          >
            <div class="action-title">
              <strong>撤回并调整余款</strong>
              <span>剩余待付 {{ formatCents(paymentDetail.remainderWithdrawalContext.remainingAmountCents) }}</span>
            </div>
            <div class="action-fields">
              <div class="action-field">
                <span>调整后的待付金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
                <JgMoneyInput
                  v-model="remainderForm.amountYuan"
                  unit="yuan"
                  aria-label="调整后的待付金额"
                  required
                />
              </div>
              <label class="action-field">
                <span>新付款单号</span>
                <t-input v-model="remainderForm.code" />
              </label>
              <label class="action-field action-field--wide">
                <span>调整原因</span>
                <t-textarea v-model="remainderForm.reason" maxlength="200" />
              </label>
            </div>
            <p>填 0 可撤回全部余款。填写新金额时，新申请会由全部岗位重新审批。</p>
            <t-button theme="primary" :loading="actionBusy === 'remainderWithdrawal'" @click="prepareRemainderWithdrawal">
              核对余款调整
            </t-button>
          </div>

          <div
            v-if="canUseRegisteredExecutionEntry && !paymentReviewEnabled"
            class="payment-execution-cta"
          >
            <div>
              <strong>实付办理</strong>
              <span>当前账号可直接为本单登记实际付款或补充电子回单。</span>
            </div>
            <t-button
              theme="primary"
              @click="goToRegisteredExecutionSection"
            >
              前往实付登记
            </t-button>
          </div>
          <div
            v-if="showVoidPaymentRemainingCta"
            class="payment-execution-cta"
          >
            <div>
              <strong>{{ paymentPaidCentsForVoid === 0n ? '作废未付申请单' : '作废剩余未付金额' }}</strong>
              <span>
                {{
                  canVoidPaymentRemaining
                    ? `如实际付款少于批准金额或本单不再付款，可直接作废剩余未付金额 ${formatCents(paymentRemainingCentsForVoid.toString())}。`
                    : (voidPaymentRemainingDisabledReason || '当前申请单暂不可作废剩余未付金额。')
                }}
              </span>
            </div>
            <JgActionButton
              theme="danger"
              variant="outline"
              :disabled="!canVoidPaymentRemaining || voidPaymentRemainingLoading"
              :disabled-reason="!canVoidPaymentRemaining ? voidPaymentRemainingDisabledReason : ''"
              @click="openVoidPaymentRemainingDialog"
            >
              {{ paymentPaidCentsForVoid === 0n ? '作废待付单' : '作废剩余未付' }}
            </JgActionButton>
          </div>
          <JgVoidRemainingPaymentDialog
            v-if="paymentDetail"
            v-model:visible="voidPaymentRemainingVisible"
            :loading="voidPaymentRemainingLoading"
            :code="paymentDetail.id"
            title-label="合同付款申请单"
            :approved-yuan-text="formatPaymentVoidPlainYuan(paymentApprovedCentsForVoid)"
            :paid-yuan-text="formatPaymentVoidPlainYuan(paymentPaidCentsForVoid)"
            :remaining-yuan-text="formatPaymentVoidPlainYuan(paymentRemainingCentsForVoid)"
            :is-zero-paid="paymentPaidCentsForVoid === 0n"
            :error-message="voidPaymentRemainingError"
            @confirm="confirmVoidPaymentRemaining"
          />

          <div
            v-if="hasSecondaryActionGrid"
            class="action-grid"
          >
            <div
              v-if="!isAffiliatePayment && !registeredExecutionCapability?.supportedDomain && isPaymentActionEnabled('record_execution')"
              class="action-group"
            >
              <div class="action-title">
                <strong>出纳实付</strong>
                <span>凭证与密码缺一不可</span>
              </div>
              <div class="action-fields">
                <div class="action-field">
                  <span>实付金额<span class="jg-required-mark" aria-hidden="true">*</span></span>
                  <JgMoneyInput
                    v-model="paymentActionForm.executionAmountYuan"
                    unit="yuan"
                    aria-label="实付金额"
                    required
                  />
                </div>
                <label class="action-field">
                  <span>付款时间 <b aria-hidden="true">*</b></span>
                  <t-date-picker
                    v-model="paymentActionForm.paidAt"
                    enable-time-picker
                    need-confirm
                    format="YYYY-MM-DD HH:mm"
                    value-type="YYYY-MM-DD HH:mm:ss"
                  />
                </label>
                <div class="action-field action-field--wide">
                  <span>付款凭证 <b aria-hidden="true">*</b></span>
                  <t-upload
                    v-model="paymentVoucherFiles"
                    theme="file-input"
                    :auto-upload="false"
                    :max="1"
                    :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                    :size-limit="coreArchiveUploadSizeLimit"
                    :disabled="actionBusy === 'execution'"
                    placeholder="选择付款凭证文件"
                    @change="handlePaymentVoucherChange"
                  />
                  <JgImageCompressToggle
                    :disabled="actionBusy === 'execution'"
                    :feedback="paymentVoucherCompressionFeedback"
                  />
                  <JgInlineFileGallery
                    v-if="paymentVoucherPreviewItems.length"
                    :items="paymentVoucherPreviewItems"
                    :busy="actionBusy === 'execution'"
                  />
                  <small>{{ paymentVoucherFileSummary }}</small>
                </div>
              </div>
              <DirectorProxyPaymentField
                v-model="paymentActionForm.directorProxyReason"
                :visible="isLegacyExecutionDirectorProxy"
                :disabled="actionBusy === 'execution'"
              />
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('record_execution')"
                  :variant="buttonVariant('record_execution')"
                  :loading="actionBusy === 'execution'"
                  @click="requestExecution"
                >
                  {{ legacyExecutionSubmitLabel }}
                </t-button>
              </div>
            </div>

            <div
              v-if="isPaymentActionEnabled('archive_pdf')"
              class="action-group"
            >
              <div class="action-title">
                <strong>入账凭证</strong>
                <span>上传或生成财务入账凭证</span>
              </div>
              <div class="action-field">
                <span>财务入账凭证 PDF</span>
                <t-upload
                  v-model="paymentPdfArchiveFiles"
                  theme="file-input"
                  :auto-upload="false"
                  :max="1"
                  :accept="PDF_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :size-limit="pdfArchiveUploadSizeLimit"
                  :disabled="actionBusy === 'pdfArchive'"
                  placeholder="选择财务入账凭证 PDF"
                />
                <small>{{ paymentPdfArchiveFileSummary }}</small>
              </div>
              <div class="action-buttons">
                <t-button
                  :theme="buttonTheme('archive_pdf')"
                  :variant="buttonVariant('archive_pdf')"
                  :loading="actionBusy === 'pdfArchive'"
                  @click="requestPdfArchive"
                >
                  登记入账凭证
                </t-button>
                <t-button
                  variant="outline"
                  :loading="actionBusy === 'pdfGenerate'"
                  @click="requestGeneratedPdfArchive"
                >
                  生成入账凭证
                </t-button>
              </div>
            </div>

            <div
              v-if="showPaymentAssistanceActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>审批办理操作</strong>
              </div>
              <label
                v-if="isPaymentActionEnabled('transfer_approval') || isPaymentActionEnabled('delegate_approval')"
                class="action-field"
              >
                <span>目标处理人</span>
                <t-select
                  v-model="paymentActionForm.assignmentUserId"
                  :options="assignmentUserOptions"
                  :loading="assignmentUsersLoading"
                  placeholder="请选择"
                  @focus="ensureAssignmentUsersLoaded"
                  @popup-visible-change="handleAssignmentUsersPopup"
                />
              </label>
              <template v-if="paymentDetail.delegationApprovalContext && isPaymentActionEnabled('delegate_approval')">
                <label class="action-field">
                  <span>委托岗位</span>
                  <t-select
                    v-model="paymentActionForm.delegationNodeIndex"
                    :options="paymentDetail.delegationApprovalContext.duties.map(duty => ({ label: duty.name, value: duty.index }))"
                    placeholder="请选择岗位"
                  />
                </label>
                <label class="action-field">
                  <span>委托截止时间（北京时间）</span>
                  <t-date-picker
                    v-model="paymentActionForm.delegationEndsAt"
                    enable-time-picker
                    need-confirm
                    format="YYYY-MM-DD HH:mm"
                    value-type="YYYY-MM-DD HH:mm:ss"
                  />
                </label>
              </template>
              <div class="action-buttons">
                <t-button
                  v-if="isPaymentActionEnabled('withdraw_approval')"
                  variant="outline"
                  :loading="actionBusy === 'withdrawApproval'"
                  @click="requestPaymentWithdrawal"
                >
                  撤回审批
                </t-button>
                <t-button
                  v-if="isPaymentActionEnabled('transfer_approval')"
                  variant="outline"
                  :loading="actionBusy === 'transferApproval'"
                  @click="requestPaymentAssignment('transfer')"
                >
                  转审
                </t-button>
                <t-button
                  v-if="isPaymentActionEnabled('delegate_approval')"
                  variant="outline"
                  :loading="actionBusy === 'delegateApproval'"
                  @click="requestPaymentAssignment('delegate')"
                >
                  委托
                </t-button>
              </div>
            </div>
          </div>
        </section>
      </template>

      <section
        v-else-if="activeTab === 'execution'"
        class="tab-content"
        aria-label="实付与关联记录"
      >
        <section
          v-if="routePaymentId() && canUseRegisteredExecutionEntry"
          id="registered-payment-entry"
          aria-label="统一实付办理"
        >
          <t-alert
            v-if="registeredDetailRefreshWarning"
            theme="warning"
            :message="registeredDetailRefreshWarning"
          />
          <RegisteredPaymentExecutionPanel
            :key="`${routePaymentId()}:${registeredPanelRefreshKey}`"
            :payment-reference="routePaymentId()"
            @recorded="refreshRegisteredPaymentDetail"
          />
        </section>

        <PaymentExecutionCorrectionRefundPanel
          v-if="paymentDetail?.id"
          :payment-id="paymentDetail.paymentId || paymentDetail.id"
          :payment-code="paymentDetailHeaderView.businessCode"
          :highlight-correction-id="routeHighlightCorrectionId"
          :refresh-key="`${paymentDetail.lifecycleUpdatedAt ?? ''}:${financialPanelRefreshKey}`"
          @mutated="handlePaymentFinancialMutated"
          @correction-reviewed="handlePaymentCorrectionReviewed"
        />

        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>实付与入账记录</h2>
            </div>
          </header>
          <div
            v-if="isCompact"
            class="payment-mobile-cards"
          >
            <template v-if="paymentExecutionCoverageRowsView.length">
              <JgMobileRecordCard
                v-for="row in paymentExecutionCoverageRowsView"
                :key="row.id"
                :title="row.executionCode"
                :status-label="row.coverageStatus || '—'"
                :status-tone="coverageRowTone(row.coverageStatus)"
                :amount="row.paidAmount"
                amount-label="实付金额"
                :facts="mobileCoverageFacts(row)"
              />
            </template>
            <JgResultState
              v-else
              empty-title="暂无实付或入账记录"
              empty-description="完成实际付款登记后，将在此展示实付记录与入账明细。"
            />
          </div>
          <div
            v-else
            class="jg-table-region"
          >
            <t-table
              row-key="id"
              size="small"
              table-layout="fixed"
              :columns="paymentExecutionCoverageColumns"
              :data="paymentExecutionCoverageRowsView"
              empty="暂无实付或入账记录"
            >
              <template #executionCode="{ row }">
                <span class="payment-nowrap">{{ row.executionCode }}</span>
              </template>
              <template #paidAt="{ row }">
                <span
                  class="payment-nowrap"
                  :title="row.paidAtRaw ? formatBeijingDateTime(row.paidAtRaw, { seconds: true }) : undefined"
                >
                  {{ row.paidAt }}
                </span>
              </template>
              <template #paidAmount="{ row }">
                <span class="payment-nowrap">{{ row.paidAmount }}</span>
              </template>
              <template #financeRecordedAmount="{ row }">
                <span class="payment-nowrap">{{ row.financeRecordedAmount }}</span>
              </template>
              <template #unrecordedAmount="{ row }">
                <span class="payment-nowrap">{{ row.unrecordedAmount }}</span>
              </template>
            </t-table>
          </div>
        </section>

        <section
          v-if="paymentExecutionAllocationRowsView.length"
          class="content-panel table-panel"
        >
          <header class="section-heading">
            <div>
              <h2>实付分摊台账</h2>
            </div>
          </header>
          <div
            v-if="isCompact"
            class="payment-mobile-cards"
          >
            <JgMobileRecordCard
              v-for="row in paymentExecutionAllocationRowsView"
              :key="row.id"
              :title="row.executionCode"
              :code="row.settlementNo && row.settlementNo !== '-' ? `结算 ${row.settlementNo}` : undefined"
              :status-label="row.allocationType || '分摊'"
              status-tone="primary"
              :amount="row.amount"
              amount-label="分摊金额"
              :facts="mobileAllocationFacts(row)"
            />
          </div>
          <div
            v-else
            class="jg-table-region"
          >
            <t-table
              row-key="id"
              size="small"
              table-layout="fixed"
              :columns="paymentExecutionAllocationColumns"
              :data="paymentExecutionAllocationRowsView"
              empty="暂无实付分摊数据"
            />
          </div>
        </section>

        <section
          class="content-panel"
          aria-label="关联单据与审计"
        >
          <header class="section-heading">
            <div>
              <h2>关联业务单据</h2>
            </div>
          </header>
          <div class="chain-links">
            <JgBusinessRecordLink
              v-for="link in paymentDetailChainLinksView"
              :key="link.to"
              :to="link.to"
              :label="link.label"
              :new-tab="true"
            />
            <JgResultState
              v-if="!paymentDetailChainLinksView.length"
              empty-title="暂无关联记录"
              empty-description="当前付款暂无可跳转的关联业务单据。"
            />
          </div>
        </section>
      </section>
    </template>

    <t-dialog
      v-model:visible="remainderConfirmationVisible"
      attach="body"
      header="确认撤回原申请余款"
      :confirm-btn="{ content: '确认提交', loading: actionBusy === 'remainderWithdrawal' }"
      @confirm="submitRemainderWithdrawal"
    >
      <p>系统会停止原申请的余款登记，并保留原审批和实付记录。</p>
      <p v-if="preparedRemainderWithdrawal">调整后的待付金额为 {{ preparedRemainderWithdrawal.amountYuan }} 元。</p>
    </t-dialog>

    <SensitiveActionDialog
      v-if="paymentExecutionActionEnabled() && sensitiveAction.kind === 'execution'"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :require-password="sensitiveAction.requirePassword"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="actionBusy === 'execution'"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmPaymentExecution"
      @cancel="cancelPaymentExecution"
    />
    <SensitiveActionDialog
      v-if="sensitiveAction.kind !== 'execution'"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :require-password="sensitiveAction.requirePassword"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="Boolean(actionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="executeSensitiveAction"
      @cancel="sensitiveAction.error = ''; sensitiveAction.errorCode = null"
    />
    <ApprovalProgressPanel
      :business-type="paymentProgressBusinessType"
      :business-id="paymentProgressBusinessId"
      presentation="diagram"
      :refresh-key="`${paymentProgressBusinessType}:${paymentProgressBusinessId}:${paymentDetail?.lifecycleUpdatedAt ?? ''}:${paymentDetailHeaderView.status}:${paymentDetail?.approvalTimeline.length ?? 0}:${paymentDetail?.reviewApprovalContext?.expectedApprovalInstanceId ?? ''}:${progressRefreshCounter}`"
      @loaded="handlePaymentApprovalFlowLoaded"
    />
    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="Boolean(paymentDetail && paymentReviewEnabled)"
        :hidden-by-target="inlineApprovalInView"
        :summary-label="paymentMobileStickySummaryLabel"
        primary-label="去审批通过"
        :secondary-label="paymentApprovalCapability?.reviewApprovalContext?.canReturnForRevision ? '去退回修改' : '去填写驳回'"
        :secondary-theme="paymentApprovalCapability?.reviewApprovalContext?.canReturnForRevision ? 'default' : 'danger'"
        :show-secondary="Boolean(!parallelPaymentReview || paymentApprovalCapability?.reviewApprovalContext?.canReturnForRevision)"
        :primary-loading="actionBusy === 'approval'"
        :secondary-loading="actionBusy === 'approval'"
        @primary="openMobileApprovalDecision('approve')"
        @secondary="openMobileApprovalDecision('return')"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<script setup lang="ts">
import {
  canPerform,
  chinaDateTimeInput,
  hasNavigationEntryAccess,
  PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
  requiredPastChinaDate
} from "@jiangkong/shared-domain";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import {
  useContinuousApprovalStore,
  type ContinuousApprovalCompletionContext
} from "../../stores/continuous-approval.store";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import type {
  ApprovalDecisionSheetIntent,
  JgApprovalDecisionSummary
} from "../../components/JgApprovalDecisionSheet.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgResultState from "../../components/JgResultState.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useElementInViewport } from "../../composables/useElementInViewport";
import type { UploadFile } from "tdesign-vue-next";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { apiFetch } from "../../api/api-fetch";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { resolveInlineApprovalReturnDecision } from "../../lib/approval-return-decision";
import { fetchPaymentPlanDetail } from "../../api/payment-plan.api";
import { voidPaymentRequestRemaining } from "../../api/payment-core.api";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import {
  createPrivateFileDownloadTicket,
  createPaymentExecutionRecordAttemptState,
  abandonPaymentRequest,
  delegatePaymentApproval,
  downloadApprovalForm as downloadApprovalFormRequest,
  executePaymentApprovalReviewAction,
  fetchApprovalDelegationUserOptions,
  fetchPaymentActionCapability,
  fetchPaymentDetail,
  generatePaymentPdfArchive,
  getPrivateFileDownloadTicketCapability,
  preparePaymentApprovalReviewAction,
  recordPaymentExecutionWithUpload,
  recordPaymentPdfArchive,
  reviseAndSubmitPaymentRequest,
  savePaymentRequestDraft,
  saveBlob,
  transferPaymentApproval,
  uploadPaymentPdfArchivePrivateFile,
  withdrawPaymentApproval,
  withdrawPaymentRemainder,
  type PaymentApprovalReviewActionContext,
  type PaymentApprovalReviewActionDecision,
  type PaymentExecutionRecordAttemptState,
  type PaymentLifecycleDetailReadModel,
  type PreparePaymentApprovalReviewActionResult
} from "../../api/core-flow-read.api";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import { useAuthStore } from "../../auth/auth.store";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import EvidenceFileCards from "../../components/EvidenceFileCards.vue";
import JgImageCompressToggle from "../../components/JgImageCompressToggle.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import { resolveInvoiceRequirementLabel } from "../../components/JgInvoiceSlotCard.vue";
import { smartCompressImage } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import PaymentDetailOverviewTab from "./components/PaymentDetailOverviewTab.vue";
import PaymentExecutionCorrectionRefundPanel from "./components/PaymentExecutionCorrectionRefundPanel.vue";
import RegisteredPaymentExecutionPanel from "./RegisteredPaymentExecutionPanel.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import DirectorProxyPaymentField from "../../components/DirectorProxyPaymentField.vue";
import {
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import { formatContractVersionLabel } from "../contracts/contract-labels";
import {
  CORE_ARCHIVE_UPLOAD_POLICY,
  PDF_ARCHIVE_UPLOAD_POLICY
} from "../../components/file-upload-policy.config";
import { buildFileUploadSummary } from "../../components/file-upload-summary.config";
import {
  centsTextToInputYuanText,
  formatCentsDisplay,
  yuanTextToCentsText
} from "../../lib/money";
import {
  formatRmbUppercase,
  formatRmbUppercaseFromCents,
  parseYuanToCentsBigInt
} from "../../lib/rmb-uppercase";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import type {
  PaymentExecutionAllocationRow,
  PaymentExecutionCoverageRow
} from "./payment-detail.config";
import {
  buildPaymentDetailHeader,
  paymentDetailTabs,
  paymentExecutionAllocationColumns,
  paymentExecutionCoverageColumns,
  sanitizeOpeningSettlementDisplay
} from "./payment-detail.config";

type SensitiveActionKind =
  | "approvalFormDownload"
  | "execution"
  | "pdfArchive"
  | "pdfGenerate"
  | "abandon"
  | "withdrawal"
  | "transfer"
  | "delegate"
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
  withdrawal?: { paymentId: string; expectedApprovalInstanceId?: string };
  delegation?: { paymentId: string; body: Parameters<typeof delegatePaymentApproval>[1] };
}

interface PaymentReviewConfirmationState {
  dialogGeneration: number;
  paymentId: string;
  expectedPaymentUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
  requiresSelfReviewConfirmation: boolean;
  decision?: PaymentApprovalReviewActionDecision;
  approvedAmountCents?: string;
  amountText: string;
  payeeName: string;
}

interface PaymentExecutionSelection {
  bankReceiptReference?:string;
  directorProxyReason?: string;
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  capabilityGeneration: number;
  paymentId: string;
  expectedPaymentUpdatedAt: string;
  amountCents: string;
  paidAt: string;
  idempotencyKey: string;
  file: File;
  fileName: string;
  attemptState: PaymentExecutionRecordAttemptState;
}

const auth = useAuthStore();
const route = useRoute();
const progressRefreshCounter = ref(0);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyPaymentContinuousApprovalCompleted(
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      businessType: "payment_request",
      businessId: paymentDetail.value?.paymentId || paymentDetail.value?.id || routePaymentId(),
      routeFullPath: route.fullPath,
      ...context
    },
    { userId: auth.user?.id }
  );
}

async function checkPaymentActionStolenError(
  error: unknown,
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, "付款审批操作失败")
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    businessType: "payment_request",
    businessId: paymentDetail.value?.paymentId || paymentDetail.value?.id || routePaymentId(),
    routeFullPath: route.fullPath,
    ...context
  });
}
const router = useRouter();
const isCompact = useCompactViewport();
const paymentHeaderWrapRef = ref<HTMLElement | null>(null);
const paymentHeaderInView = ref(true);
let paymentHeaderObserver: IntersectionObserver | null = null;

function teardownPaymentHeaderObserver() {
  paymentHeaderObserver?.disconnect();
  paymentHeaderObserver = null;
}

function setupPaymentHeaderObserver() {
  teardownPaymentHeaderObserver();
  const target = paymentHeaderWrapRef.value;
  if (!target || typeof IntersectionObserver === "undefined") {
    paymentHeaderInView.value = true;
    return;
  }
  paymentHeaderInView.value = true;
  paymentHeaderObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      paymentHeaderInView.value = Boolean(entry.isIntersecting);
    },
    { threshold: 0.05 }
  );
  paymentHeaderObserver.observe(target);
}

function coverageRowTone(status: string): "default" | "primary" | "warning" | "danger" | "success" {
  if (status.includes("已入账") || status.includes("已覆盖") || status.includes("完成")) return "success";
  if (status.includes("未入账") || status.includes("部分") || status.includes("待")) return "warning";
  return "default";
}

function mobileCoverageFacts(row: {
  paidAt: string;
  voucherName: string;
  financeRecordedAmount: string;
  unrecordedAmount: string;
}): JgMobileRecordFact[] {
  return [
    { key: "paidAt", label: "实付时间", value: row.paidAt || "—", mono: true },
    { key: "financeRecordedAmount", label: "已入账", value: row.financeRecordedAmount || "—", mono: true },
    { key: "unrecordedAmount", label: "未入账", value: row.unrecordedAmount || "—", mono: true },
    { key: "voucherName", label: "付款凭证", value: row.voucherName || "—", fullWidth: true }
  ];
}

function mobileAllocationFacts(row: {
  settlementNo: string;
  stageName: string;
  allocationType: string;
}): JgMobileRecordFact[] {
  return [
    { key: "settlementNo", label: "结算单", value: row.settlementNo || "—", mono: true },
    { key: "stageName", label: "付款阶段", value: row.stageName || "—" },
    { key: "allocationType", label: "分摊类型", value: row.allocationType || "—" }
  ];
}
const canOpenPaymentLedger = computed(() =>
  hasNavigationEntryAccess(
    "ledger_payment",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const canOpenPaymentWorkbench = computed(() =>
  hasNavigationEntryAccess(
    "payment_workbench",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const paymentDetailBackTarget = computed<null | { label: string; path: "/付款管理" | "/付款工作台" }>(() => {
  if (canOpenPaymentLedger.value) {
    return { label: "← 返回付款台账", path: "/付款管理" };
  }
  if (canOpenPaymentWorkbench.value) {
    return { label: "← 返回付款工作台", path: "/付款工作台" };
  }
  return null;
});
const openedFromPaymentLedger = computed(() => {
  const state = window.history.state;
  return state?.paymentLedgerOrigin === routePaymentId() &&
    typeof state.back === "string" && state.back.split("?")[0] === "/付款管理";
});
function goBackToPaymentLedger() {
  if (openedFromPaymentLedger.value && canOpenPaymentLedger.value) {
    router.back();
    return;
  }
  const target = paymentDetailBackTarget.value;
  if (!target) return;
  void router.push(target.path);
}
const currentPaymentRouteId = computed(routePaymentId);
const paymentDetail = ref<PaymentLifecycleDetailReadModel | null>(null);
watch(
  [paymentHeaderWrapRef, () => route.params.paymentId, () => paymentDetail.value?.id],
  setupPaymentHeaderObserver,
  { flush: "post" }
);
const paymentApprovalCapability =
  ref<PaymentLifecycleDetailReadModel | null>(null);
let paymentApprovalCapabilityGeneration = 0;
const detailLoading = ref(false);
const paymentDetailLoadError = ref("");
const props = defineProps<{ initialRecordTab?: "execution" }>();
const routeHighlightCorrectionId = computed(() =>
  typeof route.query?.correctionId === "string" ? route.query.correctionId.trim() : ""
);
const financialPanelRefreshKey = ref(0);
const registeredPanelRefreshKey = ref(0);
function isExecutionRouteQuery(tab: unknown, openPayment: unknown, correctionId: unknown) {
  return (
    tab === "execution" ||
    tab === "related" ||
    tab === "audit" ||
    openPayment === "1" ||
    (typeof correctionId === "string" && Boolean(correctionId.trim()))
  );
}

const selectedTab = ref<string | null>(
  props.initialRecordTab ??
    (isExecutionRouteQuery(route.query?.tab, route.query?.openPayment, route.query?.correctionId)
      ? "execution"
      : null)
);
const activeTab = computed({
  get: () => selectedTab.value ?? "overview",
  set: (value: string) => { selectedTab.value = value; }
});
watch(
  [() => route.query?.tab, () => route.query?.correctionId],
  ([tab, correctionId]) => {
    if (isExecutionRouteQuery(tab, undefined, correctionId)) {
      selectedTab.value = "execution";
    }
  }
);
watch(
  [() => route.query?.openPayment, () => paymentDetail.value?.id],
  ([openFlag, loadedId]) => {
    if (openFlag !== "1" || !loadedId) return;
    selectedTab.value = "execution";
    void nextTick(() => {
      document.getElementById("registered-payment-entry")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  },
  { immediate: true, flush: "post" }
);
const visiblePaymentDetailTabs = computed(() => paymentDetailTabs);
const assignmentUsers = ref<Array<{ id: string; name: string }>>([]);
const assignmentUsersLoading = ref(false);
let assignmentUsersLoaded = false;

async function ensureAssignmentUsersLoaded() {
  if (assignmentUsersLoaded || assignmentUsersLoading.value) return;
  assignmentUsersLoading.value = true;
  try {
    assignmentUsers.value = await fetchApprovalDelegationUserOptions();
    assignmentUsersLoaded = true;
  } catch {
    // Allow retry next time the selector opens after a transient failure.
  } finally {
    assignmentUsersLoading.value = false;
  }
}

function handleAssignmentUsersPopup(visible: boolean) {
  if (visible) void ensureAssignmentUsersLoaded();
}
const actionBusy = ref("");
const headerApprovalDocAvailable = ref(false);
const actionMessage = ref("");
const registeredDetailRefreshWarning = ref("");
const actionMessageTone = ref<"success" | "danger">("success");
const paymentVoucherFiles = ref<UploadFile[]>([]);
const paymentVoucherOriginalFile = ref<File | null>(null);
const paymentVoucherCompressionFeedback = ref("");
let paymentVoucherCompressionToken = 0;
const paymentPdfArchiveFiles = ref<UploadFile[]>([]);
let paymentDetailRequestId = 0;
let paymentDetailRouteGeneration = 0;
let paymentDetailEpoch = 0;
let paymentReviewDialogGeneration = 0;
let paymentReviewOperationSequence = 0;
let paymentReviewBusyOwnerId = 0;
let paymentReviewComponentActive = true;
const paymentReviewOwnerScope = globalThis.crypto.randomUUID();
const paymentReviewInlineError = ref("");
const paymentReviewInlineErrorCode = ref<string | null>(null);
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
let lastSyncedApprovalFlowKey = "";
let paymentExecutionDialogGeneration = 0;
let paymentExecutionOperationSequence = 0;
let paymentExecutionBusyOwnerId = 0;
let paymentExecutionComponentActive = true;
let paymentExecutionDialogReady = false;
let paymentExecutionSelection:
  | Readonly<PaymentExecutionSelection>
  | null = null;
let paymentExecutionOperationPromise:
  | Promise<unknown>
  | null = null;
const paymentExecutionOwnerScope =
  globalThis.crypto.randomUUID();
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
const lastActionErrorCode = ref<string | null>(null);
const paymentReviewConfirmation =
  reactive<PaymentReviewConfirmationState>({
    dialogGeneration: -1,
    paymentId: "",
    expectedPaymentUpdatedAt: "",
    expectedApprovalInstanceId: "",
    expectedNodeIndex: -1,
    expectedApprovalUpdatedAt: "",
    requiresSelfReviewConfirmation: false,
    amountText: "",
    payeeName: ""
  });
const editingApprovedAmount = ref(false);
const inlineApprovalPanelRef = ref<{
  reset: () => void;
  openDecisionSheet: (intent?: ApprovalDecisionSheetIntent) => void;
  completeDecision: (outcome?: InlineApprovalDecisionOutcome) => void;
} | null>(null);
const paymentActionForm = reactive({
  bankReceiptReference:"",
  directorProxyReason: "",
  approvedAmountYuan: "",
  approvalComment: "",
  selfReviewReason: "",
  selfReviewPassword: "",
  executionAmountYuan: "",
  paidAt: toDatetimePickerValue(new Date()),
  assignmentUserId: "",
  delegationNodeIndex: undefined as number | undefined,
  delegationEndsAt: "",
  downloadFileId: ""
});
const remainderForm = reactive({ amountYuan: "", code: "", reason: "" });
const remainderConfirmationVisible = ref(false);
const preparedRemainderWithdrawal = ref<{
  paymentId: string;
  amountYuan: string;
  input: Parameters<typeof withdrawPaymentRemainder>[1];
} | null>(null);
const paymentRevisionForm = reactive({ amountYuan: "", paymentMatter: "", amountCalculationExplanation: "" });

const paymentEffectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const isLegacyExecutionDirectorProxy = computed(() =>
  requiresDirectorProxyReason("company", paymentEffectiveRoles.value)
);
const legacyExecutionSubmitLabel = computed(() =>
  resolvePaymentSubmitLabel("确认登记实付", isLegacyExecutionDirectorProxy.value)
);

const paymentDetailMetaView = computed(() => paymentDetail.value?.meta ?? []);
const paymentBaseInfoView = computed(() => paymentDetail.value?.baseInfo ?? []);
const paymentOverviewMetaView = computed(() => paymentDetailMetaView.value
  .filter((item) =>
    !["责任部门", "下一步动作", "付款条款版本"].includes(item.label) &&
    !(["审批状态", "实付状态"].includes(item.label) && item.value === paymentDetailHeaderView.value.status)
  )
  .map((item) => item.label === "关联合同版本"
    ? { ...item, label: "依据合同", value: formatContractVersionLabel(item.value) }
    : item
  )
);
const paymentBaseInfoUniqueView = computed(() => paymentBaseInfoView.value.filter((item) =>
  !["付款编号", "申请金额"].includes(item.label)
));
const paymentRequestedAmountView = computed(() =>
  paymentBaseInfoView.value.find((item) => item.label === "申请金额")?.value ?? "-"
);
const paymentRequestedAmountInput = computed(() => {
  const value = paymentRequestedAmountView.value.replace(/[¥￥,]/gu, "").trim();
  return /^\d+(?:\.\d{1,2})?$/u.test(value) ? value : "";
});
const paymentReviewPayeeView = computed(() =>
  paymentDetail.value?.payeeName?.trim() ||
  paymentBaseInfoView.value.find((item) => ["下游收款单位", "收款方", "收款方名称", "收款单位"].includes(item.label))?.value ||
  "未登记"
);
const paymentApplicantNameView = computed(() => {
  const fromDetail = paymentDetail.value?.applicantName?.trim();
  if (fromDetail) return fromDetail;
  const flow = latestApprovalFlow.value;
  const fromFlow = flow?.applicantName?.trim() || flow?.handlerName?.trim() || flow?.applicant?.name?.trim();
  if (fromFlow) return fromFlow;
  const fromBase = paymentBaseInfoView.value.find((item) => ["申请人", "经办人"].includes(item.label))?.value?.trim();
  return fromBase || "";
});
const paymentProgressBusinessType = computed(() =>
  paymentDetail.value?.paymentPlanId ? "project_fund_plan" : "payment_request"
);
const paymentProgressBusinessId = computed(() =>
  paymentDetail.value?.paymentPlanId ||
  paymentDetail.value?.paymentId ||
  paymentDetail.value?.id ||
  ""
);
const paymentFlowPendingHandlerNames = computed(() => {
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
const paymentReviewNodeView = computed(() => {
  if (paymentFlowPendingHandlerNames.value.length) {
    return paymentFlowPendingHandlerNames.value.join("、");
  }
  return paymentDetailHeaderView.value.currentNode;
});
const paymentExecutionStepsView = computed(() => paymentDetail.value?.executionSteps ?? []);
const paymentDetailHeaderView = computed(() => {
  const routeCode = String(route.params.paymentId ?? "").trim() || "-";
  if (!paymentDetail.value) {
    return {
      businessCode: routeCode,
      title: paymentDetailLoadError.value ? "付款详情暂不可用" : "正在加载付款详情",
      status: paymentDetailLoadError.value ? "读取失败" : "加载中",
      statusTone: paymentDetailLoadError.value ? "danger" as const : "default" as const,
      owner: "-",
      currentNode: "-",
      nextStep: "-"
    };
  }
  const businessCode = paymentBaseInfoView.value.find((item) => item.label === "付款编号")?.value
    ?? paymentDetail.value.id
    ?? routeCode;
  return buildPaymentDetailHeader(
    businessCode,
    paymentDetail.value.title,
    paymentDetailMetaView.value,
    paymentExecutionStepsView.value.map((step) => ({
      ...step,
      owner: step.owner ?? "-"
    })),
    {
      applicantName: paymentApplicantNameView.value || null,
      currentHandlerNames: paymentFlowPendingHandlerNames.value,
      currentNodeName: latestApprovalFlow.value?.currentNodeName ?? null,
      contractName: paymentDetail.value.contractName ?? null
    }
  );
});

function findPaymentBaseInfoValue(labels: readonly string[]): string {
  for (const label of labels) {
    const match = paymentBaseInfoView.value.find((item) => item.label === label);
    if (match?.value?.trim() && match.value.trim() !== "-") {
      return match.value.trim();
    }
  }
  return "";
}

const paymentHeaderEyebrowItems = computed<string[]>(() => {
  const detail = paymentDetail.value;
  if (!detail) return [];
  const items: string[] = [];
  const projectName =
    detail.projectName?.trim() || findPaymentBaseInfoValue(["所属项目", "项目名称", "项目"]);
  if (projectName) items.push(projectName);
  const contractCode = detail.contractCode?.trim();
  if (contractCode) items.push(`合同 ${contractCode}`);
  if (detail.paymentPlanCode?.trim()) {
    items.push(`资金计划 ${detail.paymentPlanCode.trim()}`);
  } else if (isAffiliatePayment.value) {
    items.push("施工企业直接付款");
  }
  return items;
});

const paymentHeaderPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const detail = paymentDetail.value;
  if (!detail) return [];
  const facts: JgDetailHeaderPartyFact[] = [];
  const payerName =
    detail.payerCompanyName?.trim() ||
    findPaymentBaseInfoValue(["施工企业（签约甲方）", "付款主体", "我方付款主体", "甲方"]);
  if (payerName) {
    facts.push({
      label: isAffiliatePayment.value ? "付款主体（施工企业）" : "甲方（付款单位）",
      value: payerName
    });
  }
  const payeeName =
    detail.payeeName?.trim() ||
    findPaymentBaseInfoValue(["下游收款单位", "收款方", "收款方名称", "收款单位", "乙方"]);
  if (payeeName) {
    facts.push({ label: "乙方（收款方）", value: payeeName });
  }
  const handlerName = paymentApplicantNameView.value || paymentDetailHeaderView.value.owner;
  if (handlerName && handlerName !== "-") {
    facts.push({ label: "经办人", value: handlerName });
  }
  const currentNode = paymentDetailHeaderView.value.currentNode;
  if (
    currentNode &&
    currentNode !== "-" &&
    currentNode !== paymentDetailHeaderView.value.status &&
    currentNode !== paymentDetailHeaderView.value.nextStep
  ) {
    facts.push({ label: "当前待办人", value: currentNode });
  }
  return facts;
});

const paymentHeaderKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const detail = paymentDetail.value;
  if (!detail) return [];
  const items: JgDetailHeaderKpiItem[] = [];
  const requestedRaw = paymentRequestedAmountView.value;
  const requestedCents = paymentRequestedAmountInput.value
    ? parseYuanToCentsBigInt(paymentRequestedAmountInput.value)
    : null;
  const rmbUpper =
    requestedCents !== null
      ? formatRmbUppercaseFromCents(requestedCents)
      : paymentRequestedAmountInput.value
        ? formatRmbUppercase(paymentRequestedAmountInput.value)
        : null;

  if (requestedRaw && requestedRaw !== "-") {
    items.push({
      label: "本次申请金额",
      ...(requestedCents !== null ? { cents: requestedCents.toString() } : { value: requestedRaw }),
      ...(rmbUpper ? { subtitle: `人民币大写：${rmbUpper}` } : {}),
      isHero: true
    });
  }

  const approvedAmountRaw = findPaymentBaseInfoValue(["批准金额"]);
  const approvedCents = approvedAmountRaw ? parseYuanToCentsBigInt(approvedAmountRaw) : null;
  if (approvedAmountRaw && approvedAmountRaw !== requestedRaw) {
    items.push({
      label: "批准金额",
      ...(approvedCents !== null ? { cents: approvedCents.toString() } : { value: approvedAmountRaw })
    });
  }

  const paidCentsStr =
    detail.paidAmountCents !== undefined && detail.paidAmountCents !== null
      ? String(detail.paidAmountCents).trim()
      : "";
  const paidAmountFallback = findPaymentBaseInfoValue(["本笔已付金额", "已付金额"]);
  if (paidCentsStr && /^-?\d+$/u.test(paidCentsStr)) {
    const paidBigInt = BigInt(paidCentsStr);
    items.push({
      label: "已实付",
      cents: paidCentsStr,
      tone: paidBigInt > 0n ? "inflow" : "neutral"
    });
  } else if (paidAmountFallback) {
    items.push({
      label: "已实付",
      value: paidAmountFallback
    });
  }

  const remainderCentsStr = detail.remainderWithdrawalContext?.remainingAmountCents;
  const hasWithdrawnRemainder = Boolean(findPaymentBaseInfoValue(["已撤回余款"]));
  const isEndedWithoutPayment = /^(?:已作废|已放弃|已驳回|已退回)/u.test(
    paymentDetailHeaderView.value.status.trim()
  );
  if (remainderCentsStr && /^-?\d+$/u.test(remainderCentsStr)) {
    items.push({
      label: "待付余额",
      cents: remainderCentsStr
    });
  } else if (
    !hasWithdrawnRemainder &&
    !isEndedWithoutPayment &&
    paidCentsStr &&
    /^-?\d+$/u.test(paidCentsStr)
  ) {
    const payableCents = approvedCents ?? requestedCents;
    if (payableCents !== null) {
      const paidBigInt = BigInt(paidCentsStr);
      const remainingBigInt = payableCents > paidBigInt ? payableCents - paidBigInt : 0n;
      items.push({
        label: "待付余额",
        cents: remainingBigInt.toString()
      });
    }
  }

  const nextStep = paymentDetailHeaderView.value.nextStep;
  if (!isCompact.value && nextStep && nextStep !== "-" && nextStep !== paymentDetailHeaderView.value.status) {
    items.push({
      label: "下一步",
      value: nextStep
    });
  }

  return items;
});

type PaymentMobileSignalTone = "success" | "warning" | "danger" | "default";

const paymentMobileSummarySignals = computed<
  Array<{ key: string; label: string; tone: PaymentMobileSignalTone }>
>(() => {
  const detail = paymentDetail.value;
  if (!detail) return [];
  const signals: Array<{ key: string; label: string; tone: PaymentMobileSignalTone }> = [];

  if (detail.advanceWarning?.exceedsThreshold) {
    signals.push({
      key: "risk",
      label: detail.advanceWarning.label?.trim() || "预付超 30% 提醒",
      tone: "danger"
    });
  } else if (detail.advanceWarning?.unlimitedContractTotal) {
    signals.push({
      key: "risk",
      label: detail.advanceWarning.label?.trim() || "无固定总价合同",
      tone: "warning"
    });
  } else if ((detail.blockedReasons?.length ?? 0) > 0) {
    signals.push({
      key: "risk",
      label: "存在办理提醒",
      tone: "warning"
    });
  } else {
    signals.push({
      key: "risk",
      label: "风控正常",
      tone: "success"
    });
  }

  const attachmentCount = paymentEvidenceFilesView.value.length;
  signals.push({
    key: "attachments",
    label: `附件 ${attachmentCount} 份`,
    tone: attachmentCount > 0 ? "default" : "warning"
  });

  const agreementText = paymentBaseInfoView.value
    .filter((item) => item.label.includes("付款约定"))
    .map((item) => item.value)
    .join("；");
  const rawInvoiceRequirement = findPaymentBaseInfoValue(["发票要求"]);
  const resolvedInvoice = resolveInvoiceRequirementLabel(rawInvoiceRequirement, agreementText);
  const hasInvoiceFile = paymentEvidenceFilesView.value.some(
    (file) => /发票/u.test(file.purpose || "") || /发票/u.test(file.fileName || "")
  );
  const hasRecordedInvoiceInfo = Boolean(
    findPaymentBaseInfoValue(["发票辅助信息", "发票号码", "发票号"]) ||
      /(?:发票号|专票|普票|增值税(?:专用|普通)发票)/u.test(detail.amountCalculationExplanation ?? "")
  );

  if (resolvedInvoice.hasConflict) {
    signals.push({ key: "invoice", label: "发票口径待核对", tone: "warning" });
  } else if (hasInvoiceFile || hasRecordedInvoiceInfo) {
    signals.push({ key: "invoice", label: "含发票", tone: "success" });
  } else if (resolvedInvoice.label === "不要求发票") {
    signals.push({ key: "invoice", label: "不要求发票", tone: "default" });
  } else {
    signals.push({
      key: "invoice",
      label: "未录发票",
      tone: resolvedInvoice.label === "需提供发票" ? "warning" : "default"
    });
  }

  return signals;
});

const paymentMobileStickySummaryLabel = computed(() => {
  if (!paymentDetail.value || paymentHeaderInView.value) return "";
  return `付款审批 · ${paymentRequestedAmountView.value}`;
});

const paymentApprovalDecisionSummary = computed<JgApprovalDecisionSummary>(() => {
  const detail = paymentDetail.value;
  let amountText = paymentRequestedAmountView.value;
  let amountCents: string | null = paymentRequestedAmountInput.value
    ? (parseYuanToCentsBigInt(paymentRequestedAmountInput.value)?.toString() ?? null)
    : null;
  if (canAdjustApprovedAmount.value && paymentActionForm.approvedAmountYuan.trim()) {
    try {
      const adjusted = optionalYuanAmount(paymentActionForm.approvedAmountYuan, "审批金额");
      if (adjusted) {
        amountCents = adjusted;
        amountText = formatCents(adjusted);
      }
    } catch {
      // invalid adjusted amount is validated on confirm
    }
  }
  const payerName =
    detail?.payerCompanyName?.trim() ||
    findPaymentBaseInfoValue(["施工企业（签约甲方）", "付款主体", "我方付款主体", "甲方"]);
  const payerLabel = isAffiliatePayment.value ? "付款方（施工企业）" : "付款方 / 付款单位";
  const payeeName =
    detail?.payeeAccountName?.trim() ||
    detail?.payeeName?.trim() ||
    paymentReviewPayeeView.value;
  const payeeBankAccount =
    detail?.payeeBankAccount?.trim() ||
    findPaymentBaseInfoValue(["收款银行账号", "银行账号", "收款账号"]);

  return {
    title: paymentDetailHeaderView.value.title,
    payerName,
    payerLabel,
    payeeName,
    payeeBankAccount,
    amountText,
    amountCents,
    amountLabel: "本次审批金额"
  };
});
usePageTitle(
  () =>
    paymentDetail.value
      ? buildRecordPageTitle({
          code: paymentDetailHeaderView.value.businessCode,
          name: paymentDetailHeaderView.value.title,
          fallback: "付款详情"
        })
      : "付款详情",
  { fallback: "付款详情" }
);
const registeredExecutionCapability = computed(() => paymentDetail.value?.registeredExecutionCapability);
const canUseRegisteredExecutionEntry = computed(() =>
  Boolean(
    registeredExecutionCapability.value?.supportedDomain &&
    registeredExecutionCapability.value.allowedActor
  )
);
const paymentExecutionAllocationRowsView = computed<PaymentExecutionAllocationRow[]>(() =>
  (paymentDetail.value?.executionAllocations ?? []).map((allocation) => ({
    id: allocation.id,
    executionCode: allocation.executionCode,
    settlementNo: sanitizeOpeningSettlementDisplay(allocation.settlementNo, paymentDetail.value?.contractCode) || "-",
    stageName: allocation.stageName,
    allocationType: allocation.allocationType,
    amount: formatCents(allocation.amountCents)
  }))
);
const paymentExecutionCoverageRowsView = computed<
  Array<PaymentExecutionCoverageRow & { paidAtRaw: string }>
>(() =>
  (paymentDetail.value?.executionCoverages ?? []).map((row) => ({
    ...row,
    paidAtRaw: row.paidAt,
    paidAt: formatBeijingDate(row.paidAt)
  }))
);
const paymentDetailChainLinksView = computed(() =>
  (paymentDetail.value?.chainLinks ?? [])
    .filter((link) => !link.to.includes("/HT-OPEN-"))
    .map((link) => ({
      ...link,
      label: sanitizeOpeningSettlementDisplay(link.label, paymentDetail.value?.contractCode) || link.label
    }))
);
const paymentContractLinkRoute = computed(() => {
  const detail = paymentDetail.value;
  const fromChain = paymentDetailChainLinksView.value.find(
    (link) =>
      link.to.startsWith("/contracts/") ||
      link.to.startsWith("/合同管理/") ||
      link.to.startsWith("/合同工作台/表外对上/")
  );
  if (fromChain) return fromChain.to;
  if (detail?.contractId) {
    return `/合同管理/${encodeURIComponent(detail.contractId)}`;
  }
  return null;
});
const isAffiliatePayment = computed(() => {
  const explicitFlag =
    paymentApprovalCapability.value?.isAffiliateDirectPayment ??
    paymentDetail.value?.isAffiliateDirectPayment;
  if (typeof explicitFlag === "boolean") {
    return explicitFlag;
  }
  const modeItem = paymentBaseInfoView.value.find((item) => item.label === "付款执行方式");
  return Boolean(modeItem?.value.includes("施工企业直接付款需求"));
});
const affiliateRecordPaymentChainLink = computed(() =>
  paymentDetailChainLinksView.value.find((link) => link.to.includes("affiliatePaymentRequestId=")) ?? null
);
const affiliatePaymentExecutionNotice = computed(() => {
  if (!isAffiliatePayment.value) return "";
  return affiliateRecordPaymentChainLink.value
    ? "审批已通过，不进入我方出纳付款队列。请由项目财务点击右侧按钮前往项目工作台登记施工企业实际付款并关联本单。"
    : "本单属于表外合同施工企业付款需求，由施工企业对外支付，不从我方公司银行账户出款。";
});
const paymentEvidenceFilesView = computed(() =>
  (paymentDetail.value?.evidenceFiles ?? []).map((file) => ({
    ...file,
    canDownload: Boolean(file.canDownload) && isPaymentActionEnabled("download_file"),
    businessRef: paymentDetail.value?.id ?? "当前付款"
  }))
);
const selectedPaymentVoucherFile = computed(() => selectedUploadFile(paymentVoucherFiles.value));
const paymentVoucherPreviewItems = computed<InlineFileGalleryItem[]>(() => {
  const file = selectedPaymentVoucherFile.value;
  if (!file) return [];
  return [{
    id: `local-payment-voucher-${file.name}-${file.size}`,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    localFile: file,
    uploadState: "pending",
    uploadProgressText: paymentVoucherCompressionFeedback.value || "待随实付登记上传",
    canDownload: false
  }];
});

async function applyPaymentVoucherCompression() {
  const token = ++paymentVoucherCompressionToken;
  const original = paymentVoucherOriginalFile.value;
  const currentEntry = paymentVoucherFiles.value[0];
  paymentVoucherCompressionFeedback.value = "";
  if (!original || !currentEntry) return;
  const result = await smartCompressImage(original);
  if (token !== paymentVoucherCompressionToken || paymentVoucherOriginalFile.value !== original) {
    return;
  }
  paymentVoucherCompressionFeedback.value = result.summaryText;
  const latestEntry = paymentVoucherFiles.value[0];
  if (!latestEntry) return;
  paymentVoucherFiles.value = [
    {
      ...latestEntry,
      name: result.file.name,
      size: result.file.size,
      type: result.file.type,
      raw: result.file
    }
  ];
}

async function handlePaymentVoucherChange(files: UploadFile[]) {
  paymentVoucherCompressionToken += 1;
  paymentVoucherCompressionFeedback.value = "";
  const first = files[0];
  const raw = first?.raw;
  if (!(raw instanceof File)) {
    paymentVoucherOriginalFile.value = null;
    return;
  }
  paymentVoucherOriginalFile.value = raw;
  await applyPaymentVoucherCompression();
}
const selectedPaymentPdfArchiveFile = computed(() => selectedUploadFile(paymentPdfArchiveFiles.value));
const coreArchiveUploadSizeLimit = {
  size: CORE_ARCHIVE_UPLOAD_POLICY.limitBytes,
  unit: "B" as const,
  message: `文件大小不能超过 ${CORE_ARCHIVE_UPLOAD_POLICY.limitText.replace("不超过 ", "")}`
};
const pdfArchiveUploadSizeLimit = {
  size: PDF_ARCHIVE_UPLOAD_POLICY.limitBytes,
  unit: "B" as const,
  message: `文件大小不能超过 ${PDF_ARCHIVE_UPLOAD_POLICY.limitText.replace("不超过 ", "")}`
};
const paymentVoucherFileSummary = computed(() =>
  buildFileUploadSummary(
    selectedPaymentVoucherFile.value,
    actionBusy.value === "execution",
    CORE_ARCHIVE_UPLOAD_POLICY.acceptText,
    CORE_ARCHIVE_UPLOAD_POLICY.limitText
  )
);
const paymentPdfArchiveFileSummary = computed(() =>
  buildFileUploadSummary(
    selectedPaymentPdfArchiveFile.value,
    actionBusy.value === "pdfArchive",
    PDF_ARCHIVE_UPLOAD_POLICY.acceptText,
    PDF_ARCHIVE_UPLOAD_POLICY.limitText
  )
);
const paymentActionByKey = computed(
  () => new Map((paymentDetail.value?.availableActions ?? []).map((action) => [action.key, action]))
);
const paymentHeaderPrimaryAction = computed(() => {
  const primaryAction = paymentDetail.value?.primaryAction;
  if (!primaryAction) return null;
  const action = paymentActionByKey.value.get(primaryAction);
  return action?.enabled && action.key !== "abandon_application" ? action : null;
});
const paymentHeaderPrimaryActionLabel = computed(() => {
  const action = paymentHeaderPrimaryAction.value;
  if (!action || action.key === "review_approval") return undefined;
  return action.key === "record_execution"
    ? "前往实付登记"
    : action.label;
});
function paymentReviewActionEnabled(key: "review_approval") {
  return Boolean(
    paymentApprovalCapability.value?.availableActions.some(
      (action) => action.key === key && action.enabled
    )
  );
}
function paymentExecutionActionEnabled() {
  return !isAffiliatePayment.value && !registeredExecutionCapability.value?.supportedDomain && Boolean(
    paymentApprovalCapability.value?.availableActions.some(
      (action) =>
        action.key === "record_execution" && action.enabled
    )
  );
}
const paymentReviewEnabled = computed(() => {
  const coordinates = paymentApprovalCapability.value?.reviewApprovalContext;
  return (
    paymentDetail.value?.id === paymentApprovalCapability.value?.id &&
    Boolean(paymentApprovalCapability.value?.lifecycleUpdatedAt) &&
    paymentApprovalCapability.value?.lifecycleUpdatedAt ===
      coordinates?.expectedPaymentUpdatedAt &&
    Boolean(coordinates?.expectedApprovalInstanceId) &&
    Number.isInteger(coordinates?.expectedNodeIndex) &&
    (coordinates?.expectedNodeIndex ?? -1) >= 0 &&
    Boolean(coordinates?.expectedApprovalUpdatedAt) &&
    paymentReviewActionEnabled("review_approval")
  );
});
const parallelPaymentReview = computed(() => paymentApprovalCapability.value?.reviewApprovalContext?.executionMode === "parallel");
const canAdjustApprovedAmount = computed(() =>
  !parallelPaymentReview.value &&
  Boolean(
    paymentApprovalCapability.value
      ? paymentApprovalCapability.value.canAdjustApprovedAmount
      : paymentDetail.value?.canAdjustApprovedAmount
  )
);
const requiresPaymentSelfReviewConfirmation = computed(
  () =>
    paymentApprovalCapability.value?.availableActions.find(
      (action) => action.key === "review_approval" && action.enabled
    )?.requiresSelfReviewConfirmation === true
);
const showPaymentApprovalActions = computed(() => paymentReviewEnabled.value);
const paymentApprovalPanelResetKey = computed(() => {
  const ctx =
    paymentApprovalCapability.value?.reviewApprovalContext ??
    paymentDetail.value?.reviewApprovalContext;
  return [
    routePaymentId(),
    paymentDetail.value?.id ?? "",
    ctx?.expectedApprovalInstanceId ?? "",
    ctx?.expectedNodeIndex ?? "",
    ctx?.expectedApprovalUpdatedAt ?? paymentDetail.value?.lifecycleUpdatedAt ?? "",
    paymentDetail.value?.approvalTimeline.length ?? 0
  ].join(":");
});
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: () => Boolean(paymentDetail.value && paymentReviewEnabled.value && activeTab.value === "overview"),
  resetKey: () => `${routePaymentId()}:${activeTab.value}:${paymentApprovalPanelResetKey.value}`
});

function clearPaymentReviewInlineError() {
  paymentReviewInlineError.value = "";
  paymentReviewInlineErrorCode.value = null;
}

function resetPaymentInlineApprovalState(outcome?: InlineApprovalDecisionOutcome) {
  clearPaymentReviewConfirmation();
  paymentActionForm.approvalComment = "";
  paymentActionForm.selfReviewReason = "";
  paymentActionForm.selfReviewPassword = "";
  clearPaymentReviewInlineError();
  if (outcome) {
    inlineApprovalPanelRef.value?.completeDecision(outcome);
  } else {
    inlineApprovalPanelRef.value?.reset();
  }
}

function isApprovalFlowTerminal(status: string | undefined): boolean {
  return Boolean(status && status !== "in_progress" && status !== "approval_pending");
}

function handlePaymentApprovalFlowLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (!flow) return;
  const expectedBusinessId = paymentProgressBusinessId.value;
  if (!expectedBusinessId || (flow.businessId && flow.businessId !== expectedBusinessId)) return;
  if (!paymentReviewEnabled.value) return;
  if (detailLoading.value || Boolean(actionBusy.value) || paymentReviewBusyOwnerId !== 0) return;
  const expectedApprovalInstanceId =
    paymentApprovalCapability.value?.reviewApprovalContext?.expectedApprovalInstanceId ??
    paymentDetail.value?.reviewApprovalContext?.expectedApprovalInstanceId ??
    "";
  if (expectedApprovalInstanceId && flow.id && flow.id !== expectedApprovalInstanceId) return;
  if (!isApprovalFlowTerminal(flow.status) && flow.canHandle) return;
  const syncKey = `${expectedBusinessId}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.updatedAt ?? ""}:${flow.history?.length ?? 0}:${flow.canHandle ? 1 : 0}`;
  if (lastSyncedApprovalFlowKey === syncKey) return;
  lastSyncedApprovalFlowKey = syncKey;
  void reloadPaymentDetail();
}
const paymentApproveConfirmText = computed(() => {
  let amountText = paymentRequestedAmountView.value;
  if (canAdjustApprovedAmount.value && paymentActionForm.approvedAmountYuan.trim()) {
    try {
      const cents = optionalYuanAmount(paymentActionForm.approvedAmountYuan, "审批金额");
      if (cents) amountText = formatCents(cents);
    } catch {
      // invalid amount will be validated inline on confirm
    }
  }
  const payee =
    paymentReviewPayeeView.value && paymentReviewPayeeView.value !== "-"
      ? `，收款方：${paymentReviewPayeeView.value}`
      : "";
  return `确认批准付款 ${amountText}${payee}？`;
});
watch(
  [
    () => paymentActionForm.approvedAmountYuan,
    () => paymentActionForm.approvalComment,
    () => paymentActionForm.selfReviewReason,
    () => paymentActionForm.selfReviewPassword
  ],
  () => {
    clearPaymentReviewInlineError();
  }
);
const showPaymentAssistanceActions = computed(
  () =>
    isPaymentActionEnabled("withdraw_approval") ||
    isPaymentActionEnabled("transfer_approval") ||
    isPaymentActionEnabled("delegate_approval")
);
const hasSecondaryActionGrid = computed(
  () =>
    (!isAffiliatePayment.value && !registeredExecutionCapability.value?.supportedDomain && isPaymentActionEnabled("record_execution")) ||
    isPaymentActionEnabled("archive_pdf") ||
    showPaymentAssistanceActions.value
);
const hasMainScreenActions = computed(
  () =>
    showPaymentApprovalActions.value ||
    Boolean(paymentDetail.value?.revisionSubmissionContext && isPaymentActionEnabled("revise_and_submit")) ||
    isPaymentActionEnabled("abandon_application") ||
    Boolean(paymentDetail.value?.remainderWithdrawalContext && isPaymentActionEnabled("withdraw_remainder")) ||
    (canUseRegisteredExecutionEntry.value && !paymentReviewEnabled.value) ||
    showVoidPaymentRemainingCta.value ||
    hasSecondaryActionGrid.value
);
const assignmentUserOptions = computed(() =>
  assignmentUsers.value.map((user) => ({ label: user.name, value: user.id }))
);
const loadErrorState = computed<"error" | "permission">(() =>
  /无权|无权限|403|不可见/.test(paymentDetailLoadError.value) ? "permission" : "error"
);
const actionFeedbackState = computed<"success" | "error">(() =>
  actionMessageTone.value === "success" ? "success" : "error"
);

function isPaymentActionEnabled(key: string) {
  return paymentActionByKey.value.get(key)?.enabled ?? false;
}

function requestAbandonPayment() {
  if (!isPaymentActionEnabled("abandon_application") || actionBusy.value) return;
  openSensitiveAction("abandon", {
    title: "确认放弃本次付款申请？",
    description: "放弃后本申请将终结归档，不再进入审批或付款流程；原审批、附件与操作历史继续保留。",
    confirmText: "确认放弃申请",
    confirmTheme: "danger",
    requireReason: true,
    reasonLabel: "放弃原因"
  });
}

async function performAbandonPayment(rawReason: string) {
  const detail = paymentDetail.value;
  if (!detail?.lifecycleUpdatedAt) {
    throw new Error("付款申请版本信息未读取，请刷新详情后重试");
  }
  const reason = rawReason.trim();
  if (!reason) throw new Error("请填写放弃申请原因");
  return runPaymentAction("abandonApplication", () =>
    abandonPaymentRequestWithCapability(detail.id, {
      expectedUpdatedAt: detail.lifecycleUpdatedAt as string,
      reason
    })
  );
}

async function savePaymentDraft() {
  const detail = paymentDetail.value;
  const context = detail?.revisionSubmissionContext;
  if (!detail || !context || actionBusy.value || !isPaymentActionEnabled("revise_and_submit")) return;
  try {
    const requestedAmountCents = parseYuanAmount(paymentRevisionForm.amountYuan, "申请金额");
    await runPaymentAction("saveDraft", () => savePaymentDraftWithCapability(detail.id, {
      expectedUpdatedAt: context.expectedUpdatedAt,
      requestedAmountCents,
      paymentMatter: paymentRevisionForm.paymentMatter.trim() || undefined,
      amountCalculationExplanation: paymentRevisionForm.amountCalculationExplanation.trim() || undefined
    }));
  } catch (error) {
    setActionError(error, "付款申请草稿信息不完整");
  }
}

function openFullPaymentDraftEditor() {
  const detail = paymentDetail.value;
  if (!detail) return;
  void router.push({
    path: "/付款工作台",
    query: { editPaymentId: detail.id }
  });
}

async function submitPaymentRevision() {
  const detail = paymentDetail.value;
  const context = detail?.revisionSubmissionContext;
  if (!detail || !context || actionBusy.value || !isPaymentActionEnabled("revise_and_submit")) return;
  try {
    const requestedAmountCents = parseYuanAmount(paymentRevisionForm.amountYuan, "申请金额");
    await runPaymentAction("revision", () => reviseAndSubmitPaymentWithCapability(detail.id, {
      expectedUpdatedAt: context.expectedUpdatedAt,
      requestedAmountCents,
      paymentMatter: paymentRevisionForm.paymentMatter.trim() || undefined,
      amountCalculationExplanation: paymentRevisionForm.amountCalculationExplanation.trim() || undefined
    }));
  } catch (error) {
    setActionError(error, "付款申请信息不完整");
  }
}

function readRemainderWithdrawal() {
  const context = paymentDetail.value?.remainderWithdrawalContext;
  if (!context || !isPaymentActionEnabled("withdraw_remainder")) throw new Error("当前申请的余款调整权限已变化");
  if (!remainderForm.amountYuan.trim()) throw new Error("请填写调整后的待付金额");
  const requestedAmountCents = yuanTextToCentsText(remainderForm.amountYuan.trim());
  const reason = remainderForm.reason.trim();
  const code = remainderForm.code.trim();
  if (!reason) throw new Error("请填写调整原因");
  if (BigInt(requestedAmountCents) >= BigInt(context.remainingAmountCents)) throw new Error("调整后的金额须少于剩余待付金额");
  if (requestedAmountCents !== "0" && !code) throw new Error("请填写新付款单号");
  return { expectedUpdatedAt: context.expectedUpdatedAt, requestedAmountCents, code: code || undefined, reason };
}

function prepareRemainderWithdrawal() {
  try {
    if (!paymentDetail.value) return;
    preparedRemainderWithdrawal.value = {
      paymentId: paymentDetail.value.id,
      amountYuan: remainderForm.amountYuan.trim(),
      input: readRemainderWithdrawal()
    };
    remainderConfirmationVisible.value = true;
  } catch (error) {
    setActionError(error, "请核对余款调整信息");
  }
}

async function submitRemainderWithdrawal() {
  const prepared = preparedRemainderWithdrawal.value;
  if (actionBusy.value || !prepared) return;
  try {
    const { paymentId, input } = prepared;
    if (paymentDetail.value?.id !== paymentId) throw new Error("付款申请已变化，请重新核对");
    const succeeded = await runPaymentAction("remainderWithdrawal", () =>
      withdrawPaymentRemainderWithCapability(paymentId, input)
    );
    if (succeeded) {
      remainderConfirmationVisible.value = false;
      preparedRemainderWithdrawal.value = null;
      Object.assign(remainderForm, { amountYuan: "", code: "", reason: "" });
    }
  } catch (error) {
    setActionError(error, "请核对余款调整信息");
  }
}

function buttonTheme(key: string) {
  return paymentDetail.value?.primaryAction === key ? "primary" : "default";
}

function buttonVariant(key: string) {
  return paymentDetail.value?.primaryAction === key ? "base" : "outline";
}

function openChainLink(to: string) {
  openRouteInNewTab(router, to);
}

function goToRegisteredExecutionSection() {
  activeTab.value = "execution";
  void nextTick(() => {
    document.getElementById("registered-payment-entry")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function openPrimaryAction() {
  if (!paymentHeaderPrimaryAction.value) return;
  if (registeredExecutionCapability.value?.supportedDomain && paymentHeaderPrimaryAction.value.key === "record_execution") {
    goToRegisteredExecutionSection();
    return;
  }
  activeTab.value = "overview";
  requestAnimationFrame(() => {
    document.querySelector(".payment-action-section")?.scrollIntoView({ block: "start" });
  });
}

async function refreshRegisteredPaymentDetail(paymentId: string, paymentReference: string) {
  const reference = routePaymentId();
  const generation = paymentDetailRouteGeneration;
  const isCurrent = () => reference === routePaymentId() && generation === paymentDetailRouteGeneration;
  if (!reference || (reference !== paymentReference && reference !== paymentId)) return;
  registeredDetailRefreshWarning.value = "";
  try {
    const refreshed = await reloadPaymentDetail();
    if (!isCurrent()) return;
    financialPanelRefreshKey.value += 1;
    if (!refreshed) registeredDetailRefreshWarning.value = "实际付款已登记，付款详情暂未刷新，请点击刷新核对；无需重复登记。";
  } catch {
    if (isCurrent()) registeredDetailRefreshWarning.value = "实际付款已登记，付款详情暂未刷新，请点击刷新核对；无需重复登记。";
  }
}

async function handlePaymentFinancialMutated() {
  await reloadPaymentDetail();
  registeredPanelRefreshKey.value += 1;
}

async function handlePaymentCorrectionReviewed(payload: {
  decision: "confirm" | "reject";
  correctionId: string;
}) {
  await reloadPaymentDetail();
  registeredPanelRefreshKey.value += 1;
  progressRefreshCounter.value += 1;
  await notifyPaymentContinuousApprovalCompleted({
    action: `${payload.decision}_correction`,
    businessType: "payment_execution_correction",
    businessId: payload.correctionId
  });
}

async function reloadPaymentDetail() {
  const requestId = ++paymentDetailRequestId;
  const routeGeneration = paymentDetailRouteGeneration;
  const paymentId = routePaymentId();
  paymentDetailEpoch += 1;
  invalidatePaymentReviewDialog();
  invalidatePaymentExecutionDialog(true);
  paymentApprovalCapabilityGeneration += 1;
  paymentApprovalCapability.value = null;
  if (!paymentId) {
    paymentDetail.value = null;
    paymentDetailLoadError.value = canOpenPaymentLedger.value
      ? "缺少付款编号，无法定位单据。请返回付款台账重新进入。"
      : "缺少付款编号，无法定位单据。请返回重新进入。";
    detailLoading.value = false;
    return false;
  }

  detailLoading.value = true;
  try {
    paymentDetailLoadError.value = "";
    const detailRequest = fetchPaymentDetail(paymentId);
    const serverDetail = await detailRequest;
    if (
      requestId !== paymentDetailRequestId ||
      routeGeneration !== paymentDetailRouteGeneration ||
      paymentId !== routePaymentId()
    ) {
      return false;
    }
    const viewDetail = structuredClone(serverDetail);
    const downloadableEvidenceFileIds = (viewDetail.evidenceFiles ?? [])
      .filter((file) => Boolean(file.canDownload && file.fileId))
      .map((file) => file.fileId);
    paymentApprovalCapabilityGeneration += 1;
    paymentApprovalCapability.value = serverDetail;
    paymentDetail.value = viewDetail;
    const revision = viewDetail.revisionSubmissionContext;
    Object.assign(paymentRevisionForm, {
      amountYuan: revision ? centsTextToInputYuanText(revision.requestedAmountCents) : "",
      paymentMatter: revision?.paymentMatter ?? "",
      amountCalculationExplanation: revision?.amountCalculationExplanation ?? ""
    });
    registeredDetailRefreshWarning.value = "";
    if (!downloadableEvidenceFileIds.includes(paymentActionForm.downloadFileId)) {
      paymentActionForm.downloadFileId = downloadableEvidenceFileIds[0] ?? "";
    }
    return true;
  } catch (error) {
    if (
      requestId !== paymentDetailRequestId ||
      routeGeneration !== paymentDetailRouteGeneration ||
      paymentId !== routePaymentId()
    ) {
      return false;
    }
    paymentApprovalCapabilityGeneration += 1;
    paymentApprovalCapability.value = null;
    paymentDetail.value = null;
    const reason = formatUnknownApiError(error, "未知错误");
    paymentDetailLoadError.value = `未能读取付款详情：${reason}。请确认账号权限和网络状态后重试。`;
    return false;
  } finally {
    if (
      requestId === paymentDetailRequestId &&
      routeGeneration === paymentDetailRouteGeneration &&
      paymentId === routePaymentId()
    ) {
      detailLoading.value = false;
    }
  }
}

watch(
  () => route.params.paymentId,
  (next, previous) => {
    if (next === previous) return;
    clearPaymentDetailTransientState();
    void reloadPaymentDetail();
  },
  { flush: "sync" }
);

function routePaymentId() {
  const value = route.params.paymentId;
  return typeof value === "string" ? value.trim() : Array.isArray(value) ? String(value[0] ?? "").trim() : "";
}

function clearPaymentReviewConfirmation() {
  paymentReviewConfirmation.dialogGeneration = -1;
  paymentReviewConfirmation.paymentId = "";
  paymentReviewConfirmation.expectedPaymentUpdatedAt = "";
  paymentReviewConfirmation.expectedApprovalInstanceId = "";
  paymentReviewConfirmation.expectedNodeIndex = -1;
  paymentReviewConfirmation.expectedApprovalUpdatedAt = "";
  paymentReviewConfirmation.requiresSelfReviewConfirmation = false;
  paymentReviewConfirmation.decision = undefined;
  paymentReviewConfirmation.approvedAmountCents = undefined;
  paymentReviewConfirmation.amountText = "";
  paymentReviewConfirmation.payeeName = "";
}

function invalidatePaymentReviewDialog() {
  paymentReviewDialogGeneration += 1;
  clearPaymentReviewConfirmation();
  clearPaymentReviewInlineError();
}

function invalidatePaymentExecutionDialog(close: boolean) {
  paymentExecutionDialogGeneration += 1;
  paymentExecutionDialogReady = false;
  paymentExecutionSelection = null;
  paymentExecutionOperationPromise = null;
  paymentExecutionBusyOwnerId = 0;
  if (actionBusy.value === "execution") {
    actionBusy.value = "";
  }
  if (close && sensitiveAction.kind === "execution") {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    sensitiveAction.error = "";
    sensitiveAction.errorCode = null;
  }
}

function clearPaymentDetailTransientState() {
  const reviewOwnedBusy =
    paymentReviewBusyOwnerId !== 0 && actionBusy.value === "approval";
  paymentDetailRouteGeneration += 1;
  paymentDetailRequestId += 1;
  paymentDetailEpoch += 1;
  lastSyncedApprovalFlowKey = "";
  invalidatePaymentReviewDialog();
  invalidatePaymentExecutionDialog(true);
  paymentReviewBusyOwnerId = 0;
  paymentActionForm.selfReviewPassword = "";
  inlineApprovalPanelRef.value?.reset();
  paymentApprovalCapabilityGeneration += 1;
  paymentApprovalCapability.value = null;
  paymentDetail.value = null;
  detailLoading.value = false;
  voidPaymentRemainingVisible.value = false;
  voidPaymentRemainingError.value = null;
  paymentDetailLoadError.value = "";
  selectedTab.value = null;
  actionMessage.value = "";
  registeredDetailRefreshWarning.value = "";
  paymentVoucherFiles.value = [];
  paymentVoucherOriginalFile.value = null;
  paymentVoucherCompressionToken += 1;
  paymentVoucherCompressionFeedback.value = "";
  paymentPdfArchiveFiles.value = [];
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.withdrawal = undefined;
  sensitiveAction.delegation = undefined;
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
  useRequestedApprovalAmount();
  paymentActionForm.approvalComment = "";
  paymentActionForm.selfReviewReason = "";
  paymentActionForm.executionAmountYuan = "";
  paymentActionForm.paidAt = toDatetimePickerValue(new Date());
  paymentActionForm.assignmentUserId = "";
  paymentActionForm.delegationNodeIndex = undefined;
  paymentActionForm.delegationEndsAt = "";
  paymentActionForm.downloadFileId = "";
  if (reviewOwnedBusy) actionBusy.value = "";
}

function toDatetimePickerValue(date: Date) {
  return chinaDateTimeInput(date);
}

function toIsoDatetime(raw: string, label: string) {
  return requiredPastChinaDate(raw, label).toISOString();
}

function parseYuanAmount(raw: string, label: string) {
  let amount: string;
  try {
    amount = yuanTextToCentsText(raw.trim());
  } catch {
    throw new Error(`${label}必须为正数，最多两位小数`);
  }
  if (amount === "0") throw new Error(`${label}必须为正数，最多两位小数`);
  return amount;
}

function optionalYuanAmount(raw: string, label: string) {
  return raw.trim() ? parseYuanAmount(raw, label) : undefined;
}

function formatCents(amountCents: string) {
  return formatCentsDisplay(amountCents);
}

function requiredText(raw: string, label: string) {
  const value = raw.trim();
  if (!value) throw new Error(`${label}不能为空`);
  return value;
}

function currentPaymentId() {
  return requiredText(paymentDetail.value?.id ?? "", "付款编号");
}

function selectedUploadFile(files: UploadFile[]) {
  const rawFile = files[0]?.raw;
  return rawFile instanceof File ? rawFile : null;
}

function setActionError(error: unknown, fallback: string) {
  actionMessageTone.value = "danger";
  actionMessage.value = `${formatUnknownApiError(error, fallback)}。请修正后重试。`;
  lastActionErrorCode.value = extractApiErrorCode(error);
}

function openSensitiveAction(
  kind: SensitiveActionKind,
  config: Pick<SensitiveActionState, "title" | "description"> &
    Partial<Pick<SensitiveActionState, "confirmText" | "confirmTheme" | "requireReason" | "requirePassword" | "reasonLabel" | "withdrawal" | "delegation">>
) {
  invalidatePaymentReviewDialog();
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
    withdrawal: config.withdrawal,
    delegation: config.delegation,
    error: "",
    errorCode: null
  });
}

function useRequestedApprovalAmount() {
  editingApprovedAmount.value = false;
  paymentActionForm.approvedAmountYuan = "";
}

function openMobileApprovalDecision(intent: ApprovalDecisionSheetIntent) {
  if (inlineApprovalPanelRef.value?.openDecisionSheet) {
    inlineApprovalPanelRef.value.openDecisionSheet(intent);
    return;
  }
  void scrollToPaymentApprovalPanel();
}

async function scrollToPaymentApprovalPanel() {
  selectedTab.value = "overview";
  await nextTick();
  if (typeof document === "undefined") return;
  const refEl = inlineApprovalSectionRef.value;
  const panel =
    refEl && typeof refEl.scrollIntoView === "function"
      ? refEl
      : document.getElementById("payment-inline-approval-panel");
  if (panel && typeof panel.scrollIntoView === "function") {
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (panel && typeof panel.focus === "function") {
    panel.focus({ preventScroll: true });
  }
}

function paymentReviewCapabilityMatches(
  context: PaymentApprovalReviewActionContext
) {
  const coordinates = paymentApprovalCapability.value?.reviewApprovalContext;
  const reviewAction = paymentApprovalCapability.value?.availableActions.find(
    (action) => action.key === "review_approval" && action.enabled
  );
  return (
    paymentDetail.value?.id === context.paymentId &&
    paymentApprovalCapability.value?.id === context.paymentId &&
    paymentApprovalCapability.value?.lifecycleUpdatedAt ===
      context.expectedPaymentUpdatedAt &&
    reviewAction?.requiresSelfReviewConfirmation ===
      context.requiresSelfReviewConfirmation &&
    coordinates?.expectedPaymentUpdatedAt ===
      context.expectedPaymentUpdatedAt &&
    coordinates?.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    coordinates?.expectedNodeIndex === context.expectedNodeIndex &&
    coordinates?.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt &&
    (context.decision !== "return_to_applicant" || coordinates?.canReturnForRevision === true)
  );
}

function paymentReviewSelectionMatches(
  context: PaymentApprovalReviewActionContext
) {
  return (
    paymentReviewConfirmation.decision === context.decision &&
    paymentReviewConfirmation.dialogGeneration ===
      context.dialogGeneration &&
    paymentReviewConfirmation.paymentId === context.paymentId &&
    paymentReviewConfirmation.expectedPaymentUpdatedAt ===
      context.expectedPaymentUpdatedAt &&
    paymentReviewConfirmation.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    paymentReviewConfirmation.expectedNodeIndex ===
      context.expectedNodeIndex &&
    paymentReviewConfirmation.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt &&
    paymentReviewConfirmation.requiresSelfReviewConfirmation ===
      context.requiresSelfReviewConfirmation &&
    paymentReviewConfirmation.approvedAmountCents === context.approvedAmountCents
  );
}

function paymentReviewContextIsCurrent(
  context: PaymentApprovalReviewActionContext
) {
  return (
    paymentReviewComponentActive &&
    context.ownerScope === paymentReviewOwnerScope &&
    context.routeGeneration === paymentDetailRouteGeneration &&
    context.detailEpoch === paymentDetailEpoch &&
    context.dialogGeneration === paymentReviewDialogGeneration &&
    context.paymentId === routePaymentId() &&
    paymentReviewBusyOwnerId === context.operationId &&
    paymentReviewSelectionMatches(context) &&
    paymentReviewCapabilityMatches(context)
  );
}

function capturePaymentReviewContext(
  decision: PaymentApprovalReviewActionDecision,
  payload: JgInlineApprovalActionPayload
): PaymentApprovalReviewActionContext | null {
  const paymentId = paymentApprovalCapability.value?.id;
  const coordinates = paymentApprovalCapability.value?.reviewApprovalContext;
  if (
    !paymentReviewEnabled.value ||
    !paymentId ||
    !coordinates ||
    (decision === "return_to_applicant" && !coordinates.canReturnForRevision) ||
    routePaymentId() !== paymentId ||
    !coordinates.expectedPaymentUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    paymentReviewInlineError.value =
      "付款审批资格或审批坐标未读取，请刷新详情后重试";
    paymentReviewInlineErrorCode.value = null;
    return null;
  }
  if (actionBusy.value || paymentReviewBusyOwnerId !== 0) {
    paymentReviewInlineError.value = "当前审批正在提交，请等待本次操作完成";
    paymentReviewInlineErrorCode.value = null;
    return null;
  }

  try {
    let approvedAmountCents: string | undefined;
    if (decision === "approve" && canAdjustApprovedAmount.value) {
      approvedAmountCents = optionalYuanAmount(paymentActionForm.approvedAmountYuan, "审批金额");
    }
    const comment = (payload.comment ?? paymentActionForm.approvalComment).trim() || undefined;
    if (decision !== "approve" && !comment) {
      throw new Error("退回或驳回原因不能为空");
    }
    const requiresSelfReview = requiresPaymentSelfReviewConfirmation.value;
    const selfReviewPayload = buildApprovalSelfReviewPayload(
      requiresSelfReview,
      {
        selfReviewReason: payload.selfReviewReason || paymentActionForm.selfReviewReason,
        confirmationPassword: payload.confirmationPassword || paymentActionForm.selfReviewPassword
      }
    );
    paymentReviewDialogGeneration += 1;
    Object.assign(paymentReviewConfirmation, {
      dialogGeneration: paymentReviewDialogGeneration,
      paymentId,
      expectedPaymentUpdatedAt: coordinates.expectedPaymentUpdatedAt,
      expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
      expectedNodeIndex: coordinates.expectedNodeIndex,
      expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
      decision,
      approvedAmountCents,
      amountText: approvedAmountCents ? formatCents(approvedAmountCents) : paymentRequestedAmountView.value,
      payeeName: paymentReviewPayeeView.value,
      requiresSelfReviewConfirmation: requiresSelfReview
    });
    const context = Object.freeze({
      ownerScope: paymentReviewOwnerScope,
      routeGeneration: paymentDetailRouteGeneration,
      detailEpoch: paymentDetailEpoch,
      dialogGeneration: paymentReviewDialogGeneration,
      operationId: ++paymentReviewOperationSequence,
      paymentId,
      expectedPaymentUpdatedAt: coordinates.expectedPaymentUpdatedAt,
      expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
      expectedNodeIndex: coordinates.expectedNodeIndex,
      expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
      decision,
      requiresSelfReviewConfirmation: requiresSelfReview,
      ...(approvedAmountCents ? { approvedAmountCents } : {}),
      ...(comment ? { comment } : {}),
      ...selfReviewPayload
    });
    paymentReviewBusyOwnerId = context.operationId;
    actionBusy.value = "approval";
    actionMessage.value = "";
    clearPaymentReviewInlineError();
    return context;
  } catch (error) {
    paymentReviewInlineError.value = formatUnknownApiError(
      error,
      "付款审批信息不完整，请修正后重试"
    );
    paymentReviewInlineErrorCode.value = null;
    return null;
  }
}

function samePaymentReviewContext(
  left: PaymentApprovalReviewActionContext,
  right: PaymentApprovalReviewActionContext
) {
  return (
    left.ownerScope === right.ownerScope &&
    left.routeGeneration === right.routeGeneration &&
    left.detailEpoch === right.detailEpoch &&
    left.dialogGeneration === right.dialogGeneration &&
    left.operationId === right.operationId &&
    left.paymentId === right.paymentId &&
    left.expectedPaymentUpdatedAt === right.expectedPaymentUpdatedAt &&
    left.expectedApprovalInstanceId ===
      right.expectedApprovalInstanceId &&
    left.expectedNodeIndex === right.expectedNodeIndex &&
    left.expectedApprovalUpdatedAt ===
      right.expectedApprovalUpdatedAt &&
    left.decision === right.decision &&
    left.requiresSelfReviewConfirmation ===
      right.requiresSelfReviewConfirmation &&
    left.approvedAmountCents === right.approvedAmountCents &&
    left.comment === right.comment &&
    left.selfReviewReason === right.selfReviewReason &&
    left.confirmationPassword === right.confirmationPassword
  );
}

function preparedPaymentReviewIsCurrent(
  context: PaymentApprovalReviewActionContext,
  result: PreparePaymentApprovalReviewActionResult
) {
  return (
    result.status === "ready" &&
    samePaymentReviewContext(context, result.context) &&
    paymentReviewContextIsCurrent(context)
  );
}

function stalePaymentReview(
  context: PaymentApprovalReviewActionContext
) {
  if (
    !paymentReviewComponentActive ||
    context.ownerScope !== paymentReviewOwnerScope ||
    context.routeGeneration !== paymentDetailRouteGeneration ||
    context.paymentId !== routePaymentId() ||
    paymentReviewBusyOwnerId !== context.operationId
  ) {
    return;
  }
  const message = "付款审批状态已变化，请刷新页面核对后重试";
  actionMessageTone.value = "danger";
  actionMessage.value = message;
  paymentReviewInlineError.value = message;
  paymentReviewInlineErrorCode.value = null;
}

async function completePaymentReview(
  context: PaymentApprovalReviewActionContext
) {
  if (!paymentReviewContextIsCurrent(context)) return;
  const businessId = paymentDetail.value?.paymentId || paymentDetail.value?.id || routePaymentId();
  const successMessage =
    context.decision === "approve"
      ? parallelPaymentReview.value ? "当前岗位审批已提交。" : "付款审批已通过，当前仅进入已批待付。"
      : context.decision === "return_to_previous"
        ? "付款申请已退回上一审批节点重审。"
        : context.decision === "return_to_applicant" ? "付款申请已退回修改。" : "付款审批已驳回。";
  resetPaymentInlineApprovalState("succeeded");
  finishPaymentReview(context);
  actionMessageTone.value = "success";
  actionMessage.value = successMessage;

  try {
    const refreshed = await reloadPaymentDetail();
    if (!refreshed && paymentReviewComponentActive && context.routeGeneration === paymentDetailRouteGeneration) {
      actionMessage.value = `${successMessage}（详情刷新未完成，请手动刷新核对，无需重复提交）`;
    }
    progressRefreshCounter.value += 1;
  } catch {
    if (paymentReviewComponentActive && context.routeGeneration === paymentDetailRouteGeneration) {
      actionMessage.value = `${successMessage}（详情刷新未完成，请手动刷新核对，无需重复提交）`;
    }
  }

  try {
    await notifyPaymentContinuousApprovalCompleted({
      action: context.decision,
      businessType: "payment_request",
      businessId
    });
  } catch {
    // Continuous approval queue failure must not overturn a succeeded approval decision
  }
}

async function failPaymentReview(
  context: PaymentApprovalReviewActionContext,
  error: unknown
) {
  if (!paymentReviewContextIsCurrent(context)) return;
  const stolenCheck = await checkPaymentActionStolenError(error, {
    action: context.decision,
    businessType: "payment_request"
  });
  if (!paymentReviewContextIsCurrent(context)) return;
  if (stolenCheck.handledAsStolen) {
    resetPaymentInlineApprovalState("stolen");
    actionMessageTone.value = "success";
    actionMessage.value = stolenCheck.errorMessage;
    progressRefreshCounter.value += 1;
    try {
      await reloadPaymentDetail();
    } catch {
      // reloadPaymentDetail handles its own error state
    }
    return;
  }
  const reason = stolenCheck.errorMessage;
  actionMessageTone.value = "danger";
  actionMessage.value =
    `操作未完成：${reason}。已保留当前输入，请核对后重试。`;
  paymentReviewInlineError.value = reason;
  paymentReviewInlineErrorCode.value = extractApiErrorCode(error);
}

function finishPaymentReview(
  context: PaymentApprovalReviewActionContext
) {
  if (paymentReviewBusyOwnerId !== context.operationId) return;
  paymentReviewBusyOwnerId = 0;
  if (actionBusy.value === "approval") actionBusy.value = "";
}

function confirmPaymentApprovalApprove(payload: JgInlineApprovalActionPayload) {
  return executePaymentApprovalReviewAction({
    decision: "approve",
    capture: () =>
      capturePaymentReviewContext("approve", payload),
    preflight: (context) =>
      preparePaymentApprovalReviewAction({
        ...context,
        decision: "approve",
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    stale: stalePaymentReview,
    complete: completePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmPaymentApprovalReject(payload: JgInlineApprovalActionPayload) {
  return executePaymentApprovalReviewAction({
    decision: resolveInlineApprovalReturnDecision("reject", payload.returnTarget),
    capture: () =>
      capturePaymentReviewContext(resolveInlineApprovalReturnDecision("reject", payload.returnTarget), payload),
    preflight: (context) =>
      preparePaymentApprovalReviewAction({
        ...context,
        decision: resolveInlineApprovalReturnDecision("reject", payload.returnTarget),
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    stale: stalePaymentReview,
    complete: completePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmPaymentApprovalReturn(payload: JgInlineApprovalActionPayload) {
  return executePaymentApprovalReviewAction({
    decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
    capture: () =>
      capturePaymentReviewContext(resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget), payload),
    preflight: (context) =>
      preparePaymentApprovalReviewAction({
        ...context,
        decision: resolveInlineApprovalReturnDecision("return_to_applicant", payload.returnTarget),
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    stale: stalePaymentReview,
    complete: completePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

async function requestApprovalFormDownload() {
  try {
    currentPaymentId();
  } catch (error) {
    setActionError(error, "无法下载审批单，请刷新后重试。");
    return;
  }
  await performApprovalFormDownload({});
}

function requestExecution() {
  const capability = paymentApprovalCapability.value;
  const executionContext = capability?.executionContext;
  try {
    if (
      !capability ||
      !executionContext ||
      !paymentExecutionActionEnabled() ||
      capability.id !== routePaymentId() ||
      capability.lifecycleUpdatedAt !==
        executionContext.expectedPaymentUpdatedAt
    ) {
      throw new Error(
        "付款执行资格或版本未读取，请刷新详情后重试"
      );
    }
    if (actionBusy.value || paymentExecutionBusyOwnerId !== 0) {
      throw new Error(
        "当前实际付款正在提交，请等待本次操作完成"
      );
    }
    const file = selectedPaymentVoucherFile.value;
    if (!file) throw new Error("付款凭证文件不能为空");
    const amountCents = parseYuanAmount(
      paymentActionForm.executionAmountYuan,
      "实付金额"
    );
    const proxyError = validateDirectorProxyReason(
      paymentActionForm.directorProxyReason,
      isLegacyExecutionDirectorProxy.value
    );
    if (proxyError) throw new Error(proxyError);
    const normalizedProxyReason = normalizeDirectorProxyReason(
      paymentActionForm.directorProxyReason,
      isLegacyExecutionDirectorProxy.value
    );
    const paidAt = toIsoDatetime(
      paymentActionForm.paidAt,
      "付款时间"
    );
    paymentExecutionDialogGeneration += 1;
    paymentExecutionSelection = Object.freeze({
      bankReceiptReference:paymentActionForm.bankReceiptReference,
      directorProxyReason: normalizedProxyReason ?? undefined,
      ownerScope: paymentExecutionOwnerScope,
      routeGeneration: paymentDetailRouteGeneration,
      detailEpoch: paymentDetailEpoch,
      dialogGeneration: paymentExecutionDialogGeneration,
      capabilityGeneration:
        paymentApprovalCapabilityGeneration,
      paymentId: capability.id,
      expectedPaymentUpdatedAt:
        executionContext.expectedPaymentUpdatedAt,
      amountCents,
      paidAt,
      idempotencyKey: globalThis.crypto.randomUUID(),
      file,
      fileName: file.name,
      attemptState:
        createPaymentExecutionRecordAttemptState()
    });
    paymentExecutionDialogReady = true;
  } catch (error) {
    setActionError(error, "实付信息不完整，请修正后重试。");
    return;
  }
  openSensitiveAction("execution", {
    title: "确认登记实际付款？",
    description: "提交后将记录实付金额、付款时间、凭证和经办人，并影响结算已付金额。",
    confirmText: legacyExecutionSubmitLabel.value,
    requirePassword: true
  });
}

function paymentExecutionSelectionIsCurrent(
  selection: Readonly<PaymentExecutionSelection>
) {
  const capability = paymentApprovalCapability.value;
  return (
    paymentExecutionComponentActive &&
    !registeredExecutionCapability.value?.supportedDomain &&
    selection.ownerScope === paymentExecutionOwnerScope &&
    selection.routeGeneration === paymentDetailRouteGeneration &&
    selection.detailEpoch === paymentDetailEpoch &&
    selection.dialogGeneration ===
      paymentExecutionDialogGeneration &&
    selection.paymentId === currentPaymentRouteId.value &&
    paymentExecutionSelection === selection &&
    sensitiveAction.visible &&
    sensitiveAction.kind === "execution" &&
    selection.capabilityGeneration ===
      paymentApprovalCapabilityGeneration &&
    capability?.id === selection.paymentId &&
    capability.lifecycleUpdatedAt ===
      selection.expectedPaymentUpdatedAt &&
    capability.executionContext?.expectedPaymentUpdatedAt ===
      selection.expectedPaymentUpdatedAt
  );
}

function confirmPaymentExecution(values: {
  reason: string;
  password: string;
}) {
  if (paymentExecutionOperationPromise) {
    return paymentExecutionOperationPromise;
  }
  const selection = paymentExecutionSelection;
  if (!selection || !paymentExecutionDialogReady) {
    sensitiveAction.error =
      "实际付款上下文已失效，请重新打开确认窗口";
    return Promise.resolve({ status: "not_started" });
  }
  if (paymentExecutionBusyOwnerId !== 0) {
    sensitiveAction.error =
      "当前实际付款正在提交，请等待本次操作完成";
    return Promise.resolve({ status: "not_started" });
  }

  const ownerId = ++paymentExecutionOperationSequence;
  paymentExecutionBusyOwnerId = ownerId;
  actionBusy.value = "execution";
  actionMessage.value = "";
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
  const request = recordPaymentExecutionWithUpload(
    selection.paymentId,
    {
      bankReceiptReference:selection.bankReceiptReference,
      directorProxyReason: selection.directorProxyReason,
      amountCents: selection.amountCents,
      paidAt: selection.paidAt,
      confirmationPassword: values.password,
      expectedPaymentUpdatedAt:
        selection.expectedPaymentUpdatedAt,
      idempotencyKey: selection.idempotencyKey,
      file: selection.file,
      fileName: selection.fileName,
      context: selection,
      isCurrent:
        paymentExecutionSelectionIsCurrent
    },
    selection.attemptState
  );
  let operation!: Promise<unknown>;
  operation = request
    .then(async (response) => {
      if (!paymentExecutionSelectionIsCurrent(selection)) {
        return { status: "stale" as const };
      }
      paymentVoucherFiles.value = [];
      paymentVoucherOriginalFile.value = null;
      paymentVoucherCompressionToken += 1;
      paymentVoucherCompressionFeedback.value = "";
      sensitiveAction.visible = false;
      sensitiveAction.kind = null;
      sensitiveAction.error = "";
      sensitiveAction.errorCode = null;
      actionMessageTone.value = "success";
      actionMessage.value =
        "实际付款已登记，付款详情已刷新。";
      await reloadPaymentDetail();
      return {
        status: "completed" as const,
        response
      };
    })
    .catch((error) => {
      if (paymentExecutionSelectionIsCurrent(selection)) {
        const reason = formatUnknownApiError(error, "实际付款登记失败");
        actionMessageTone.value = "danger";
        actionMessage.value =
          `操作未完成：${reason}。已保留当前凭证与防重复提交凭证，可直接重试。`;
        sensitiveAction.error = reason;
        sensitiveAction.errorCode = extractApiErrorCode(error);
      }
      return { status: "failed" as const };
    })
    .finally(() => {
      if (paymentExecutionBusyOwnerId === ownerId) {
        paymentExecutionBusyOwnerId = 0;
        if (actionBusy.value === "execution") {
          actionBusy.value = "";
        }
      }
      if (paymentExecutionOperationPromise === operation) {
        paymentExecutionOperationPromise = null;
      }
    });
  paymentExecutionOperationPromise = operation;
  return operation;
}

function cancelPaymentExecution() {
  if (paymentExecutionBusyOwnerId !== 0) {
    sensitiveAction.visible = true;
    sensitiveAction.error =
      "当前实际付款正在提交，请等待本次操作完成";
    return;
  }
  invalidatePaymentExecutionDialog(true);
}

function requestPdfArchive() {
  if (!selectedPaymentPdfArchiveFile.value) {
    setActionError(new Error("财务入账凭证 PDF 不能为空"), "入账凭证文件不完整，请重试。");
    return;
  }
  openSensitiveAction("pdfArchive", {
    title: "确认登记财务入账凭证？",
    description: "系统将上传所选 PDF 并把文件关联到当前付款记录。",
    confirmText: "确认登记入账凭证"
  });
}

function requestGeneratedPdfArchive() {
  openSensitiveAction("pdfGenerate", {
    title: "确认生成付款入账凭证？",
    description: "系统将基于当前付款事实生成入账凭证，不修改付款业务状态。",
    confirmText: "确认生成"
  });
}

function requestPaymentWithdrawal() {
  const payment = paymentDetail.value;
  if (!payment) return;
  openSensitiveAction("withdrawal", {
    withdrawal: {
      paymentId: payment.id,
      expectedApprovalInstanceId: payment.withdrawApprovalContext?.expectedApprovalInstanceId
    },
    title: "确认撤回付款审批？",
    description: "撤回会中止当前待办流转，后续能否再次提交以当前单据状态为准。",
    confirmText: "确认撤回",
    confirmTheme: "danger"
  });
}

function requestPaymentAssignment(kind: "transfer" | "delegate") {
  let delegation: SensitiveActionState["delegation"];
  try {
    const toUserId = requiredText(paymentActionForm.assignmentUserId, "目标处理人");
    if (kind === "delegate") {
      const context = paymentDetail.value?.delegationApprovalContext;
      const expectedNodeIndex = paymentActionForm.delegationNodeIndex;
      const body: Parameters<typeof delegatePaymentApproval>[1] = { toUserId };
      if (context) {
        if (!context.duties.some(duty => duty.index === expectedNodeIndex)) throw new Error("请选择当前可委托岗位");
        const endsAt = new Date(`${paymentActionForm.delegationEndsAt.replace(" ", "T")}+08:00`);
        if (!Number.isFinite(endsAt.getTime()) || endsAt.getTime() <= Date.now()) throw new Error("委托截止时间必须晚于当前时间");
        Object.assign(body, {
          expectedApprovalInstanceId: context.expectedApprovalInstanceId,
          expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt,
          expectedNodeIndex,
          endsAt: endsAt.toISOString()
        });
      }
      delegation = { paymentId: currentPaymentId(), body };
    }
  } catch (error) {
    setActionError(error, "请选择目标处理人后重试。");
    return;
  }
  openSensitiveAction(kind, {
    delegation,
    title: kind === "transfer" ? "确认转审？" : "确认委托？",
    description: kind === "transfer"
      ? "当前审批任务将转交给所选处理人，并写入完整审批历史。"
      : "当前审批任务将委托给所选处理人，并保留委托关系与审计记录。",
    confirmText: kind === "transfer" ? "确认转审" : "确认委托"
  });
}

async function requestPaymentFileDownload(fileId = paymentActionForm.downloadFileId) {
  if (!isPaymentActionEnabled("download_file")) return;
  try {
    paymentActionForm.downloadFileId = requiredText(fileId, "付款文件");
  } catch (error) {
    setActionError(error, "请选择付款文件后重试。");
    return;
  }
  await performPaymentFileDownload();
}

async function executeSensitiveAction(values: { reason: string; password: string }) {
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
  lastActionErrorCode.value = null;
  const actionKind = sensitiveAction.kind;
  let succeeded = false;
  let handledAsStolen = false;
  try {
    switch (actionKind) {
      case "approvalFormDownload":
        succeeded = await performApprovalFormDownload(values);
        break;
      case "pdfArchive":
        succeeded = await performPdfArchive();
        break;
      case "pdfGenerate":
        succeeded = await runPaymentAction("pdfGenerate", () =>
          generatePaymentPdfArchiveWithCapability(currentPaymentId())
        );
        break;
      case "abandon":
        succeeded = await performAbandonPayment(values.reason);
        break;
      case "withdrawal":
        succeeded = await performPaymentWithdrawal();
        break;
      case "transfer":
      case "delegate": {
        const assignmentResult = await performPaymentAssignmentWithStolenCheck(actionKind);
        succeeded = assignmentResult.succeeded;
        handledAsStolen = assignmentResult.handledAsStolen;
        break;
      }
      case "fileDownload":
        succeeded = await performPaymentFileDownload();
        break;
      default:
        throw new Error("未识别的付款操作，请关闭对话框后重试");
    }
  } catch (error) {
    setActionError(error, "操作未完成，请刷新后重试。");
  }

  if (handledAsStolen) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    progressRefreshCounter.value += 1;
    return;
  }

  if (succeeded) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    if (actionKind === "transfer" || actionKind === "delegate") {
      progressRefreshCounter.value += 1;
      await notifyPaymentContinuousApprovalCompleted({
        action: actionKind,
        businessType: "payment_request",
        businessId: currentPaymentId()
      });
    }
    return;
  }
  sensitiveAction.error = actionMessage.value || "操作未完成，请核对信息后重试。";
  sensitiveAction.errorCode = lastActionErrorCode.value;
}

async function runPaymentAction(key: string, action: () => Promise<unknown>) {
  actionBusy.value = key;
  actionMessage.value = "";
  lastActionErrorCode.value = null;
  try {
    await action();
    await reloadPaymentDetail();
    actionMessageTone.value = "success";
    actionMessage.value = "操作已提交，付款详情已刷新。";
    return true;
  } catch (error) {
    actionMessageTone.value = "danger";
    const reason = formatUnknownApiError(error, "未知错误");
    actionMessage.value = `操作未完成：${reason}。已保留当前输入，请核对后重试。`;
    lastActionErrorCode.value = extractApiErrorCode(error);
    return false;
  } finally {
    actionBusy.value = "";
  }
}

const voidPaymentRemainingVisible = ref(false);
const voidPaymentRemainingLoading = ref(false);
const voidPaymentRemainingError = ref<string | null>(null);

const voidPaymentRemainingAction = computed(() =>
  paymentActionByKey.value.get("void_remaining") ?? null
);

const showVoidPaymentRemainingCta = computed(() =>
  Boolean(voidPaymentRemainingAction.value) || Boolean(paymentDetail.value?.canVoidRemaining)
);

const canVoidPaymentRemaining = computed(() =>
  voidPaymentRemainingAction.value
    ? isPaymentActionEnabled("void_remaining")
    : Boolean(paymentDetail.value?.canVoidRemaining)
);

const voidPaymentRemainingDisabledReason = computed(() =>
  voidPaymentRemainingAction.value?.disabledReason ?? ""
);

const paymentVoidedRemainingNotice = computed(() => {
  const detail = paymentDetail.value;
  if (!detail?.remainingVoidedAt) return null;
  const amountText = detail.remainingWithdrawnCents
    ? formatCents(detail.remainingWithdrawnCents)
    : "—";
  const reasonText = detail.remainingVoidReason?.trim();
  const timeText = formatBeijingDateTime(detail.remainingVoidedAt, { seconds: true });
  const parts = [`已作废余款 ${amountText}`];
  if (reasonText) parts.push(`原因：${reasonText}`);
  if (timeText && timeText !== "—") parts.push(`时间：${timeText}`);
  return {
    title: paymentPaidCentsForVoid.value === 0n ? "本付款申请单已整单作废" : "本付款申请单已按实结清（余款已作废）",
    message: parts.join(" · ")
  };
});

const paymentPaidCentsForVoid = computed(() =>
  BigInt(paymentDetail.value?.paidAmountCents ?? "0")
);

const paymentApprovedCentsForVoid = computed(() => {
  const detail = paymentDetail.value;
  if (!detail) return 0n;
  const remainingFromCtx = detail.remainderWithdrawalContext?.remainingAmountCents;
  if (remainingFromCtx) {
    return paymentPaidCentsForVoid.value + BigInt(remainingFromCtx);
  }
  const approvedItem = detail.baseInfo?.find((item) => item.label === "批准金额") ?? detail.baseInfo?.find((item) => item.label === "申请金额");
  const raw = approvedItem?.value?.replace(/[^\d.]/gu, "") ?? "";
  if (raw) {
    try {
      const [intPart = "0", decPart = ""] = raw.split(".");
      return BigInt(intPart) * 100n + BigInt(decPart.padEnd(2, "0").slice(0, 2));
    } catch {
      // fall through
    }
  }
  return paymentPaidCentsForVoid.value;
});

const paymentRemainingCentsForVoid = computed(() => {
  const diff = paymentApprovedCentsForVoid.value - paymentPaidCentsForVoid.value;
  return diff > 0n ? diff : 0n;
});

function formatPaymentVoidPlainYuan(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  return `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

function openVoidPaymentRemainingDialog() {
  if (!canVoidPaymentRemaining.value) return;
  voidPaymentRemainingError.value = null;
  voidPaymentRemainingVisible.value = true;
}

async function voidPaymentRequestRemainingWithCapability(
  paymentId: string,
  payload: Parameters<typeof voidPaymentRequestRemaining>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请重新核对");
  const operationAllowed = capability.availableActions.includes("void_remaining");
  if (!operationAllowed) throw new Error("当前申请单不可作废未付金额或权限已变化，请刷新详情");
  return voidPaymentRequestRemaining(paymentId, payload);
}

async function confirmVoidPaymentRemaining(payload: { reason: string; confirmationPassword: string }) {
  const targetId = paymentDetail.value?.id;
  if (!targetId || voidPaymentRemainingLoading.value) return;
  voidPaymentRemainingLoading.value = true;
  voidPaymentRemainingError.value = null;
  try {
    await voidPaymentRequestRemainingWithCapability(targetId, payload);
    voidPaymentRemainingVisible.value = false;
    await reloadPaymentDetail();
  } catch (err) {
    voidPaymentRemainingError.value = formatUnknownApiError(err, "作废剩余未付金额失败");
  } finally {
    voidPaymentRemainingLoading.value = false;
  }
}

async function withdrawPaymentRemainderWithCapability(
  paymentId: string,
  body: Parameters<typeof withdrawPaymentRemainder>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请重新核对");
  const operationAllowed = capability.availableActions.includes("withdraw_remainder");
  if (!operationAllowed) throw new Error("当前申请的余款调整权限已变化，请刷新详情");
  return withdrawPaymentRemainder(paymentId, body);
}

async function savePaymentDraftWithCapability(
  paymentId: string,
  body: Parameters<typeof savePaymentRequestDraft>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("revise_and_submit");
  if (!operationAllowed) throw new Error("当前用户不能编辑该付款申请草稿");
  return savePaymentRequestDraft(paymentId, body);
}

async function reviseAndSubmitPaymentWithCapability(
  paymentId: string,
  body: Parameters<typeof reviseAndSubmitPaymentRequest>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("revise_and_submit");
  if (!operationAllowed) throw new Error("当前用户不能修改并重新提交该付款申请");
  return reviseAndSubmitPaymentRequest(paymentId, body);
}

async function abandonPaymentRequestWithCapability(
  paymentId: string,
  body: Parameters<typeof abandonPaymentRequest>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("abandon_application");
  if (!operationAllowed) throw new Error("当前用户不能放弃该付款申请");
  return abandonPaymentRequest(paymentId, body);
}

async function delegatePaymentApprovalWithCapability(
  paymentId: string,
  body: Parameters<typeof delegatePaymentApproval>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("delegate_approval");
  if (!operationAllowed) throw new Error("当前用户不能委托该付款审批");
  return delegatePaymentApproval(paymentId, body);
}

async function downloadPaymentApprovalFormWithCapability(
  paymentId: string,
  body: { confirmationPassword?: string; downloadReason?: string } = {}
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes(
    "download_approval_form"
  );
  if (!operationAllowed) throw new Error("当前用户不能下载该付款审批单");
  return downloadApprovalFormRequest("payment_request", paymentId, body);
}

const paymentPlanSourceNoticeMessage = computed(() => {
  const detail = paymentDetail.value;
  if (!detail?.paymentPlanId) return "";
  const refAccount =
    detail.plannedFundAccountLabel || detail.plannedPayerAccountNameSnapshot || "";
  const accountHint = refAccount ? `原计划拟出款账户（参考）：${refAccount}。` : "";
  return `${accountHint}资金计划表仅用于打包并联报批，不等于必须合并打款；出纳仍按本单逐笔或分次办理实付。`;
});

const canReadPaymentPlan = computed(() =>
  canPerform("payment_plan.read", [
    ...(auth.user?.roleKeys ?? []),
    ...(auth.user?.globalRoleKeys ?? [])
  ])
);

function downloadParentPlanApprovalPdf() {
  const planId = paymentDetail.value?.paymentPlanId;
  if (!planId || !canReadPaymentPlan.value) return;
  return runPaymentAction("parentPlanApprovalForm", async () => {
    const capability = await fetchPaymentPlanDetail(planId);
    if (!capability.availableActions.canDownloadPdf) {
      throw new Error("当前状态或岗位无权下载父资金计划审批单 PDF");
    }
    return downloadApprovalFormRequest(PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE, planId, {});
  });
}

async function generatePaymentPdfArchiveWithCapability(paymentId: string) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("archive_pdf");
  if (!operationAllowed) throw new Error("当前用户不能生成该付款入账凭证 PDF");
  return generatePaymentPdfArchive(paymentId);
}

async function recordPaymentPdfArchiveWithCapability(
  paymentId: string,
  file: File
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("archive_pdf");
  if (!operationAllowed) throw new Error("当前用户不能登记该付款财务入账凭证");
  const uploadedFile = await uploadPaymentPdfArchivePrivateFile(
    paymentId,
    file,
    file.name
  );
  return recordPaymentPdfArchive(paymentId, { fileId: uploadedFile.id });
}

async function transferPaymentApprovalWithCapability(
  paymentId: string,
  toUserId: string
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("transfer_approval");
  if (!operationAllowed) throw new Error("当前用户不能转交该付款审批");
  return transferPaymentApproval(paymentId, { toUserId });
}

async function withdrawPaymentApprovalWithCapability(paymentId: string, expectedApprovalInstanceId?: string) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("withdraw_approval");
  if (!operationAllowed) throw new Error("当前用户不能撤回该付款审批");
  return withdrawPaymentApproval(paymentId, expectedApprovalInstanceId);
}

async function downloadPaymentPrivateFileWithCapability(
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

function performApprovalFormDownload(values: { reason?: string; password?: string } = {}) {
  return runPaymentAction("approvalForm", () =>
    downloadPaymentApprovalFormWithCapability(
      currentPaymentId(),
      values.password || values.reason
        ? { confirmationPassword: values.password, downloadReason: values.reason }
        : {}
    )
  );
}

function performPdfArchive() {
  const file = selectedPaymentPdfArchiveFile.value;
  if (!file) throw new Error("财务入账凭证 PDF 不能为空");
  return runPaymentAction("pdfArchive", async () => {
    const result = await recordPaymentPdfArchiveWithCapability(currentPaymentId(), file);
    paymentPdfArchiveFiles.value = [];
    return result;
  });
}

async function performPaymentAssignmentWithStolenCheck(
  kind: "transfer" | "delegate"
): Promise<{ succeeded: boolean; handledAsStolen: boolean }> {
  const key = kind === "delegate" ? "delegateApproval" : "transferApproval";
  actionBusy.value = key;
  actionMessage.value = "";
  try {
    if (kind === "delegate") {
      const confirmation = sensitiveAction.delegation;
      if (!confirmation || confirmation.paymentId !== currentPaymentId()) {
        throw new Error("委托确认已失效，请重新打开");
      }
      await delegatePaymentApprovalWithCapability(currentPaymentId(), confirmation.body);
    } else {
      const toUserId = requiredText(paymentActionForm.assignmentUserId, "目标处理人");
      await transferPaymentApprovalWithCapability(currentPaymentId(), toUserId);
    }
    resetPaymentInlineApprovalState("succeeded");
    await reloadPaymentDetail();
    actionMessageTone.value = "success";
    actionMessage.value = "操作已提交，付款详情已刷新。";
    return { succeeded: true, handledAsStolen: false };
  } catch (error) {
    const stolenCheck = await checkPaymentActionStolenError(error, {
      action: kind,
      businessType: "payment_request"
    });
    if (stolenCheck.handledAsStolen) {
      resetPaymentInlineApprovalState("stolen");
      await reloadPaymentDetail();
      actionMessageTone.value = "success";
      actionMessage.value = stolenCheck.errorMessage;
      return { succeeded: false, handledAsStolen: true };
    }
    actionMessageTone.value = "danger";
    actionMessage.value = `操作未完成：${stolenCheck.errorMessage}。已保留当前输入，请核对后重试。`;
    return { succeeded: false, handledAsStolen: false };
  } finally {
    actionBusy.value = "";
  }
}

function performPaymentWithdrawal() {
  const confirmation = sensitiveAction.withdrawal;
  if (!confirmation || confirmation.paymentId !== currentPaymentId()) {
    throw new Error("付款申请已变化，请刷新详情后重试");
  }
  return runPaymentAction("withdrawApproval", async () => {
    const result = await withdrawPaymentApprovalWithCapability(
      currentPaymentId(),
      confirmation.expectedApprovalInstanceId
    );
    resetPaymentInlineApprovalState("succeeded");
    progressRefreshCounter.value += 1;
    return result;
  });
}

async function performPaymentFileDownload() {
  const fileId = requiredText(paymentActionForm.downloadFileId, "付款文件");
  actionBusy.value = "download";
  actionMessage.value = "";
  try {
    const ticket = await downloadPaymentPrivateFileWithCapability(fileId, {
      downloadReason: "付款凭证资料下载"
    });
    const response = await apiFetch(ticket.downloadUrl, { maxRetries: 0 });
    if (!response.ok) {
      let errorMessage = response.status === 404
        ? "文件不存在或已失效，请联系资料管理员核对"
        : `下载文件失败（HTTP ${response.status}）`;
      try {
        const payload = (await response.clone().json()) as { message?: unknown };
        if (typeof payload.message === "string" && payload.message.trim()) {
          errorMessage = payload.message.trim();
        } else if (Array.isArray(payload.message) && payload.message.length) {
          errorMessage = payload.message.join("；");
        }
      } catch {
        // 非 JSON 响应沿用默认错误说明
      }
      throw new Error(errorMessage);
    }
    const blob = await response.blob();
    saveBlob(blob, ticket.fileName || "付款凭证");
    actionMessageTone.value = "success";
    actionMessage.value = `文件「${ticket.fileName || "付款凭证"}」已开始下载。`;
    return true;
  } catch (error) {
    actionMessageTone.value = "danger";
    const reason = formatUnknownApiError(error, "下载文件失败");
    actionMessage.value = `操作未完成：${reason}。请核对后重试。`;
    return false;
  } finally {
    actionBusy.value = "";
  }
}

onMounted(async () => {
  setupPaymentHeaderObserver();
  await reloadPaymentDetail();
});
onBeforeUnmount(() => {
  teardownPaymentHeaderObserver();
  paymentReviewComponentActive = false;
  paymentExecutionComponentActive = false;
  clearPaymentDetailTransientState();
});
</script>

<style scoped>
.detail-back-bar { display: flex; align-items: center; margin-bottom: var(--jg-space-xs); }
.payment-header-wrap { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.payment-mobile-signals { display: none; }
.payment-detail-page--review { gap: var(--jg-space-md); }
.payment-review-fixed-amount { margin: 0; }
.payment-review-amount { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--jg-space-xs) var(--jg-space-sm); }
.payment-review-amount :deep(.jg-money-input) { flex: 1 1 160px; min-width: 0; }
.payment-review-fixed-amount dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.payment-review-fixed-amount dd { margin: var(--jg-space-xs) 0 0; color: var(--jg-color-text-primary); overflow-wrap: anywhere; font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums; }
@container jg-page (max-width: 620px) { .payment-detail-page--review .detail-navigation { padding-inline: 0; } }
.content-panel { overflow: hidden; }
.action-grid { grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: var(--jg-space-md); }
.action-group { gap: var(--jg-space-md); padding: var(--jg-space-md); }
.action-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-md); }
.action-fields :deep(.t-date-picker), .action-fields :deep(.t-select__wrap) { width: 100%; min-width: 0; }
.action-field { grid-template-columns: minmax(0, 1fr); min-width: 0; }

@media (max-width: 767px) {
  .payment-header-audit-btn {
    display: none;
  }
  .payment-mobile-signals {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--jg-space-xs);
    padding: var(--jg-space-xs) var(--jg-space-md);
    background: var(--jg-color-bg-surface);
    border: var(--jg-border-width-base) solid var(--jg-color-border);
    border-radius: var(--jg-radius-panel);
  }
  .payment-mobile-signals__item {
    display: inline-flex;
    align-items: center;
    padding: var(--jg-space-xs) var(--jg-space-sm);
    border-radius: var(--jg-radius-pill);
    font-size: var(--jg-font-size-meta);
    font-weight: var(--jg-font-weight-medium);
    line-height: var(--jg-line-height-tight);
  }
  .payment-mobile-signals__item--success { background: var(--jg-color-bg-success-soft); color: var(--jg-status-success-ink); }
  .payment-mobile-signals__item--warning { background: var(--jg-color-bg-warning-soft); color: var(--jg-status-warning-ink); }
  .payment-mobile-signals__item--danger { background: var(--jg-color-bg-danger-soft); color: var(--jg-color-danger); }
  .payment-mobile-signals__item--default { background: var(--jg-color-bg-subtle); color: var(--jg-color-text-secondary); }
  .payment-detail-page--review .detail-navigation { padding-inline: 0; }
  .action-grid,
  .action-fields { grid-template-columns: minmax(0, 1fr); }
}

.payment-action-section { display: grid; gap: var(--jg-space-lg); }

.payment-execution-cta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.payment-execution-cta > div { display: grid; gap: var(--jg-space-xs); }
.payment-execution-cta strong { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); }
.payment-execution-cta span { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.payment-inline-approval-wrap {
  grid-column: 1 / -1;
  min-width: 0;
  outline: none;
  scroll-margin-top: calc(
    var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset) +
      var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)
  );
}

@media (max-width: 767px) {
  .payment-inline-approval-wrap {
    scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg));
  }
}
.payment-plan-banner-actions { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); }
.table-panel { padding: 0; }
.table-panel .section-heading { padding: var(--jg-space-lg); margin: 0; border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); }
.payment-nowrap {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.payment-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
}
</style>
