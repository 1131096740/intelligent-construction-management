<template>
  <JgApprovalDetailShell
    :class="[
      'contract-detail-page',
      'jg-responsive-detail',
      { 'contract-detail-page--has-mobile-approval': Boolean(contractDetail && contractReviewActionEnabled()) }
    ]"
    :loading="detailLoading && !contractDetail"
    loading-label="正在读取合同详情"
    loading-description="正在读取合同、审批、归档、结算与付款关联信息，请稍候。"
    :skeleton-tab-count="contractDetailTabs.length"
  >
    <template #header>
      <div class="detail-back-bar">
        <t-button
          variant="text"
          size="small"
          @click="goBackToContractList"
        >
          ← 返回合同工作台
        </t-button>
      </div>
      <JgDetailHeader
      :business-code="contractDetailHeaderView.businessCode"
      :title="contractDetailHeaderView.title"
      :status="contractDetailHeaderView.status"
      :status-tone="contractDetailHeaderView.statusTone"
      :owner="contractDetailHeaderView.owner"
      :current-node="contractDetailHeaderView.currentNode"
      :next-step="contractDetailHeaderView.nextStep"
      :requested-amount="contractDetailHeaderView.amount"
      amount-label="合同金额"
      :primary-action-label="contractHeaderPrimaryActionLabel"
      :primary-action-disabled="detailLoading || Boolean(contractDetail?.historyReadOnly)"
      @primary-action="openPrimaryAction"
    >
      <template #actions>
        <t-button
          v-if="canInitiateContractPayment"
          :theme="contractHeaderPrimaryActionLabel ? 'default' : 'primary'"
          :variant="contractHeaderPrimaryActionLabel ? 'outline' : 'base'"
          @click="openPaymentWorkbench"
        >
          发起付款
        </t-button>
        <t-tooltip
          v-if="isEffectiveContract"
          :content="archiveBundleDisabledReason"
          :disabled="!archiveBundleDisabledReason"
        >
          <t-button
            variant="outline"
            :disabled="Boolean(archiveBundleDisabledReason)"
            :loading="archiveBundleBusy"
            @click="openArchiveBundleDialog"
          >
            一键打包电子归档 (ZIP)
          </t-button>
        </t-tooltip>
        <t-button
          v-if="canGenerateCounterpartyStatement"
          variant="outline"
          @click="counterpartyStatementDialog = true"
        >
          生成《工程款对账单》
        </t-button>
        <t-button
          v-if="contractDetail?.richBodyLifecycle?.status === 'effective'"
          variant="outline"
          @click="router.push('/合同台账')"
        >
          前往合同台账查看
        </t-button>
        <JgActionButton
          v-if="contractDetailChainLinksView.length"
          variant="text"
          :disabled="detailLoading || !contractDetail"
          :disabled-reason="detailLoading ? '正在读取合同详情，请稍候' : !contractDetail ? '合同详情尚未加载' : ''"
          @click="openAuditTab"
        >
          审计记录
        </JgActionButton>
      </template>
      </JgDetailHeader>
    </template>

    <div
      v-if="contractDetail"
      class="contract-heading-facts"
      aria-label="项目与合同分类"
    >
      <span v-if="contractProject">{{ contractProject }}</span>
      <t-tag
        v-if="contractTypeBadges?.categoryLabel"
        variant="light"
      >
        {{ contractTypeBadges.categoryLabel }}
      </t-tag>
      <JgStatusTag
        v-if="contractTypeBadges?.settlementBadge"
        :label="contractTypeBadges.settlementBadge.label"
        :tone="contractTypeBadges.settlementBadge.tone"
        size="small"
      />
      <t-tag
        v-if="contractRelationship"
        theme="primary"
        variant="light"
      >
        {{ contractRelationship }}
      </t-tag>
    </div>

    <t-alert
      v-if="v2LifecycleLocked"
      theme="warning"
      title="当前存在待核对的盖章/归档办理记录"
      message="请前往「凭证资料」页签核对本次办理结果或按原请求继续，核对完成前暂不可发起新操作。"
    >
      <template #operation>
        <t-button
          size="small"
          variant="outline"
          @click="focusContractEvidenceTab"
        >
          前往凭证资料核对
        </t-button>
      </template>
    </t-alert>

    <t-alert
      v-if="v2LastReturnedArchiveReview"
      theme="warning"
      :title="`上次双签归档已由 ${v2LastReturnedArchiveReview.reviewedByName} 退回补正`"
      :message="v2LastReturnedArchiveReview.returnReason || '请核对双方签章原件后重新上传提交主管确认'"
    >
      <template #operation>
        <t-button
          size="small"
          variant="outline"
          @click="focusContractEvidenceTab"
        >
          前往补正上传
        </t-button>
      </template>
    </t-alert>

    <div
      v-if="showLegacyDebtDeductStrip && legacyDebtSummary"
      class="legacy-debt-deduct-strip"
      data-testid="contract-legacy-debt-deduct-strip"
    >
      <div class="legacy-debt-deduct-strip__info">
        <strong>老项目旧欠抵扣口径：</strong>
        <span>
          纸面已结 ¥{{ formatLedgerMoney(legacyDebtSummary.paperSettledYuan) }}
          − 抵扣老项目旧欠 ¥{{ formatLedgerMoney(legacyDebtSummary.confirmedOffsetYuan) }}
          = 本项目真实成本 ¥{{ formatLedgerMoney(legacyDebtSummary.realProjectCostYuan) }}
        </span>
        <t-tag
          v-if="legacyDebtSummary.pendingCount > 0"
          theme="warning"
          variant="light"
          size="small"
        >
          另有 {{ legacyDebtSummary.pendingCount }} 笔待复核（¥{{ formatLedgerMoney(legacyDebtSummary.pendingOffsetYuan) }}）
        </t-tag>
      </div>
      <div class="legacy-debt-deduct-strip__actions">
        <t-button
          v-if="legacyDebtSummary.confirmedCount > 0 || legacyDebtSummary.pendingCount > 0"
          size="small"
          variant="outline"
          @click="openContractLegacyDebtList"
        >
          查看抵扣明细
        </t-button>
        <t-button
          v-if="legacyDebtSummary.canCreate"
          size="small"
          theme="primary"
          variant="outline"
          @click="openCreateContractLegacyDebt"
        >
          发起老项目旧欠抵扣
        </t-button>
      </div>
    </div>

    <t-dialog
      v-model:visible="archiveBundleDialog"
      attach="body"
      header="打包电子归档"
      confirm-btn="确认打包下载"
      cancel-btn="取消"
      :confirm-loading="archiveBundleBusy"
      :close-on-overlay-click="false"
      @confirm="downloadArchiveBundle"
    >
      <p>确认打包下载「{{ contractDetailHeaderView.title }}」的合同档案？</p>
      <t-alert
        v-if="archiveBundleError"
        theme="error"
        :message="archiveBundleError"
      />
    </t-dialog>

    <ContractCounterpartyStatementDialog
      v-if="canGenerateCounterpartyStatement && contractDetail"
      v-model:visible="counterpartyStatementDialog"
      :contract-key="contractDetail.id"
    />

    <BusinessFeedback
      v-if="v2ConfirmedRefreshWarning"
      state="success"
      title="本次办理结果已核对"
      :description="v2ConfirmedRefreshWarning"
    />

    <BusinessFeedback
      v-if="contractDetailError"
      :state="loadErrorState"
      :title="loadErrorState === 'permission' ? '当前账号无权查看此合同' : '合同详情读取失败'"
      :description="contractDetailError"
      action-label="重新加载"
      @action="reloadContractDetail"
    />

    <BusinessFeedback
      v-if="archiveActionMessage"
      :state="actionFeedbackState"
      :title="actionFeedbackState === 'success' ? '操作已完成' : '操作未完成'"
      :description="archiveActionMessage"
    />

    <template v-if="contractDetail">
      <JgApprovalRiskSummaryCard
        v-if="!isContractFundsSummaryRestricted"
        business-type="contract"
        :business-id="contractDetail.contractId || contractDetail.id"
        :refresh-key="`${contractDetail.contractVersionId}:${contractDetailVersionStatus}`"
      />
      <JgContractDiffView
        :contract-id="contractDetail.contractId || contractDetail.id"
        :target-version-id="contractDetail.contractVersionId"
        :refresh-key="`${contractDetail.contractVersionId}:${contractDetailVersionStatus}`"
      />
      <t-alert
        v-if="contractDetail.historyReadOnly"
        theme="info"
        title="已结束申请的只读历史"
        message="此申请保留审批、文件和审计历史；不能修改、提交、重新生成文件或重新办理。"
      />
      <t-alert
        v-if="visibleDirectPaymentCostReminder"
        theme="warning"
        title="直接付款合同已实付，尚未完全确认项目成本"
        data-testid="contract-direct-payment-cost-reminder"
      >
        <div>
          <div>{{ visibleDirectPaymentCostReminder.message }}</div>
          <div>
            已实付 {{ formatCentsDisplay(visibleDirectPaymentCostReminder.paidCents) }} ·
            已确认成本 {{ formatCentsDisplay(visibleDirectPaymentCostReminder.confirmedWorkCompletionCents) }} ·
            未确认成本 {{ formatCentsDisplay(visibleDirectPaymentCostReminder.unconfirmedPaidCents) }}
          </div>
        </div>
        <template
          v-if="visibleDirectPaymentCostReminder.canRegisterWorkCompletion"
          #operation
        >
          <t-button
            size="small"
            variant="outline"
            data-testid="contract-go-work-completion-btn"
            @click="scrollToWorkCompletionSection"
          >
            前往履约登记与确认
          </t-button>
        </template>
      </t-alert>
      <ApprovalRejectionBanner
        business-type="contract_version"
        :business-id="contractDetail.contractVersionId"
        :active="['draft', 'approval_rejected', 'rejected', 'returned', 'returned_to_applicant'].includes(contractDetailVersionStatus ?? '')"
        :refresh-key="`${contractDetail.contractVersionId}:${contractDetailVersionStatus}`"
      />
      <MultiDutySmsStatusPanel
        v-if="auth.user?.id && !contractDetail.historyReadOnly"
        :key="`${auth.user.id}:${contractDetail.contractVersionId}:${contractDetail.richBodyLifecycle?.status ?? ''}`"
        :show-empty="Boolean(contractDetail.simpleForm || contractDetail.richBodyLifecycle)"
        domain="contracts"
        :business-id="contractDetail.contractVersionId"
      />

      <JgDetailTabs
        v-model="activeTab"
        :tabs="visibleContractDetailTabs"
      />

      <section
        v-if="activeTab === 'overview'"
        class="tab-content"
        aria-label="合同概览"
      >
        <ContractDetailOverviewSection
          :contract-summary="contractSummary"
          :base-info="contractOverviewBaseInfoView"
          :notion-bill-rows="contractDetail.notionBill?.rows ?? []"
          :bill-columns="billColumns"
          :bill-totals="billTotals"
          :extra-clauses-text="contractDetail.simpleForm?.extraClausesText ?? ''"
          :document-groups="documentGroups"
          :inline-gallery-items="contractInlineGalleryItems"
          :document-preview="documentPreview"
          :document-busy="Boolean(documentBusy || archiveActionBusy)"
          @open-document="openContractDocument"
          @close-preview="closeDocumentPreview"
        />

        <section
          v-if="isEffectiveContract && !contractDetail.historyReadOnly"
          class="content-panel content-panel--plain"
        >
          <header class="section-heading">
            <h2>合同变更与完工</h2>
          </header>
          <div
            v-if="canDraftSupplement || contractDetail.typeCorrectionContext"
            class="jg-responsive-actions"
            role="group"
            aria-label="合同变更与补充协议"
          >
            <template v-if="canDraftSupplement">
              <t-button
                variant="outline"
                :loading="supplementBusy"
                @click="openSupplementWorkbench"
              >
                起草变更或补充协议（在线送审）
              </t-button>
              <SignedContractChanges
                :version-id="contractDetail.contractVersionId"
                :disabled="detailLoading"
                :open-requested="route.query.signedChange === '1'"
                @reviewed="onContractSubcomponentReviewed('contract_signed_change', $event.changeId, $event.decision)"
              />
              <EffectiveContractTaxFacts
                :version-id="contractDetail.contractVersionId"
                @reviewed="onContractSubcomponentReviewed('contract_tax_fact_revision', $event.revisionId, $event.decision)"
              />
            </template>
            <EffectiveContractTypeCorrection
              :contract-id="contractDetail.contractId || contractDetail.id"
              :version-id="contractDetail.contractVersionId"
              :context="contractDetail.typeCorrectionContext"
              :disabled="detailLoading"
              @corrected="reloadContractDetail()"
            />
          </div>
          <div
            id="contract-work-completion-anchor"
            ref="workCompletionAnchorRef"
            tabindex="-1"
          >
            <ContractWorkCompletionSection
              :key="contractDetail.contractVersionId"
              :version-id="contractDetail.contractVersionId"
              @reviewed="onContractSubcomponentReviewed('contract_work_completion', $event.entryId, $event.decision)"
            />
          </div>
        </section>
      </section>

      <section
        v-else-if="activeTab === 'process'"
        class="tab-content"
        aria-label="合同流程办理"
      >
        <section
          v-if="hasContractProcessActions"
          class="content-panel"
        >
          <header class="section-heading">
            <h2>待办操作</h2>
          </header>

          <div class="action-grid">
            <div
              v-if="contractReviewActionEnabled()"
              id="contract-inline-approval-panel"
              ref="inlineApprovalSectionRef"
              tabindex="-1"
              class="contract-inline-approval-wrap"
            >
              <JgInlineApprovalPanel
                ref="inlineApprovalPanelRef"
                :reset-key="contractApprovalPanelResetKey"
                v-model:comment="contractArchiveForm.approvalComment"
                v-model:self-review-reason="contractArchiveForm.selfReviewReason"
                v-model:confirmation-password="contractArchiveForm.selfReviewPassword"
                title="合同审批"
                :node-label="contractDetailHeaderView.currentNode !== '-' ? contractDetailHeaderView.currentNode : ''"
                :next-step-hint="
                  ownerContractRisk?.requiresExplicitConfirmation
                    ? '通过前请先核对并勾选确认业主主合同风险提示；审批通过不代表合同已经生效。'
                    : '审批意见和结果写入完整流程记录；审批通过不代表合同已经生效。'
                "
                :busy="archiveActionBusy === 'reviewApproval'"
                :error="contractReviewInlineError"
                :error-code="contractReviewInlineErrorCode"
                :extra-validation-error="contractReviewExtraValidationError"
                comment-placeholder="驳回时必须填写原因"
                :show-approve="true"
                approve-label="通过"
                :approve-confirm-text="
                  ownerContractRisk?.requiresExplicitConfirmation
                    ? `${ownerContractRisk.message} 确认通过合同审批？通过后将推进到用章、归档环节。`
                    : '确认通过合同审批？通过后将推进到下一审批节点或用章、归档环节。'
                "
                approve-confirm-btn="确认通过"
                :show-return="false"
                :show-reject="true"
                reject-label="驳回"
                :reject-require-confirm="true"
                reject-confirm-text="驳回后本轮合同审批终止，驳回原因会写入审批记录，确认驳回？"
                reject-confirm-btn="确认驳回"
                :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
                :requires-self-review="requiresContractSelfReviewConfirmation"
                @approve="confirmContractReviewApprove"
                @reject="confirmContractReviewReject"
                @clear-error="clearContractReviewInlineError"
              >
                <template
                  v-if="
                    (ownerContractRisk && (ownerContractRisk.status !== 'clear' || ownerContractRisk.message.includes('无固定总价'))) ||
                      ownerContractRisk?.requiresExplicitConfirmation
                  "
                  #extra
                >
                  <t-alert
                    v-if="ownerContractRisk && (ownerContractRisk.status !== 'clear' || ownerContractRisk.message.includes('无固定总价'))"
                    theme="warning"
                    :title="ownerContractRisk.status === 'clear' ? '无固定总价敞口合同风险提示' : '业主主合同风险'"
                    :message="ownerContractRisk.message"
                  />
                  <label
                    v-if="ownerContractRisk?.requiresExplicitConfirmation"
                    class="action-field action-field--wide"
                  >
                    <t-checkbox v-model="contractArchiveForm.ownerContractRiskConfirmed">
                      我已核对业主主合同缺失或超额风险，并确认继续通过本次合同终审
                    </t-checkbox>
                  </label>
                </template>
              </JgInlineApprovalPanel>
            </div>

            <div
              v-if="isContractActionEnabled('submit_approval') && !contractDetail.canEditInSimpleWorkbench"
              class="action-group"
            >
              <div class="action-title">
                <strong>合同送审</strong>
                <span>前往合同工作台完成送审提交</span>
              </div>
              <t-alert
                v-if="!contractReviewActionEnabled() && ownerContractRisk && (ownerContractRisk.status !== 'clear' || ownerContractRisk.message.includes('无固定总价'))"
                theme="warning"
                :title="ownerContractRisk.status === 'clear' ? '无固定总价敞口合同风险提示' : '业主主合同风险'"
                :message="ownerContractRisk.message"
              />
              <div
                class="jg-responsive-actions"
                role="group"
                aria-label="合同送审操作"
              >
                <t-button
                  theme="primary"
                  @click="goToContractWorkbenchSubmission"
                >
                  前往合同工作台提交
                </t-button>
              </div>
            </div>

            <div
              v-if="showContractAssistanceActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>审批辅助</strong>
                <span>撤回、转审和委托分别保留记录</span>
              </div>
              <label
                v-if="isContractActionEnabled('transfer_approval') || isContractActionEnabled('delegate_approval')"
                class="action-field action-field--wide"
              >
                <span>目标处理人 <b aria-hidden="true">*</b></span>
                <t-select
                  v-model="contractArchiveForm.assignmentUserId"
                  :options="assignmentUserOptions"
                  :loading="assignmentUsersLoading"
                  placeholder="选择目标处理人"
                  @focus="ensureAssignmentUsersLoaded"
                  @popup-visible-change="handleAssignmentUsersPopup"
                />
              </label>
              <div class="action-buttons action-buttons--end">
                <t-button
                  v-if="contractWithdrawalActionEnabled()"
                  variant="outline"
                  :loading="archiveActionBusy === 'withdrawApproval'"
                  @click="requestContractWithdrawal"
                >
                  撤回
                </t-button>

                <t-button
                  v-if="isContractActionEnabled('transfer_approval')"
                  :theme="buttonTheme('transfer_approval')"
                  :variant="buttonVariant('transfer_approval')"
                  :loading="archiveActionBusy === 'transferApproval'"
                  @click="requestContractAssignment('transfer')"
                >
                  转审
                </t-button>
                <t-button
                  v-if="isContractActionEnabled('delegate_approval')"
                  :theme="buttonTheme('delegate_approval')"
                  :variant="buttonVariant('delegate_approval')"
                  :loading="archiveActionBusy === 'delegateApproval'"
                  @click="requestContractAssignment('delegate')"
                >
                  委托
                </t-button>
              </div>
              <p
                v-if="stagedFinalAssociation"
                class="action-field-hint"
              >
                已安全上传最终版，业务关联尚未完成；仅可对内容版本 C{{ stagedFinalAssociation.documentContentRevision }} 重试，不会重复上传。
              </p>
            </div>

            <div
              v-if="showContractSealActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>签署材料与归档文件</strong>
              </div>
              <div class="action-buttons action-buttons--end">
                <t-button
                  v-if="signingMaterialChangeActionEnabled()"
                  theme="danger"
                  variant="outline"
                  :loading="archiveActionBusy === 'signingMaterialChange'"
                  @click="requestSigningMaterialChange"
                >
                  申报签署内容实质变化（退回重审）
                </t-button>
                <t-button
                  v-if="isContractActionEnabled('generate_pdf_archive')"
                  :theme="buttonTheme('generate_pdf_archive')"
                  :variant="buttonVariant('generate_pdf_archive')"
                  :loading="archiveActionBusy === 'pdf'"
                  @click="submitContractPdfGeneration"
                >
                  生成归档文件
                </t-button>
              </div>
            </div>
          </div>
        </section>
        <section
          v-if="contractReviewActionEnabled() && contractInlineGalleryItems.length"
          class="content-panel"
          aria-label="审批核对合同文件与附件"
        >
          <header class="section-heading">
            <div>
              <h2>审批核对合同文件与附件（{{ contractInlineGalleryItems.length }} 份）</h2>
              <p>合同正文、盖章扫描件、资质附件与归档件直接展示在此，方便核对后审批。</p>
            </div>
          </header>
          <JgInlineFileGallery
            :items="contractInlineGalleryItems"
            preview-reason="合同审批资料在线预览"
            download-reason="合同审批资料下载"
          />
        </section>
      </section>

      <ContractDetailVersionsTab
        v-else-if="activeTab === 'versions'"
        :versions="contractChangeVersionRows"
        :payment-term-stages="contractPaymentTermStagesView"
        :notice="contractNotice"
        @show-notice="showContractNotice"
      />

      <template v-else-if="activeTab === 'funds'">
        <ContractDetailFundsTab
          :summary="contractSettlementPaymentView.summary"
          :calculation-note="contractSettlementPaymentView.calculationNote"
          :fund-timeline="contractFundTimelineView"
          :settlement-rows="contractSettlementPaymentView.settlementRows"
          :payment-rows="contractSettlementPaymentView.paymentRows"
          @open-chain-link="openChainLink"
        />
        <ContractInvoiceReceiptSection
          v-if="showContractInvoiceReceiptSection"
          :contract-id="contractDetail.contractId || contractDetail.id"
          :paid-total-cents="contractSettlementPaymentView.paidTotalCents ?? null"
          :settled-total-cents="contractSettlementPaymentView.settledTotalCents ?? null"
          :counterparty-name="contractCounterpartyName"
          :user-role-keys="auth.user?.roleKeys"
          @changed="reloadContractDetail"
        />
      </template>

      <section
        v-else-if="activeTab === 'audit'"
        class="tab-content"
        aria-label="合同关联与审计"
      >
        <section
          v-if="contractDetailChainLinksView.length"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>关联记录</h2>
              <p>从当前合同进入结算、付款、归档和审计台账。</p>
            </div>
          </header>
          <div class="chain-links">
            <JgBusinessRecordLink
              v-for="link in contractDetailChainLinksView"
              :key="link.to"
              :to="link.to"
              :label="link.label"
              :new-tab="true"
            />
          </div>
        </section>
      </section>

      <section
        v-show="activeTab === 'evidence'"
        class="tab-content"
        aria-label="合同凭证资料"
      >
        <ContractSignedArchiveSection
          v-if="showDirectV2SignedArchiveSection"
          ref="directV2SectionRef"
          :detail="contractDetail"
          :actor-user-id="auth.user?.id"
          :route-contract-id="routeContractId()"
          :external-busy="Boolean(archiveActionBusy)"
          :contract-category-label="contractTypeBadges?.categoryLabel"
          :settlement-badge="contractTypeBadges?.settlementBadge ?? null"
          @completed="onV2SigningCompleted"
          @lock="v2LifecycleLocked = $event"
          @attention-required="onV2AttentionRequired"
        />
        <ContractSignedArchiveDualReviewSection
          v-if="showDualV2SignedArchiveSection"
          ref="dualV2SectionRef"
          :detail="contractDetail"
          :actor-user-id="auth.user?.id"
          :contract-id="routeContractId()"
          :external-busy="Boolean(archiveActionBusy)"
          :downloading-file-id="downloadingV2PendingFileId"
          :contract-category-label="contractTypeBadges?.categoryLabel"
          :settlement-badge="contractTypeBadges?.settlementBadge ?? null"
          @completed="onV2DualArchiveCompleted"
          @download-pending-file="onDownloadV2PendingArchiveFile"
        />
        <section
          v-if="showContractEvidenceActions"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>归档办理</h2>
            </div>
          </header>
          <div class="action-grid">
            <div
              v-if="isContractActionEnabled('upload_final_contract')"
              class="action-group"
            >
              <div class="action-title">
                <strong>{{ displayContractActionLabel('upload_final_contract') }}</strong>
                <span>选择、拖拽或粘贴线下签署盖章后的最终原件（PDF、DOCX 或图片扫描件），自动暂存并预览</span>
              </div>
              <div class="action-field action-field--wide">
                <span>双方最终版原件 <b aria-hidden="true">*</b></span>
                <JgFileUploader
                  v-model="contractFinalUploaderItems"
                  variant="dropzone"
                  :max="1"
                  :accept="FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :max-bytes="FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.limitBytes"
                  :upload="uploadFinalContractScanFile"
                  :disabled="archiveActionBusy === 'finalUpload'"
                  :loading="archiveActionBusy === 'finalUpload'"
                  select-button-text="选择双方最终版原件"
                  :hint="`支持 ${FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.acceptText}，${FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.limitText}；拖入或粘贴后自动上传预览`"
                  preview-reason="双方最终版合同原件在线预览"
                  download-reason="双方最终版合同原件下载"
                  @remove="handleFinalContractUploaderRemove"
                />
              </div>
              <t-checkbox v-model="finalUploadConfirmedAll">
                我已核对双方签字盖章、骑缝章、签署日期完整，正文与附件页序无误，且与审批定稿一致
              </t-checkbox>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('upload_final_contract')"
                  :variant="buttonVariant('upload_final_contract')"
                  :loading="archiveActionBusy === 'finalUpload'"
                  :disabled="hasPendingFinalContractUpload"
                  @click="requestFinalContractUpload"
                >
                  {{ displayContractActionLabel('upload_final_contract') }}
                </t-button>
              </div>
            </div>

            <div
              v-if="isContractActionEnabled('confirm_final_contract') || isContractActionEnabled('return_final_contract')"
              class="action-group"
            >
              <div class="action-title">
                <strong>双方最终版复核</strong>
                <span>归档确认与资料补正分开记录</span>
              </div>
              <t-checkbox
                v-if="isContractActionEnabled('confirm_final_contract')"
                v-model="finalArchiveConfirmedAll"
              >
                我已核对双方最终版签章、骑缝章、签署日期及页序完整，确认归档后合同版本正式生效
              </t-checkbox>
              <div class="action-buttons action-buttons--end">
                <t-button
                  v-if="isContractActionEnabled('return_final_contract')"
                  theme="danger"
                  variant="outline"
                  :loading="archiveActionBusy === 'finalReturn'"
                  @click="requestFinalContractCorrection"
                >
                  {{ displayContractActionLabel('return_final_contract') }}
                </t-button>
                <t-button
                  v-if="isContractActionEnabled('confirm_final_contract')"
                  :theme="buttonTheme('confirm_final_contract')"
                  :variant="buttonVariant('confirm_final_contract')"
                  :loading="archiveActionBusy === 'finalConfirm'"
                  @click="requestFinalContractConfirmation"
                >
                  {{ displayContractActionLabel('confirm_final_contract') }}
                </t-button>
              </div>
            </div>

            <div
              v-if="isContractActionEnabled('upload_archive')"
              class="action-group"
            >
              <div class="action-title">
                <strong>上传盖章合同</strong>
                <span>选择、拖拽或粘贴盖章合同扫描件后将自动上传并生成待确认归档件</span>
              </div>
              <div class="action-field action-field--wide">
                <span>盖章合同文件 <b aria-hidden="true">*</b></span>
                <JgFileUploader
                  v-model="contractArchiveUploaderItems"
                  variant="compact"
                  :max="1"
                  :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :max-bytes="CORE_ARCHIVE_UPLOAD_POLICY.limitBytes"
                  :upload="uploadAndAssociateContractArchiveFile"
                  :disabled="archiveActionBusy === 'upload'"
                  :loading="archiveActionBusy === 'upload'"
                  :cleanup-unlinked-on-remove="false"
                  select-button-text="选择盖章合同文件"
                  :hint="`支持 ${CORE_ARCHIVE_UPLOAD_POLICY.acceptText}，${CORE_ARCHIVE_UPLOAD_POLICY.limitText}；拖入或粘贴即自动提交归档件`"
                  preview-reason="合同盖章归档件在线预览"
                  download-reason="合同盖章归档件下载"
                />
              </div>
            </div>

            <div
              v-if="isContractActionEnabled('confirm_archive')"
              class="action-group"
            >
              <div class="action-title">
                <strong>主管确认归档</strong>
                <span>确认后当前合同版本生效</span>
              </div>
              <t-alert
                v-if="pendingArchiveEffect"
                theme="warning"
                title="合同变更归档生效确认"
              >
                <div class="archive-effect-confirmation">
                  <span>合同 v{{ pendingArchiveEffect.versionNo }} 将替代合同 v{{ pendingArchiveEffect.effect.replacesVersionNo }}。</span>
                  <span>替代前金额：¥{{ centsTextToYuanText(pendingArchiveEffect.effect.beforeAmountCents) }}。</span>
                  <span>替代后金额：¥{{ centsTextToYuanText(pendingArchiveEffect.effect.afterAmountCents) }}。</span>
                  <span>历史结算和付款继续引用原合同版本，不会被改写。</span>
                </div>
              </t-alert>
              <div class="action-field action-field--wide">
                <span>待确认归档件 <b aria-hidden="true">*</b></span>
                <JgInlineFileGallery
                  v-if="confirmArchiveGalleryItems.length"
                  :items="confirmArchiveGalleryItems"
                  pdf-preview-mode="dialog"
                  preview-reason="合同归档确认在线预览归档件"
                  download-reason="合同归档确认下载归档件"
                />
                <t-select
                  v-if="contractArchiveRecordOptions.length > 1"
                  v-model="contractArchiveForm.archiveFileId"
                  :options="contractArchiveRecordOptions"
                  size="small"
                  placeholder="存在多份待确认归档件，可切换核对"
                />
              </div>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('confirm_archive')"
                  :variant="buttonVariant('confirm_archive')"
                  :loading="archiveActionBusy === 'confirm'"
                  @click="requestContractArchiveConfirmation"
                >
                  确认合同归档
                </t-button>
              </div>
            </div>
          </div>
        </section>

        <section
          v-if="contractEvidenceFilesView.length || !hasActiveV2PostApprovalPanel"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>归档资料</h2>
            </div>
          </header>
          <JgAttachmentPanel
            v-if="contractEvidenceFilesView.length"
            :files="contractEvidenceFilesView"
          />
          <JgResultState
            v-else
            empty-title="暂无归档资料"
            empty-description="盖章合同上传并归档生效后，将在此显示归档原件状态和下载能力。"
          />
        </section>
      </section>
      <ApprovalProgressPanel
        business-type="contract_version"
        :business-id="contractDetail.contractVersionId"
        :post-approval-business-type="contractPostApprovalBusinessType"
        :post-approval-preset="contractPostApprovalPreset"
        :collapsible="showContractSealProgress || showContractArchiveProgress"
        :default-collapsed="showContractSealProgress || showContractArchiveProgress"
        :section-title="(showContractSealProgress || showContractArchiveProgress) ? '合同审批进度（历史阶段）' : '完整审批进度'"
        :refresh-key="`${contractDetail.contractVersionId ?? ''}:${contractDetail.lifecycleUpdatedAt ?? ''}:${contractDetail.draftRevision ?? ''}:${contractDetail.contractLifecycleStage ?? ''}:${contractDetail.approvalTimeline.length ?? 0}:${contractDetailVersionStatus ?? ''}:${contractDetail.v2Lifecycle?.status === 'ready' ? contractDetail.v2Lifecycle.state : ''}:${contractDetail.v2Lifecycle?.status === 'ready' ? (contractDetail.v2Lifecycle.pendingArchiveReview?.submittedAt ?? '') : ''}`"
        @loaded="handleContractApprovalFlowLoaded"
      />
      <ApprovalProgressPanel
        v-if="showContractSealProgress"
        business-type="contract_seal"
        :business-id="contractDetail.contractVersionId"
        :document-business-id="contractDetail.sealTask?.id"
        :collapsible="collapseContractSealProgress"
        :default-collapsed="collapseContractSealProgress"
        :section-title="collapseContractSealProgress ? '用印审批进度（历史阶段）' : '用印审批进度'"
        :refresh-key="`seal:${contractDetail.contractVersionId ?? ''}:${contractDetail.sealTask?.id ?? ''}:${contractDetailVersionStatus ?? ''}:${contractDetail.lifecycleUpdatedAt ?? ''}`"
      />
      <ApprovalProgressPanel
        v-if="showContractArchiveProgress"
        business-type="contract_archive"
        :business-id="contractDetail.contractVersionId"
        section-title="归档复核进度"
        :refresh-key="`archive:${contractDetail.contractVersionId ?? ''}:${contractDetailVersionStatus ?? ''}:${contractDetail.lifecycleUpdatedAt ?? ''}`"
      />
    </template>

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'withdrawal' && contractWithdrawalActionEnabled()"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :loading="archiveActionBusy === 'withdrawApproval'"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmContractWithdrawal"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'archiveConfirm' && isContractActionEnabled('confirm_archive')"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-password="sensitiveAction.requirePassword"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmContractArchiveAction"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'finalUpload' && isContractActionEnabled('upload_final_contract')"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmFinalContractUpload"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'finalReturn' && isContractActionEnabled('return_final_contract')"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmFinalContractReturn"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'finalConfirm' && isContractActionEnabled('confirm_final_contract')"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmFinalContractConfirmation"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'transfer' && isContractActionEnabled('transfer_approval')"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmContractTransfer"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'delegate' && isContractActionEnabled('delegate_approval')"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :loading="Boolean(archiveActionBusy)"
      :error="sensitiveAction.error"
      :error-code="sensitiveAction.errorCode"
      @confirm="confirmContractDelegate"
    />

    <SensitiveActionDialog
      v-if="signingMaterialChangeActionEnabled()"
      v-model="signingMaterialChangeDialogVisible"
      title="确认申报签署内容实质变化？"
      description="确认后将失效当前签署文件、取消本轮用章任务并退回草稿，合同必须重新保存和重新审批；历史记录不会删除。"
      confirm-text="确认退回重审"
      confirm-theme="danger"
      require-reason
      reason-label="实质变化原因"
      :loading="archiveActionBusy === 'signingMaterialChange'"
      :error="signingMaterialChangeDialogError"
      @confirm="confirmSigningMaterialChange"
    />

    <template #mobile-sticky>
      <JgMobileStickyActionBar
        :visible="Boolean(contractDetail && contractReviewActionEnabled())"
        :hidden-by-target="inlineApprovalInView"
        summary-label="合同审批办理"
        primary-label="去审批通过"
        secondary-label="去填写驳回"
        :primary-loading="archiveActionBusy === 'reviewApproval'"
        :secondary-loading="archiveActionBusy === 'reviewApproval'"
        @primary="scrollToContractApprovalPanel()"
        @secondary="scrollToContractApprovalPanel()"
      />
    </template>
  </JgApprovalDetailShell>
</template>

<script setup lang="ts">
import type { ContractSigningCompletion } from "./use-contract-signed-archive";
import ContractDetailFundsTab from "./components/ContractDetailFundsTab.vue";
import ContractCounterpartyStatementDialog from "./components/ContractCounterpartyStatementDialog.vue";
import ContractInvoiceReceiptSection from "./components/ContractInvoiceReceiptSection.vue";
import ContractDetailOverviewSection, {
  type ContractOverviewDocument
} from "./components/ContractDetailOverviewSection.vue";
import ContractDetailVersionsTab from "./components/ContractDetailVersionsTab.vue";
import EffectiveContractTaxFacts from "./EffectiveContractTaxFacts.vue";
import EffectiveContractTypeCorrection from "./EffectiveContractTypeCorrection.vue";
import SignedContractChanges from "./SignedContractChanges.vue";
import ContractWorkCompletionSection from "./ContractWorkCompletionSection.vue";
import ContractSignedArchiveSection from "./ContractSignedArchiveSection.vue";
import ContractSignedArchiveDualReviewSection from "./ContractSignedArchiveDualReviewSection.vue";
import { CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS, type ContractDetailReadModel } from "@jiangkong/shared-domain";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import JgContractDiffView from "../../components/JgContractDiffView.vue";
import {
  useContinuousApprovalStore,
  type ContinuousApprovalCompletionContext
} from "../../stores/continuous-approval.store";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import { useElementInViewport } from "../../composables/useElementInViewport";
import { toastSuccess } from "../../lib/feedback-toast";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import type { UploadFile } from "tdesign-vue-next";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { downloadContractArchiveBundle, getArchiveBundleCapability } from "../../api/archive-bundle.api";
import { fetchSimpleContractFile, type ContractDetailResponse } from "../../api/contract-detail.api";
import { extractApiErrorCode, formatUnknownApiError } from "../../api/error-message";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import { fetchContractCounterpartyScan, fetchContractRichBodyPdfBlob } from "../../api/contract-workbench.api";
import {
  confirmContractArchive,
  confirmMutuallySignedContract,
  downloadPrivateFileByTicket,
  delegateContractApproval,
  executeContractApprovalWithdrawalAction,
  executeContractApprovalReviewAction,
  executeContractSigningMaterialChange,
  fetchApprovalDelegationUserOptions,
  fetchContractDetail,
  fetchContractLifecycleLedger,
  generateContractPdfArchive,
  saveBlob,
  getPrivateFileDownloadTicketCapability,
  prepareContractApprovalWithdrawalAction,
  prepareContractApprovalReviewAction,
  returnMutuallySignedContractForCorrection,
  transferContractApproval,
  uploadContractArchiveFile,
  uploadMutuallySignedContract,
  uploadPrivateFile
} from "../../api/core-flow-read.api";
import type {
  ContractApprovalWithdrawalActionContext,
  ContractApprovalWithdrawalCoordinates,
  ContractApprovalOwnerRiskSnapshot,
  ContractApprovalReviewActionContext,
  ContractApprovalReviewActionDecision,
  ContractSigningMaterialChangeActionContext
} from "../../api/core-flow-read.api";
import {
  ContractApprovalReviewResultUnknownError,
  ContractApprovalWithdrawalResultUnknownError
} from "../../lib/contract-approval-result";
import { ContractSigningMaterialChangeResultUnknownError } from "../../lib/contract-signing-material-change-result";
import { useAuthStore } from "../../auth/auth.store";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgAttachmentPanel from "../../components/JgAttachmentPanel.vue";
import JgDetailTabs from "../../components/JgDetailTabs.vue";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgFileUploader, { type JgFileUploadResult, type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import {
  CORE_ARCHIVE_UPLOAD_POLICY,
  FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY
} from "../../components/file-upload-policy.config";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { centsTextToYuanText, formatCentsDisplay, formatYuanDisplay } from "../../lib/money";
import {
  buildContractDetailHeader,
  buildContractFundTimeline,
  canGenerateCounterpartyStatementEligibility,
  canRequestContractChangeEligibility,
  contractActionLabel,
  contractDetailTabs,
  contractOverviewBaseInfo,
  contractSettlementBlockMessage,
  formatContractDetailYuan,
  matchesContractIdentity,
  normalizeAndFilterContractChainLinks,
  resolveContractDetailTypeBadges,
  resolveContractHeaderNextStep,
  simpleContractRelationshipLabel,
  simpleContractSummary
} from "./contract-detail.config";
import {
  contractApprovalRouteText,
  contractChangeTypeLabel,
  normalizeContractChangeVersions,
  type NormalizedContractChangeVersion
} from "./contract-change.state";
import { contractVersionStatusLabel, formatContractVersionLabel } from "./contract-labels";
import {
  fetchContractLegacyDebtOffsetSummary,
  type ContractLegacyDebtOffsetSummaryResponse
} from "../../api/core-flow-read.api";

function formatLedgerMoney(value: string | null | undefined): string {
  return formatYuanDisplay(value, { currencyPrefix: "" });
}

async function transferContractApprovalWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof transferContractApproval>[1]
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("transfer_approval");
  if (!operationAllowed) throw new Error("当前用户不能转审合同");
  return transferContractApproval(contractVersionId, body);
}

async function delegateContractApprovalWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof delegateContractApproval>[1]
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("delegate_approval");
  if (!operationAllowed) throw new Error("当前用户不能委托合同审批");
  return delegateContractApproval(contractVersionId, body);
}

async function uploadContractArchivePrivateFileWithCapability(
  contractId: string,
  contractVersionId: string,
  file: Blob,
  fileName: string
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("upload_archive");
  if (!operationAllowed) throw new Error("当前用户不能上传合同归档文件");
  return uploadPrivateFile(file, fileName);
}

async function associateContractArchiveFileWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof uploadContractArchiveFile>[1]
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("upload_archive");
  if (!operationAllowed) throw new Error("当前用户不能关联合同归档文件");
  return uploadContractArchiveFile(contractVersionId, body);
}

async function confirmContractArchiveWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof confirmContractArchive>[1]
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("confirm_archive");
  if (!operationAllowed) throw new Error("当前用户不能确认合同归档");
  return confirmContractArchive(contractVersionId, body);
}

async function generateContractPdfArchiveWithCapability(
  contractId: string,
  contractVersionId: string
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("generate_pdf_archive");
  if (!operationAllowed) throw new Error("当前用户不能生成合同归档文件");
  return generateContractPdfArchive(contractVersionId);
}

async function uploadContractFinalPrivateFileWithCapability(
  contractId: string,
  contractVersionId: string,
  file: Blob,
  fileName: string,
  expectedContent: DocumentContentCoordinates
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("upload_final_contract");
  if (!operationAllowed) throw new Error("当前用户不能上传合同最终版文件");
  const currentContent = documentContentCoordinatesFromValues(
    capability.documentContentRevision,
    capability.documentContentFingerprint
  );
  const documentContentMatches = sameDocumentContent(
    currentContent,
    expectedContent
  );
  if (!documentContentMatches) {
    throw new Error("合同文书内容已变化，请重新选择双方最终版原件");
  }
  return uploadPrivateFile(file, fileName);
}

async function associateContractFinalFileWithCapability(
  contractId: string,
  contractVersionId: string,
  staged: StagedFinalAssociation
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("upload_final_contract");
  if (!operationAllowed) throw new Error("当前用户不能关联合同最终版文件");
  const currentContent = documentContentCoordinatesFromValues(
    capability.documentContentRevision,
    capability.documentContentFingerprint
  );
  const documentContentMatches = sameDocumentContent(
    currentContent,
    staged
  );
  if (!documentContentMatches) {
    throw new Error("合同文书内容已变化，已暂存文件不再对应当前内容");
  }
  if (!Number.isInteger(capability.draftRevision) || Number(capability.draftRevision) < 1) {
    throw new Error("合同聚合修订坐标缺失，请刷新后重试");
  }
  const sourceRevision = Number(capability.draftRevision);
  return uploadMutuallySignedContract(contractVersionId, {
    ...staged.declaration,
    fileId: staged.fileId,
    sourceRevision
  });
}

async function returnContractFinalFileWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof returnMutuallySignedContractForCorrection>[1]
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("return_final_contract");
  if (!operationAllowed) throw new Error("当前用户不能退回合同最终版");
  return returnMutuallySignedContractForCorrection(contractVersionId, body);
}

async function confirmContractFinalFileWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof confirmMutuallySignedContract>[1]
) {
  const capability = await fetchContractDetail(contractId);
  // The detail endpoint accepts either the immutable UUID or the display code.
  // Its `id` is intentionally the display code, so the server-issued version
  // identity is the stable alias-independent preflight coordinate.
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("confirm_final_contract");
  if (!operationAllowed) throw new Error("当前用户不能确认合同最终版");
  return confirmMutuallySignedContract(contractVersionId, body);
}

async function downloadContractPrivateFileByTicket<TDelivery extends "preview-blob" | undefined = undefined>(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1],
  delivery?: TDelivery
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前用户不能访问该合同文件");
  return downloadPrivateFileByTicket(fileId, body, delivery);
}

type SensitiveActionKind =
  | "archiveConfirm"
  | "withdrawal"
  | "transfer"
  | "delegate"
  | "fileDownload"
  | "formalFileDownload"
  | "formalFilePreview"
  | "finalUpload"
  | "finalReturn"
  | "finalConfirm";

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
  targetFileId: string;
  targetRouteContractId: string;
  targetContractVersionId: string;
  targetFormalFileId: string;
  error: string;
  errorCode: string | null;
}

interface SigningMaterialChangeSubmissionContext
  extends ContractSigningMaterialChangeActionContext {
  submissionToken: number;
  reason: string;
}

type ContractReviewDialogContext = Pick<
  ContractApprovalReviewActionContext,
  | "routeContractId"
  | "contractId"
  | "contractVersionId"
  | "expectedContractUpdatedAt"
  | "expectedApprovalInstanceId"
  | "expectedNodeIndex"
  | "expectedApprovalUpdatedAt"
  | "expectedParallelApprovalEpoch"
  | "decision"
  | "ownerContractRisk"
>;

interface ContractWithdrawalDialogContext
  extends ContractApprovalWithdrawalCoordinates {
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  routeContractId: string;
  contractId: string;
  contractVersionId: string;
}

const route = useRoute();
function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyContractContinuousApprovalCompleted(
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      businessType: "contract_version",
      businessId: contractDetail.value?.contractVersionId || routeContractId(),
      routeFullPath: route.fullPath,
      ...context
    },
    { userId: auth.user?.id }
  );
}

async function checkContractActionStolenError(
  error: unknown,
  context: ContinuousApprovalCompletionContext
) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return { handledAsStolen: false, errorMessage: formatUnknownApiError(error, "未知错误") };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    businessType: "contract_version",
    businessId: contractDetail.value?.contractVersionId || routeContractId(),
    routeFullPath: route.fullPath,
    ...context
  });
}
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const router = useRouter();
const auth = useAuthStore();
const contractDetail = ref<ContractDetailResponse | null>(null);
const contractReviewCapability = ref<ContractDetailReadModel | null>(null);
const contractLifecycleAvailableActions = shallowRef<
  ContractDetailReadModel["availableActions"] | null
>(null);
const contractLifecycleAvailableActionKeys = shallowRef<string[] | null>(null);
const detailLoading = ref(false);
const contractDetailError = ref("");
const VALID_CONTRACT_DETAIL_TABS = new Set(contractDetailTabs.map((item) => item.value));
function resolveInitialContractDetailTab(): string {
  const raw = Array.isArray(route.query?.tab) ? route.query.tab[0] : route.query?.tab;
  return typeof raw === "string" && VALID_CONTRACT_DETAIL_TABS.has(raw) ? raw : "overview";
}
const activeTab = ref(resolveInitialContractDetailTab());
const normalizedChangeVersions = ref<NonNullable<ReturnType<typeof normalizeContractChangeVersions>>>([]);
let detailRequestId = 0;
let signingMaterialChangeSubmissionToken = 0;
let contractReviewSubmissionToken = 0;
let contractReviewDialogGeneration = 0;
let contractReviewOperationId = 0;
let contractReviewInFlight: Promise<boolean> | null = null;
let contractReviewResultUnknown = false;
const confirmedOwnerContractRiskSnapshot = shallowRef<ContractApprovalOwnerRiskSnapshot | null>(null);
const contractReviewInlineError = ref("");
const contractReviewInlineErrorCode = ref<string | null>(null);
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const workCompletionAnchorRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  reset: () => void;
  completeDecision: (outcome?: InlineApprovalDecisionOutcome) => void;
} | null>(null);
let lastSyncedApprovalFlowKey = "";
let contractWithdrawalSubmissionToken = 0;
let contractWithdrawalDialogGeneration = 0;
let contractWithdrawalOperationId = 0;
let contractWithdrawalDialogContext: ContractWithdrawalDialogContext | null = null;
let contractWithdrawalInFlight: Promise<boolean> | null = null;
let contractWithdrawalResultUnknown = false;
const finalConfirmationOptions = [
  { value: "firstPartySignedOrStamped", label: "我方签字或签章已完成" },
  { value: "companySealCompleted", label: "对应我方公司公章已加盖" },
  { value: "crossPageSealCompleted", label: "多页文件骑缝章已完成" },
  { value: "signingDateCompleted", label: "签署日期已填写" },
  { value: "onlyPermittedSignatureChanges", label: "审批后仅发生允许的签署信息变化" },
  { value: "documentOrderConfirmed", label: "正文、附件、授权书和签署页顺序完整" }
] as const;
const finalConfirmationKeys = finalConfirmationOptions.map((item) => item.value);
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
const archiveActionBusy = ref("");
type ContractDocument = ContractOverviewDocument;

const documentBusy = ref(false);
const documentPreview = ref<{ name: string; url: string; blob?: Blob | null; type: "pdf" | "image"; objectUrl: boolean } | null>(null);
const archiveBundleDialog = ref(false);
const counterpartyStatementDialog = ref(false);
const archiveBundleBusy = ref(false);
const archiveBundleError = ref("");
const supplementBusy = ref(false);

function closeDocumentPreview() {
  if (documentPreview.value?.objectUrl) URL.revokeObjectURL(documentPreview.value.url);
  documentPreview.value = null;
}

watch(() => [routeContractId(), routeVersionId(), contractDetail.value?.contractVersionId, auth.user?.id],
  (next, previous) => {
    if (next.every((value, index) => value === previous[index])) return;
    closeDocumentPreview();
    archiveBundleDialog.value = false;
    counterpartyStatementDialog.value = false;
    archiveBundleError.value = "";
  }, { flush: "sync" }
);

async function openContractDocument(file: ContractDocument, download: boolean) {
  const versionId = contractDetail.value?.contractVersionId;
  const actor = auth.user?.id;
  const routeId = routeContractId();
  if (!versionId || documentBusy.value || archiveActionBusy.value) return;
  if (file.source === "formal") {
    if (download) await requestFormalFileDownload(file.id);
    else await requestFormalFilePreview({ id: file.id, available: Boolean(file.previewType) });
    return;
  }
  documentBusy.value = true;
  const current = () => routeId === routeContractId() &&
    versionId === contractDetail.value?.contractVersionId && actor === auth.user?.id;
  try {
    let blob: Blob;
    let name = file.name;
    if (file.source === "body") {
      const result = await fetchContractRichBodyPdfBlob(versionId, download);
      blob = result.blob;
      name = result.fileName === "合同正文.pdf" ? `《${contractDetailHeaderView.value.title}》-合同正文.pdf` : result.fileName;
    } else if (file.source === "scan") {
      blob = await fetchContractCounterpartyScan(versionId, file.id);
    } else {
      blob = await fetchSimpleContractFile(versionId, file.id, download);
    }
    if (!current()) return;
    if (download) {
      saveBlob(blob, name);
      toastSuccess("文件已开始下载");
    } else {
      closeDocumentPreview();
      documentPreview.value = {
        name, url: URL.createObjectURL(blob), blob, type: blob.type.startsWith("image/") ? "image" : "pdf", objectUrl: true
      };
    }
  } catch (error) {
    if (current()) setActionError(error, "读取合同文件失败，请重试");
  } finally {
    documentBusy.value = false;
  }
}

const directV2SectionRef = ref<{
  openSealDialog: () => void;
  openArchiveModal: () => void;
} | null>(null);
const dualV2SectionRef = ref<{
  openUploadModal: () => void;
  openDirectorReviewModal: () => void;
} | null>(null);
const v2LifecycleLocked = ref(false);
const downloadingV2PendingFileId = ref<string | null>(null);
const v2LastReturnedArchiveReview = computed(() => {
  const lifecycle = contractDetail.value?.v2Lifecycle;
  if (!lifecycle || lifecycle.status !== "ready" || lifecycle.state !== "pending_archive") {
    return null;
  }
  return lifecycle.lastReturnedArchiveReview ?? null;
});
function focusContractEvidenceTab() {
  activeTab.value = "evidence";
  scrollToTabContent();
}
function onV2AttentionRequired() {
  focusContractEvidenceTab();
}
const v2ConfirmedReceipt = ref<(ContractSigningCompletion & { routeContractId: string }) | null>(null);
const v2ConfirmedRefreshWarning = computed(() => {
  const receipt = v2ConfirmedReceipt.value;
  if (!receipt || !contractDetailError.value || receipt.actor !== auth.user?.id || receipt.routeContractId !== routeContractId()) return "";
  return receipt.kind === "archive" ? "归档结果已核对成功，合同详情暂未刷新，请重试读取。"
    : receipt.kind === "seal" ? "盖章完成结果已核对，合同详情暂未刷新，请重试读取。"
      : "已核对原盖章任务由其他人员完成，合同详情暂未刷新，请重试读取。";
});
async function onV2SigningCompleted(completion: ContractSigningCompletion) {
  if (completion.actor !== auth.user?.id || completion.versionId !== contractDetail.value?.contractVersionId) return;
  v2ConfirmedReceipt.value = { ...completion, routeContractId: routeContractId() };
  toastSuccess(
    completion.kind === "archive"
      ? "双方签章原件已归档，合同已正式生效"
      : completion.kind === "seal"
        ? "已确认我方线下盖章完成，可通知合同员上传双方签章原件"
        : "已核对盖章完成结果"
  );
  await reloadContractDetail();
  await notifyContractContinuousApprovalCompleted({
    action: completion.kind,
    businessType: "contract_version",
    businessId: completion.versionId
  });
}
watch(() => [auth.user?.id, route.params.contractId, route.query.versionId], () => { v2ConfirmedReceipt.value = null; });
watch(() => contractDetail.value?.contractVersionId, versionId => {
  if (versionId && v2ConfirmedReceipt.value && versionId !== v2ConfirmedReceipt.value.versionId) v2ConfirmedReceipt.value = null;
});
const retiredContractSealActions = new Set(["approve_seal", "complete_seal"]);
const legacySigningActions = new Set(["upload_archive", "upload_final_contract", "confirm_archive", "confirm_final_contract", "return_final_contract", "report_signing_material_change", "generate_pdf_archive"]);
const showDualV2SignedArchiveSection = computed(() => {
  const lifecycle = contractDetail.value?.v2Lifecycle;
  if (!lifecycle || lifecycle.status !== "ready") return false;
  return lifecycle.state === "pending_archive_confirm" ||
    (lifecycle.state === "pending_archive" && lifecycle.archiveMode !== "direct_self_confirm");
});
const showDirectV2SignedArchiveSection = computed(() =>
  Boolean(contractDetail.value?.v2Lifecycle) && !showDualV2SignedArchiveSection.value
);
const hasActiveV2PostApprovalPanel = computed(() => {
  const lifecycle = contractDetail.value?.v2Lifecycle;
  if (!lifecycle) return false;
  if (lifecycle.status === "unavailable") return true;
  return lifecycle.state !== "archived";
});
async function onV2DualArchiveCompleted(completion?: {
  kind?: "archive_submitted" | "archive_confirmed" | "archive_returned" | "archive_withdrawn";
}) {
  const versionId = contractDetail.value?.contractVersionId || routeContractId();
  if (completion?.kind === "archive_submitted") {
    toastSuccess("双方签章原件已提交，等待合同部主管确认归档");
  } else if (completion?.kind === "archive_confirmed") {
    toastSuccess("已确认双方签章原件归档，合同已正式生效");
  } else if (completion?.kind === "archive_returned") {
    toastSuccess("已退回双方签章原件，待合同员补正后重新上传");
  } else if (completion?.kind === "archive_withdrawn") {
    toastSuccess("已撤回归档提交，可重新上传双方签章原件");
  }
  await reloadContractDetail();
  await notifyContractContinuousApprovalCompleted({
    action: completion?.kind || "v2_dual_archive",
    businessType: "contract_version",
    businessId: versionId
  });
}

async function onContractSubcomponentReviewed(
  businessType: string,
  businessId: string,
  action: string
) {
  await reloadContractDetail();
  await notifyContractContinuousApprovalCompleted({
    action,
    businessType,
    businessId
  });
}
async function onDownloadV2PendingArchiveFile(fileId: string) {
  downloadingV2PendingFileId.value = fileId;
  try {
    await downloadContractPrivateFileByTicket(fileId, {
      downloadReason: "合同归档复核下载双方签章原件",
      accessMode: "download"
    });
    toastSuccess("文件已开始下载");
  } catch (error) {
    archiveActionMessageTone.value = "danger";
    archiveActionMessage.value = formatUnknownApiError(error, "下载待审核双方签章原件失败");
  } finally {
    if (downloadingV2PendingFileId.value === fileId) {
      downloadingV2PendingFileId.value = null;
    }
  }
}
const v2SigningActions = new Set(["confirm_seal_v2", "archive_signed_v2", "submit_archive_v2", "confirm_archive_v2", "return_archive_v2"]);
const signingMaterialChangeDialogVisible = ref(false);
const signingMaterialChangeDialogError = ref("");
const signingMaterialChangeDialogContext = ref<
  ContractSigningMaterialChangeActionContext | null
>(null);
const archiveActionMessage = ref("");
const archiveActionMessageTone = ref<"success" | "danger">("success");
const contractFileDownloadAction = ref<{
  key: "create_private_file_download_ticket";
  enabled: boolean;
} | null>(null);
const contractFileDownloadTargetId = ref("");
let contractFileDownloadCapabilityRequestId = 0;
const contractNotice = ref("");
const contractArchiveUploadFiles = ref<UploadFile[]>([]);
const contractArchiveUploaderItems = ref<JgUploaderFileItem[]>([]);
const contractFinalUploadFiles = ref<UploadFile[]>([]);
const contractFinalUploaderItems = ref<JgUploaderFileItem[]>([]);
type StagedFinalAssociation = {
  fileId: string;
  contractVersionId: string;
  documentContentRevision: number;
  documentContentFingerprint: string;
  declaration: ReturnType<typeof finalDeclarationPayload>;
};
type DocumentContentCoordinates = Pick<
  StagedFinalAssociation,
  "documentContentRevision" | "documentContentFingerprint"
>;
function documentContentCoordinatesFromValues(
  documentContentRevision: unknown,
  documentContentFingerprint: unknown
): DocumentContentCoordinates {
  if (
    !Number.isInteger(documentContentRevision) ||
    Number(documentContentRevision) < 1 ||
    typeof documentContentFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/u.test(documentContentFingerprint)
  ) {
    throw new Error("合同文书内容坐标缺失，请刷新后重试");
  }
  return {
    documentContentRevision: Number(documentContentRevision),
    documentContentFingerprint
  };
}
function documentContentCoordinates(
  detail: ContractDetailReadModel | null
): DocumentContentCoordinates {
  if (!detail) {
    throw new Error("合同文书内容坐标缺失，请刷新后重试");
  }
  return documentContentCoordinatesFromValues(
    detail.documentContentRevision,
    detail.documentContentFingerprint
  );
}
function formalDocumentContentCoordinates(
  file: NonNullable<ContractDetailReadModel["formalFiles"]>[number]
): DocumentContentCoordinates | null {
  return Number.isInteger(file.documentContentRevision) &&
    Number(file.documentContentRevision) > 0 &&
    typeof file.documentContentFingerprint === "string" &&
    /^[a-f0-9]{64}$/u.test(file.documentContentFingerprint)
    ? {
        documentContentRevision: Number(file.documentContentRevision),
        documentContentFingerprint: file.documentContentFingerprint
      }
    : null;
}
function sameDocumentContent(
  left: DocumentContentCoordinates | null,
  right: DocumentContentCoordinates | null
) {
  return Boolean(
    left &&
    right &&
    left.documentContentRevision === right.documentContentRevision &&
    left.documentContentFingerprint === right.documentContentFingerprint
  );
}
const stagedFinalAssociations = ref<Record<string, StagedFinalAssociation>>({});
const stagedFinalAssociation = computed(() => {
  const contractVersionId = contractDetail.value?.contractVersionId;
  return contractVersionId ? stagedFinalAssociations.value[contractVersionId] ?? null : null;
});
const finalUploadConfirmations = ref<string[]>([]);
const finalArchiveConfirmations = ref<string[]>([]);
const finalUploadConfirmedAll = computed<boolean>({
  get: () => finalConfirmationKeys.every((key) => finalUploadConfirmations.value.includes(key)),
  set: (checked) => {
    finalUploadConfirmations.value = checked ? [...finalConfirmationKeys] : [];
  }
});
const finalArchiveConfirmedAll = computed<boolean>({
  get: () => finalConfirmationKeys.every((key) => finalArchiveConfirmations.value.includes(key)),
  set: (checked) => {
    finalArchiveConfirmations.value = checked ? [...finalConfirmationKeys] : [];
  }
});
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
  targetFileId: "",
  targetRouteContractId: "",
  targetContractVersionId: "",
  targetFormalFileId: "",
  error: "",
  errorCode: null
});
const contractArchiveForm = reactive({
  archiveFileId: "",
  assignmentUserId: "",
  approvalComment: "",
  selfReviewReason: "",
  selfReviewPassword: "",
  ownerContractRiskConfirmed: false,
});

const contractDetailMetaView = computed(() => contractDetail.value?.meta ?? []);
const contractBaseInfoView = computed(() => contractDetail.value?.baseInfo ?? []);
const contractOverviewBaseInfoView = computed(() => contractOverviewBaseInfo(contractBaseInfoView.value));
function sanitizeDisplayBusinessCode(raw: string | null | undefined, fallback = "—"): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return fallback;
  if (/^seed[-_]/iu.test(trimmed)) return fallback;
  if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(trimmed)) return fallback;
  return trimmed;
}

const contractDetailHeaderView = computed(() => {
  const routeCode = sanitizeDisplayBusinessCode(routeContractId(), "—");
  if (!contractDetail.value) {
    return {
      businessCode: routeCode,
      title: contractDetailError.value ? "合同详情暂不可用" : "正在加载合同详情",
      status: contractDetailError.value ? "读取失败" : "加载中",
      statusTone: contractDetailError.value ? "danger" as const : "default" as const,
      owner: "-",
      currentNode: "-",
      nextStep: "-",
      amount: "-"
    };
  }
  const header = buildContractDetailHeader(
    routeCode,
    contractDetail.value.title,
    contractDetailMetaView.value,
    contractBaseInfoView.value
  );
  const form = contractDetail.value.simpleForm;
  const v2 = contractDetail.value.v2Lifecycle;
  let status = header.status === "合同状态未读取" && contractDetailVersionStatus.value
    ? contractVersionStatusLabel(contractDetailVersionStatus.value)
    : header.status;
  let statusTone = header.statusTone;
  let currentNode = header.currentNode;
  let nextStep = resolveContractHeaderNextStep(
    header.nextStep,
    contractSettlementBlockMessageView.value
  );
  if (v2?.status === "ready") {
    if (v2.state === "pending_seal") {
      status = "待盖章";
      statusTone = "warning";
      currentNode = "综合部确认盖章";
      nextStep = v2.sealAction?.enabled
        ? "请点击右上角「确认已盖章」完成我方线下盖章确认"
        : "待综合部主管确认我方线下盖章，盖章完成后即可由项目合同员上传双方签章原件";
    } else if (v2.state === "pending_archive") {
      const canUploadNow = v2.archiveMode === "direct_self_confirm"
        ? Boolean(v2.archiveAction?.enabled)
        : Boolean(v2.submitArchiveAction?.enabled);
      status = "待上传双签件";
      statusTone = "warning";
      currentNode = "上传双方签章原件";
      nextStep = canUploadNow
        ? "请点击右上角「上传双方签章原件」（支持 PDF 或图片）"
        : "待本项目合同员上传双方签章原件，请将双签扫描件交由项目合同员上传";
    } else if (v2.state === "pending_archive_confirm") {
      status = "待归档确认";
      statusTone = "warning";
      currentNode = "合同部主管归档确认";
      nextStep = v2.confirmArchiveAction?.enabled
        ? "请点击右上角「确认归档并生效」核对原件并归档"
        : "双方签章原件已提交，等待合同部主管核对确认归档";
    }
  }
  const hasSupplementEffectiveAmount = contractBaseInfoView.value.some(
    (item) => item.label === "原版本合同金额"
  );
  const simpleFormAmount = form
    ? hasSupplementEffectiveAmount
      ? header.amount
      : form.contractTypeKey !== "change_supplement" && form.amountNature === "uncapped"
        ? "无固定总价"
        : form.amountYuan !== null
          ? formatContractDetailYuan(Math.round(form.amountYuan * 100) / 100)
          : header.amount
    : header.amount;
  const fallbackPerson =
    latestApprovalFlow.value?.currentHandlerNames?.filter(Boolean).join("、") ||
    latestApprovalFlow.value?.handlerName ||
    latestApprovalFlow.value?.applicantName ||
    latestApprovalFlow.value?.applicant?.name ||
    "";
  const resolvedOwner = header.owner === "-" || /^[\u4e00-\u9fa5]{2,8}(?:部|中心|组)$/u.test(header.owner)
    ? [fallbackPerson, header.owner !== "-" ? header.owner : ""].filter(Boolean).join(" · ") || header.owner
    : header.owner;
  return {
    ...header,
    businessCode: form?.contractNo || sanitizeDisplayBusinessCode(header.businessCode, "—"),
    title: form?.contractName || header.title,
    status,
    statusTone,
    owner: resolvedOwner,
    currentNode,
    nextStep,
    amount: simpleFormAmount
  };
});
usePageTitle(
  () =>
    contractDetail.value
      ? buildRecordPageTitle({
          code: contractDetailHeaderView.value.businessCode,
          name: contractDetailHeaderView.value.title,
          fallback: "合同详情"
        })
      : "合同详情",
  { fallback: "合同详情" }
);
const contractProject = computed(() => contractBaseInfoView.value.find(item => item.label === "项目")?.value);
const contractTypeBadges = computed(() =>
  resolveContractDetailTypeBadges({
    contractTypeKey: contractDetail.value?.contractTypeKey,
    settlementMode: contractDetail.value?.settlementMode,
    simpleForm: contractDetail.value?.simpleForm,
    baseInfo: contractBaseInfoView.value,
    meta: contractDetailMetaView.value
  })
);
const contractRelationship = computed(() =>
  simpleContractRelationshipLabel(contractDetail.value?.simpleForm?.contractRelationship) ||
  contractDetailMetaView.value.find(item => item.label === "合同分类")?.value
);
const billTotals = computed(() => {
  const bill = contractDetail.value?.notionBill;
  if (!bill?.rows.length) return [];
  return [
    ["不含税合价合计", bill.totalAmountExclTaxYuan],
    ["税金合计", bill.totalTaxAmountYuan],
    ["含税合价合计", bill.totalAmountInclTaxYuan ?? bill.totalAmountYuan]
  ].flatMap(([label, amount]) => typeof amount === "number" ? [{ label: String(label), value: formatContractDetailYuan(amount) }] : []);
});
const contractSummary = computed(() => {
  if (!contractDetail.value?.simpleForm) return null;
  const summary = simpleContractSummary(
    contractDetail.value.simpleForm,
    contractBaseInfoView.value,
    {
      contractTypeKey: contractDetail.value.contractTypeKey,
      settlementMode: contractDetail.value.settlementMode
    }
  );
  return { ...summary, terms: [...summary.terms, ...billTotals.value] };
});
const visibleDirectPaymentCostReminder = computed(() => {
  const reminder = contractDetail.value?.directPaymentCostReminder;
  if (!reminder) return null;
  const raw = String(reminder.unconfirmedPaidCents ?? "").trim();
  if (!raw || raw === "0") return null;
  try {
    return BigInt(raw) > 0n ? reminder : null;
  } catch {
    return null;
  }
});
const contractDetailVersionStatus = computed(() => {
  const versionLabel = contractDetailMetaView.value.find(item => item.label === "当前版本")?.value;
  return contractDetail.value?.richBodyLifecycle?.status ??
    normalizedChangeVersions.value.find(version => versionLabel === `合同 v${version.versionNo}`)?.status;
});
const isEffectiveContract = computed(() =>
  contractDetailVersionStatus.value === "effective" ||
  contractDetail.value?.v2Lifecycle?.state === "archived" ||
  contractDetailMetaView.value.some(item => item.label === "当前状态" && item.value === "已生效")
);
const canDraftSupplement = computed(() => canRequestContractChangeEligibility(auth.user?.roleKeys ?? []));
const isUpstreamContract = computed(() => {
  const formRel = contractDetail.value?.simpleForm?.contractRelationship;
  if (formRel === "upward") return true;
  const label = contractRelationship.value ?? "";
  return label.includes("对上") || label.includes("业主");
});
const canGenerateCounterpartyStatement = computed(
  () =>
    isEffectiveContract.value &&
    !isUpstreamContract.value &&
    canGenerateCounterpartyStatementEligibility(auth.user?.roleKeys ?? [])
);
const showContractInvoiceReceiptSection = computed(
  () =>
    Boolean(contractDetail.value) &&
    isEffectiveContract.value &&
    !isUpstreamContract.value &&
    !contractDetail.value?.historyReadOnly &&
    !isContractFundsSummaryRestricted.value
);
const contractCounterpartyName = computed(
  () =>
    contractDetail.value?.counterpartyName ||
    contractBaseInfoView.value.find((item) => item.label === "相对方")?.value ||
    null
);
const canInitiateContractPayment = computed(() =>
  Boolean(
    contractDetail.value?.canCreatePayment &&
    contractDetail.value?.projectId &&
    !contractDetail.value?.historyReadOnly
  )
);
const billColumns = computed(() => (contractDetail.value?.notionBill?.columns ?? []).map((source, index) => ({
  colKey: `bill_${index}`, title: source.name, width: source.width || 140, source
})));
const contractPaymentTermStagesView = computed(
  () => contractDetail.value?.paymentTermStages ?? []
);
const contractSettlementBlockMessageView = computed(
  () => contractDetail.value?.settlementBlockMessage ?? contractSettlementBlockMessage
);
const contractSettlementPaymentView = computed(
  () => contractDetail.value?.settlementPayment ?? {
    summary: [],
    settlementRows: [],
    paymentRows: [],
    calculationNote: contractSettlementBlockMessage
  }
);
const isContractFundsSummaryRestricted = computed(() => {
  const sp = contractDetail.value?.settlementPayment;
  if (!sp) return false;
  return sp.summary.length === 0 && /不展示汇总余额|权限范围有限|权限受限/.test(sp.calculationNote ?? "");
});
const legacyDebtSummary = ref<ContractLegacyDebtOffsetSummaryResponse | null>(null);
const showLegacyDebtDeductStrip = computed(() => {
  const s = legacyDebtSummary.value;
  if (!s) return false;
  return s.confirmedCount > 0 || s.pendingCount > 0 || (isEffectiveContract.value && s.canCreate);
});
const LEGACY_DEBT_SUMMARY_ROLES = new Set([
  "comprehensive_director",
  "comprehensive_staff",
  "contract_director",
  "contract_staff",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);
watch(
  () => contractDetail.value?.contractId || contractDetail.value?.id,
  async (nextContractId) => {
    legacyDebtSummary.value = null;
    if (!nextContractId) return;
    const roleKeys = [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])];
    if (!roleKeys.some((role) => LEGACY_DEBT_SUMMARY_ROLES.has(role))) return;
    try {
      legacyDebtSummary.value = await fetchContractLegacyDebtOffsetSummary({
        contractId: nextContractId
      });
    } catch {
      legacyDebtSummary.value = null;
    }
  },
  { immediate: true }
);
function openContractLegacyDebtList() {
  if (!contractDetail.value) return;
  const qs = new URLSearchParams({
    ...(contractDetail.value.projectId ? { projectId: contractDetail.value.projectId } : {}),
    contractId: contractDetail.value.contractId || contractDetail.value.id
  });
  router.push(`/合同管理/老项目旧欠抵扣?${qs.toString()}`);
}
function openCreateContractLegacyDebt() {
  if (!contractDetail.value) return;
  const qs = new URLSearchParams({
    ...(contractDetail.value.projectId ? { projectId: contractDetail.value.projectId } : {}),
    contractId: contractDetail.value.contractId || contractDetail.value.id,
    sourceKind: "inside_contract"
  });
  router.push(`/合同管理/老项目旧欠抵扣/新建?${qs.toString()}`);
}
const contractFundTimelineView = computed(() => buildContractFundTimeline(
  contractSettlementPaymentView.value.settlementRows,
  contractSettlementPaymentView.value.paymentRows
));
const contractDetailChainLinksView = computed(() =>
  normalizeAndFilterContractChainLinks(
    contractDetail.value?.chainLinks ?? [],
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);
const contractChangeVersions = computed(() => normalizedChangeVersions.value);
const contractChangeVersionRows = computed(() => {
  const v2 = contractDetail.value?.v2Lifecycle;
  const isV2PendingArchiveConfirm =
    v2?.status === "ready" && v2.state === "pending_archive_confirm";
  const latestActiveIndex = contractChangeVersions.value.findIndex(
    (version) => version.status !== "abandoned"
  );
  return contractChangeVersions.value.map((version, index) => {
    const effectiveStatus =
      isV2PendingArchiveConfirm &&
      index === latestActiveIndex &&
      version.status === "seal_approved_pending_archive"
        ? "pending_archive_confirm"
        : version.status;
    return {
      versionNo: version.versionNo,
      versionLabel: formatContractVersionLabel(version.versionNo),
      reasonText: version.changeReason || changeTypeLabel(version.changeType),
      status: effectiveStatus,
      statusLabel: contractVersionStatusLabel(effectiveStatus),
      approvalRouteText: version.approvalRouteLabel || approvalRouteLabel(version.approvalRoute),
      archiveEffectText: archiveEffectText(version)
    };
  });
});
const pendingArchiveEffect = computed(() => {
  const latestVersion = normalizedChangeVersions.value[0];
  const version =
    latestVersion?.status === "abandoned"
      ? normalizedChangeVersions.value.find((item) => item.status !== "abandoned")
      : latestVersion;
  const canConfirm = contractDetail.value?.availableActions.some(
    (action) => action.key === "confirm_archive" && action.enabled
  );
  return canConfirm &&
    version?.status === "pending_archive_confirm" &&
    version?.archiveEffect?.status === "pending"
    ? { versionNo: version.versionNo, effect: version.archiveEffect }
    : null;
});
const contractArchiveRecordOptions = computed(() =>
  [...new Map((contractDetail.value?.archiveFiles ?? []).filter(file => file.archiveProtocolVersion !== 2).map(file => [file.archiveRecordId, file])).values()].map((file) => ({
    label: `${file.fileName}（${file.statusLabel}）`, value: file.archiveRecordId
  }))
);
const activeConfirmArchiveFile = computed(() => {
  const files = [
    ...new Map(
      (contractDetail.value?.archiveFiles ?? [])
        .filter((file) => file.archiveProtocolVersion !== 2)
        .map((file) => [file.archiveRecordId, file])
    ).values()
  ];
  if (files.length === 0) return null;
  return (
    files.find((file) => file.archiveRecordId === contractArchiveForm.archiveFileId) ??
    files[0]
  );
});
const confirmArchiveGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = activeConfirmArchiveFile.value;
  if (!file) return [];
  return [
    {
      id: `confirm-archive-${file.archiveRecordId}`,
      fileId: file.fileId,
      fileName: file.fileName,
      mimeType: file.mimeType || undefined,
      sizeBytes: file.sizeBytes,
      canDownload: file.canDownload,
      disabledReason: file.disabledReason,
      metaItems: [
        file.statusLabel,
        file.uploadedByName ? `上传人：${file.uploadedByName}` : ""
      ].filter(Boolean)
    }
  ];
});
const contractEvidenceFilesView = computed(() =>
  (contractDetail.value?.archiveFiles ?? []).map((file) => ({
    recordId: file.archiveProtocolVersion === 2 ? file.evidenceId ?? file.fileId : file.archiveRecordId,
    fileId: file.fileId,
    mimeType: file.mimeType,
    fileName: file.fileName,
    businessRef: contractDetail.value?.id ?? "当前合同",
    purpose: "合同归档件",
    sizeBytes: file.sizeBytes,
    statusLabel: file.statusLabel,
    uploadedByName: file.uploadedByName,
    uploadedAt: file.createdAt,
    confirmedByName: file.confirmedByName,
    confirmedAt: file.confirmedAt,
    canDownload: file.canDownload,
    disabledReason: file.disabledReason,
    auditHint: "下载前校验访问权限，并记录审计"
  }))
);
const activeApprovalOriginal = computed(() =>
  (contractDetail.value?.formalFiles ?? []).find((file) =>
    file.purpose === "approval_original" && file.status === "active"
  ) ?? null
);
const activeMutuallySignedFinal = computed(() =>
  (contractDetail.value?.formalFiles ?? []).find((file) =>
    file.purpose === "mutually_signed_final" && file.status === "active"
  ) ?? null
);
const contractActionByKey = computed(() =>
  new Map((contractLifecycleAvailableActions.value ?? []).map((action) => [action.key, action]))
);
type V2HeaderPrimaryActionKey =
  | "confirm_seal_v2"
  | "archive_signed_v2"
  | "submit_archive_v2"
  | "confirm_archive_v2";
const v2HeaderPrimaryAction = computed<{ key: V2HeaderPrimaryActionKey; label: string } | null>(() => {
  const detail = contractDetail.value;
  const v2 = detail?.v2Lifecycle;
  if (!detail || detail.historyReadOnly || v2LifecycleLocked.value || !v2 || v2.status !== "ready" || !v2.webWriteReleased) {
    return null;
  }
  if (v2.state === "pending_seal" && v2.sealAction?.enabled) {
    return { key: "confirm_seal_v2", label: "确认已盖章" };
  }
  if (v2.state === "pending_archive") {
    if (v2.archiveMode === "direct_self_confirm" && v2.archiveAction?.enabled) {
      return { key: "archive_signed_v2", label: "上传双方签章原件" };
    }
    if (v2.archiveMode !== "direct_self_confirm" && v2.submitArchiveAction?.enabled) {
      return { key: "submit_archive_v2", label: "上传双方签章原件" };
    }
  }
  if (v2.state === "pending_archive_confirm" && v2.confirmArchiveAction?.enabled) {
    return { key: "confirm_archive_v2", label: "确认归档并生效" };
  }
  return null;
});
const contractHeaderPrimaryAction = computed(() => {
  const primaryAction = contractDetail.value?.primaryAction;
  if (!primaryAction || retiredContractSealActions.has(primaryAction) ||
    contractDetail.value?.v2Lifecycle && (legacySigningActions.has(primaryAction) || v2SigningActions.has(primaryAction))) return null;
  const action = contractActionByKey.value.get(primaryAction);
  return action?.enabled ? action : null;
});
const contractHeaderPrimaryActionLabel = computed(() =>
  contractDetail.value?.canEditInSimpleWorkbench && !contractDetail.value.historyReadOnly
    ? "前往工作台修改并重提"
    : v2HeaderPrimaryAction.value
      ? v2HeaderPrimaryAction.value.label
      : contractHeaderPrimaryAction.value?.key === "submit_approval"
        ? "前往合同工作台提交"
        : contractHeaderPrimaryAction.value?.label
);
const requiresContractSelfReviewConfirmation = computed(
  () => {
    const capability = contractReviewCapability.value;
    const actions = capability?.availableActions.filter(
      (action) => action.key === "review_approval" && action.enabled
    ) ?? [];
    return Boolean(capability?.reviewApprovalContext) &&
      actions.length === 1 &&
      actions[0]?.requiresSelfReviewConfirmation === true;
  }
);
const ownerContractRisk = computed(
  () => contractReviewCapability.value?.ownerContractRisk ?? contractDetail.value?.ownerContractRisk ?? null
);
const contractApprovalPanelResetKey = computed(() => {
  const ctx =
    contractReviewCapability.value?.reviewApprovalContext ??
    contractDetail.value?.reviewApprovalContext;
  return [
    routeContractId(),
    contractDetail.value?.contractVersionId ?? "",
    ctx?.expectedApprovalInstanceId ?? "",
    ctx?.expectedNodeIndex ?? "",
    ctx?.expectedApprovalUpdatedAt ?? contractDetail.value?.lifecycleUpdatedAt ?? ""
  ].join(":");
});
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: () => Boolean(contractDetail.value && contractReviewActionEnabled() && activeTab.value === "process"),
  resetKey: () => `${routeContractId()}:${activeTab.value}:${contractApprovalPanelResetKey.value}`
});
const contractReviewExtraValidationError = computed(() => {
  const risk = ownerContractRisk.value;
  if (
    risk?.requiresExplicitConfirmation &&
    (
      !contractArchiveForm.ownerContractRiskConfirmed ||
      !sameContractReviewOwnerRisk(confirmedOwnerContractRiskSnapshot.value, risk)
    )
  ) {
    return "请先勾选确认业主主合同缺失或超额风险";
  }
  return "";
});

function clearContractReviewInlineError() {
  contractReviewInlineError.value = "";
  contractReviewInlineErrorCode.value = null;
}

function resetContractInlineApprovalState(outcome?: InlineApprovalDecisionOutcome) {
  contractArchiveForm.approvalComment = "";
  contractArchiveForm.selfReviewReason = "";
  contractArchiveForm.selfReviewPassword = "";
  contractArchiveForm.ownerContractRiskConfirmed = false;
  confirmedOwnerContractRiskSnapshot.value = null;
  clearContractReviewInlineError();
  if (outcome) {
    inlineApprovalPanelRef.value?.completeDecision(outcome);
  } else {
    inlineApprovalPanelRef.value?.reset();
  }
}

function isApprovalFlowTerminal(status: string | undefined): boolean {
  return Boolean(status && status !== "in_progress" && status !== "approval_pending");
}

function handleContractApprovalFlowLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (!flow) return;
  const currentVersionId = contractDetail.value?.contractVersionId;
  if (!currentVersionId || (flow.businessId && flow.businessId !== currentVersionId)) return;
  if (!contractReviewActionEnabled()) return;
  if (detailLoading.value || Boolean(archiveActionBusy.value)) return;
  const expectedApprovalInstanceId =
    contractReviewCapability.value?.reviewApprovalContext?.expectedApprovalInstanceId ??
    contractDetail.value?.reviewApprovalContext?.expectedApprovalInstanceId ??
    "";
  if (expectedApprovalInstanceId && flow.id && flow.id !== expectedApprovalInstanceId) return;
  if (!isApprovalFlowTerminal(flow.status) && flow.canHandle) return;
  const syncKey = `${currentVersionId}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.updatedAt ?? ""}:${flow.history?.length ?? 0}:${flow.canHandle ? 1 : 0}`;
  if (lastSyncedApprovalFlowKey === syncKey) return;
  lastSyncedApprovalFlowKey = syncKey;
  void reloadContractDetail();
}

watch(
  () => contractArchiveForm.ownerContractRiskConfirmed,
  (checked) => {
    confirmedOwnerContractRiskSnapshot.value = checked
      ? freezeContractReviewOwnerRisk(ownerContractRisk.value)
      : null;
    clearContractReviewInlineError();
  },
  { flush: "sync" }
);
watch(
  [
    () => contractArchiveForm.approvalComment,
    () => contractArchiveForm.selfReviewReason,
    () => contractArchiveForm.selfReviewPassword
  ],
  () => {
    clearContractReviewInlineError();
  }
);
const showContractAssistanceActions = computed(
  () => contractWithdrawalActionEnabled() ||
    isContractActionEnabled("transfer_approval") ||
    isContractActionEnabled("delegate_approval")
);
const showContractSealActions = computed(
  () => signingMaterialChangeActionEnabled() ||
    isContractActionEnabled("generate_pdf_archive")
);
const hasContractProcessActions = computed(
  () => Boolean(
    contractReviewActionEnabled() ||
    (isContractActionEnabled("submit_approval") && !contractDetail.value?.canEditInSimpleWorkbench) ||
    showContractAssistanceActions.value ||
    showContractSealActions.value
  )
);
const contractPostApprovalBusinessType = computed<"contract_post_approval" | undefined>(() => {
  const detail = contractDetail.value;
  if (!detail?.contractVersionId) return undefined;
  if (detail.v2Lifecycle || detail.richBodyLifecycle) {
    return "contract_post_approval";
  }
  return undefined;
});
const contractPostApprovalPreset = computed<"inside" | "outside" | "upward">(() => {
  const detail = contractDetail.value;
  if (detail?.v2Lifecycle?.status === "ready") {
    if (detail.v2Lifecycle.scope === "outside_original") return "outside";
    if (detail.v2Lifecycle.scope === "upward_original") return "upward";
  }
  const relationship = detail?.simpleForm?.contractRelationship;
  if (relationship === "affiliate") return "outside";
  if (relationship === "upward") return "upward";
  return "inside";
});
const showContractSealProgress = computed(() => {
  const detail = contractDetail.value;
  if (!detail?.contractVersionId || contractPostApprovalBusinessType.value) return false;
  if (detail.sealTask && !detail.v2Lifecycle) return true;
  const status = contractDetailVersionStatus.value ?? "";
  return ["approved_pending_seal", "in_seal"].includes(status);
});
const showContractArchiveProgress = computed(() => {
  const detail = contractDetail.value;
  if (!detail?.contractVersionId || contractPostApprovalBusinessType.value) return false;
  const status = contractDetailVersionStatus.value ?? "";
  return ["seal_approved_pending_archive", "pending_archive_confirm"].includes(status);
});
const collapseContractSealProgress = computed(() => {
  if (showContractArchiveProgress.value) return true;
  const detail = contractDetail.value;
  if (!detail?.sealTask || detail.v2Lifecycle) return false;
  const status = contractDetailVersionStatus.value ?? "";
  return detail.sealTask.status === "completed" && !["approved_pending_seal", "in_seal"].includes(status);
});
const visibleContractDetailTabs = computed(() =>
  contractDetailTabs.filter((tab) => {
    if (tab.value === "process") return hasContractProcessActions.value;
    if (tab.value === "audit") return contractDetailChainLinksView.value.length > 0;
    return true;
  })
);
watch(
  visibleContractDetailTabs,
  (tabs) => {
    if (!tabs.some((tab) => tab.value === activeTab.value)) {
      activeTab.value = "overview";
    }
  }
);
const showContractEvidenceActions = computed(
  () => isContractActionEnabled("upload_final_contract") ||
    isContractActionEnabled("return_final_contract") ||
    isContractActionEnabled("confirm_final_contract") ||
    isContractActionEnabled("upload_archive") ||
    isContractActionEnabled("confirm_archive")
);
const assignmentUserOptions = computed(() =>
  assignmentUsers.value.map((user) => ({ label: user.name, value: user.id }))
);
const selectedContractFinalFile = computed(() => {
  const legacyFile = selectedUploadFile(contractFinalUploadFiles.value);
  if (legacyFile) return legacyFile;
  const uploaderLocal = contractFinalUploaderItems.value[0]?.localFile;
  return uploaderLocal instanceof File ? uploaderLocal : null;
});
const hasPendingFinalContractUpload = computed(() =>
  contractFinalUploaderItems.value.some(
    (item) => item.uploadState === "uploading" || item.uploadState === "failed"
  )
);
function documentPreviewType(mimeType: string): ContractDocument["previewType"] {
  if (
    mimeType === "application/pdf" ||
    mimeType === "application/vnd.ms-excel" ||
    mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "pdf";
  }
  if (/^image\/(jpeg|png|webp)$/u.test(mimeType)) return "image";
}

function formalDocument(id: string, name: string, canDownload: boolean, mimeType?: string): ContractDocument {
  const inferredMimeType = /\.pdf$/iu.test(name) ? "application/pdf" : /\.(jpe?g|png|webp)$/iu.test(name) ? "image/jpeg" : "";
  return { id, name, source: "formal", canDownload, previewType: canDownload ? documentPreviewType(mimeType || inferredMimeType) : undefined };
}

const CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_SET = new Set<string>(CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS);
const canDownloadContractFilesByRole = computed(() =>
  (auth.user?.roleKeys ?? []).some((role) => CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_SET.has(role))
);
const canReadContractVersionFiles = computed(() => {
  const detail = contractDetail.value;
  if (!detail) return false;
  if (typeof detail.canReadVersionFiles === "boolean") {
    return detail.canReadVersionFiles;
  }
  return canDownloadContractFilesByRole.value;
});

function resolveContractFileCanDownload(
  file?: { canDownload?: boolean } | null,
  fallback = canReadContractVersionFiles.value
): boolean {
  if (file && typeof file.canDownload === "boolean") return file.canDownload;
  return fallback;
}

const documentGroups = computed(() => {
  const detail = contractDetail.value;
  if (!detail) return [];
  const bodyName = detail.richBody?.pdfFileName ?? detail.richBodyDocument?.pdfFileName;
  const bodyCanDownload = resolveContractFileCanDownload(
    detail.richBody as { canDownload?: boolean } | undefined,
    canReadContractVersionFiles.value
  );
  const body: ContractDocument[] = bodyName
    ? [{ id: "contract-body", name: bodyName, source: "body", canDownload: bodyCanDownload, previewType: "pdf" }]
    : [];
  const simpleDocument = (file: NonNullable<ContractDetailResponse["qualificationFiles"]>[number]): ContractDocument => ({
    id: file.id,
    name: file.originalName,
    source: "simple",
    canDownload: resolveContractFileCanDownload(file, canReadContractVersionFiles.value),
    previewType: documentPreviewType(file.mimeType)
  });
  const scans = (detail.counterpartyScans ?? []).map(simpleDocument);
  for (const file of detail.richBodyLifecycle?.counterpartySignedFiles ?? []) {
    if (!scans.some(scan => scan.id === file.fileId)) {
      scans.push({
        id: file.fileId,
        name: file.originalName,
        source: "scan",
        canDownload: resolveContractFileCanDownload(
          file as { canDownload?: boolean },
          canReadContractVersionFiles.value
        ),
        previewType: /\.(jpe?g|png|webp)$/iu.test(file.originalName) ? "image" : "pdf"
      });
    }
  }
  const original = activeApprovalOriginal.value;
  if (original && !scans.some(scan => scan.id === original.fileId)) {
    scans.push(
      formalDocument(
        original.fileId,
        original.fileName,
        resolveContractFileCanDownload(
          original as { canDownload?: boolean },
          canDownloadContractFilesByRole.value
        )
      )
    );
  }
  const archived = detail.archiveFiles.map(file => formalDocument(file.fileId, file.fileName, file.canDownload, file.mimeType));
  const finalFile = activeMutuallySignedFinal.value;
  if (finalFile && !archived.some(file => file.id === finalFile.fileId)) {
    archived.push(
      formalDocument(
        finalFile.fileId,
        finalFile.fileName,
        resolveContractFileCanDownload(
          finalFile as { canDownload?: boolean },
          canDownloadContractFilesByRole.value
        )
      )
    );
  }
  return [
    { label: "合同正文 PDF", files: body },
    { label: "乙方盖章扫描件", files: scans },
    { label: "资质与参考附件", files: (detail.qualificationFiles ?? []).map(simpleDocument) },
    ...(archived.length || isEffectiveContract.value ? [{ label: "双方盖章最终归档件", files: archived }] : [])
  ];
});

async function loadContractDocumentPreviewBlob(
  file: ContractDocument
): Promise<{ blob: Blob; fileName?: string; mimeType?: string }> {
  const versionId = contractDetail.value?.contractVersionId;
  if (!versionId) throw new Error("未找到当前合同版本");
  if (file.source === "body") {
    const result = await fetchContractRichBodyPdfBlob(versionId, false);
    return {
      blob: result.blob,
      fileName: result.fileName,
      mimeType: result.blob.type || "application/pdf"
    };
  }
  const blob = file.source === "scan"
    ? await fetchContractCounterpartyScan(versionId, file.id)
    : await fetchSimpleContractFile(versionId, file.id, false);
  return {
    blob,
    fileName: file.name,
    mimeType: blob.type || undefined
  };
}

const contractInlineGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const items: InlineFileGalleryItem[] = [];
  const seenIds = new Set<string>();
  for (const group of documentGroups.value) {
    for (const file of group.files) {
      const itemKey = `${file.source}:${file.id}`;
      if (seenIds.has(itemKey)) continue;
      seenIds.add(itemKey);
      const lowerName = file.name.toLowerCase();
      const isOfficeFile = /\.(?:docx?|xlsx?)$/u.test(lowerName);
      const inferredMime = isOfficeFile
        ? undefined
        : file.previewType === "image"
          ? (lowerName.endsWith(".png") ? "image/png" : lowerName.endsWith(".webp") ? "image/webp" : "image/jpeg")
          : file.previewType === "pdf"
            ? "application/pdf"
            : undefined;
      if (file.source === "formal") {
        items.push({
          id: itemKey,
          fileId: file.id,
          fileName: file.name,
          mimeType: inferredMime,
          canDownload: file.canDownload,
          disabledReason: file.canDownload ? undefined : "当前状态暂不可查看该文件",
          tags: [{ label: group.label, theme: "primary" }]
        });
      } else {
        items.push({
          id: itemKey,
          fileName: file.name,
          mimeType: inferredMime,
          canDownload: file.canDownload,
          disabledReason: file.canDownload ? undefined : "当前岗位无权预览或下载该合同文件",
          tags: [{ label: group.label, theme: "primary" }],
          loadPreviewBlob: file.canDownload && file.previewType ? () => loadContractDocumentPreviewBlob(file) : undefined,
          onDownload: file.canDownload ? () => openContractDocument(file, true) : undefined
        });
      }
    }
  }
  return items;
});

const hasArchivableFiles = computed(() =>
  documentGroups.value.some((group) => group.files.length > 0)
);
const archiveBundleDisabledReason = computed(() =>
  hasArchivableFiles.value ? "" : "当前合同暂无可打包的电子归档附件"
);
function openArchiveBundleDialog() {
  if (!hasArchivableFiles.value) return;
  archiveBundleDialog.value = true;
}

const loadErrorState = computed<"error" | "permission">(() =>
  /无权|无权限|403|不可见/.test(contractDetailError.value) ? "permission" : "error"
);
const actionFeedbackState = computed<"success" | "error">(() =>
  archiveActionMessageTone.value === "success" ? "success" : "error"
);

function isContractActionEnabled(key: string) {
  if (retiredContractSealActions.has(key)) return false;
  if (v2LifecycleLocked.value && !key.startsWith("download_")) return false;
  if (contractDetail.value?.v2Lifecycle && legacySigningActions.has(key)) return false;
  return Boolean(
    contractLifecycleAvailableActions.value?.some(
      (action) => action.key === key && action.enabled
    )
  );
}

function contractReviewActionEnabled() {
  if (v2LifecycleLocked.value) return false;
  return Boolean(contractLifecycleAvailableActionKeys.value?.includes("review_approval")) &&
    Boolean(
      contractReviewCapability.value?.availableActions.some(
        (action) => action.key === "review_approval" && action.enabled
      )
    ) &&
    Boolean(contractReviewCapability.value?.reviewApprovalContext) &&
    (contractReviewCapability.value?.availableActions.filter(
      (action) => action.key === "review_approval" && action.enabled
    ).length ?? 0) === 1 &&
    !contractReviewResultUnknown;
}

function contractWithdrawalActionEnabled() {
  if (v2LifecycleLocked.value) return false;
  return Boolean(contractLifecycleAvailableActionKeys.value?.includes("withdraw_approval")) &&
    Boolean(
      contractReviewCapability.value?.availableActions.some(
        (action) => action.key === "withdraw_approval" && action.enabled
      )
    ) &&
    Boolean(contractReviewCapability.value?.withdrawApprovalContext) &&
    (contractReviewCapability.value?.availableActions.filter(
      (action) => action.key === "withdraw_approval" && action.enabled
    ).length ?? 0) === 1 &&
    !contractWithdrawalResultUnknown;
}

function signingMaterialChangeActionEnabled() {
  if (contractDetail.value?.v2Lifecycle || v2LifecycleLocked.value) return false;
  return Boolean(contractLifecycleAvailableActionKeys.value?.includes(
    "report_signing_material_change"
  )) && Boolean(
    contractReviewCapability.value?.availableActions.some(
      (action) => action.key === "report_signing_material_change" && action.enabled
    )
  );
}

function displayContractActionLabel(key: string) {
  return contractActionLabel(
    key,
    contractActionByKey.value.get(key)?.label ?? "办理",
    Boolean(contractDetail.value?.sealTask)
  );
}

function buttonTheme(key: string) {
  return contractDetail.value?.primaryAction === key ? "primary" : "default";
}

function buttonVariant(key: string) {
  return contractDetail.value?.primaryAction === key ? "base" : "outline";
}

function goBackToContractList() {
  const back = typeof window.history.state?.back === "string" ? window.history.state.back : "";
  if (back && back.startsWith("/") && !back.startsWith("//")) {
    router.back();
    return;
  }
  void router.push("/合同工作台");
}

function openChainLink(to: string) {
  openRouteInNewTab(router, to);
}

function openAuditTab() {
  activeTab.value = "audit";
  scrollToTabContent();
}

function openPrimaryAction() {
  if (contractDetail.value?.canEditInSimpleWorkbench && !contractDetail.value.historyReadOnly) {
    void router.push(`/合同工作台/${encodeURIComponent(contractDetail.value.contractVersionId)}`);
    return;
  }
  const v2Action = v2HeaderPrimaryAction.value;
  if (v2Action) {
    if (v2Action.key === "confirm_seal_v2") {
      directV2SectionRef.value?.openSealDialog();
      return;
    }
    if (v2Action.key === "archive_signed_v2") {
      directV2SectionRef.value?.openArchiveModal();
      return;
    }
    if (v2Action.key === "submit_archive_v2") {
      dualV2SectionRef.value?.openUploadModal();
      return;
    }
    if (v2Action.key === "confirm_archive_v2") {
      dualV2SectionRef.value?.openDirectorReviewModal();
      return;
    }
  }
  const action = contractHeaderPrimaryAction.value;
  if (!action) return;
  if (action.key === "submit_approval") {
    goToContractWorkbenchSubmission();
    return;
  }
  activeTab.value = [
    "upload_final_contract",
    "return_final_contract",
    "confirm_final_contract",
    "upload_archive",
    "confirm_archive",
    "download_archive"
  ].includes(action.key)
    ? "evidence"
    : "process";
  scrollToTabContent();
}

function scrollToTabContent() {
  requestAnimationFrame(() => {
    const content = document.querySelector<HTMLElement>(".contract-detail-page .tab-content");
    content?.setAttribute("tabindex", "-1");
    content?.focus({ preventScroll: true });
    content?.scrollIntoView({ block: "start" });
  });
}

function archiveEffectText(version: NormalizedContractChangeVersion) {
  const effect = version.archiveEffect;
  if (!effect) {
    if (version.status === "abandoned") {
      return version.changeType === "change" || version.changeType === "supplement"
        ? "该变更版本已放弃，未生效"
        : "该版本已放弃，未生效";
    }
    if (version.status === "voided") {
      return "该版本已作废";
    }
    return "尚未产生归档替代效果";
  }
  const action = effect.status === "pending" ? "归档确认后将替代" : "已完成替代";
  return `${action}合同 v${effect.replacesVersionNo}；金额由 ¥${centsTextToYuanText(effect.beforeAmountCents)} 调整为 ¥${centsTextToYuanText(effect.afterAmountCents)}；历史结算和付款仍引用原版本`;
}

function showContractNotice(message: string) {
  contractNotice.value = message;
}

async function reloadContractDetail() {
  const requestId = ++detailRequestId;
  contractArchiveForm.ownerContractRiskConfirmed = false;
  confirmedOwnerContractRiskSnapshot.value = null;
  clearContractReviewInlineError();
  const contractId = routeContractId();
  if (!contractId) {
    contractDetail.value = null;
    contractDetailError.value = "缺少合同编号，无法定位单据。请返回合同台账重新进入。";
    return false;
  }

  contractDetailError.value = "";
  contractReviewCapability.value = null;
  contractLifecycleAvailableActions.value = null;
  contractLifecycleAvailableActionKeys.value = null;
  contractReviewResultUnknown = false;
  contractWithdrawalResultUnknown = false;
  detailLoading.value = true;
  const requestedVersionId = routeVersionId();
  const requiresSourceVersion = route.query.sourceDocument === "1";
  try {
    const serverDetail = await fetchContractDetail(contractId, {
      versionId: requestedVersionId || undefined
    });
    if (requestId !== detailRequestId || contractId !== routeContractId()) return false;
    if (requiresSourceVersion && (!requestedVersionId || serverDetail.contractVersionId !== requestedVersionId)) {
      throw new Error("当前账号无法读取该业务单据绑定的合同版本");
    }
    const detail = structuredClone(serverDetail);
    const versions = normalizeContractChangeVersions(
      (detail as unknown as { changeVersions?: unknown }).changeVersions
    );
    if (!versions) throw new Error("合同版本历史数据异常，已停止展示");
    contractLifecycleAvailableActions.value = serverDetail.availableActions;
    contractLifecycleAvailableActionKeys.value = serverDetail.availableActionKeys;
    contractReviewCapability.value = structuredClone(serverDetail);
    contractDetail.value = detail;
    normalizedChangeVersions.value = versions;
    const archiveRecordIds = detail.archiveFiles.map((file) => file.archiveRecordId);
    if (!archiveRecordIds.includes(contractArchiveForm.archiveFileId)) {
      contractArchiveForm.archiveFileId = archiveRecordIds[0] ?? "";
    }
    return true;
  } catch (error) {
    if (requestId !== detailRequestId) return false;
    contractReviewCapability.value = null;
    contractLifecycleAvailableActions.value = null;
    contractLifecycleAvailableActionKeys.value = null;
    contractDetail.value = null;
    normalizedChangeVersions.value = [];
    const reason = formatUnknownApiError(error, "未知错误");
    contractDetailError.value = `未能读取合同详情：${reason}。当前页面数据不能用于审批、归档、结算或付款判断，请确认账号权限和网络状态后重试。`;
    return false;
  } finally {
    if (requestId === detailRequestId) detailLoading.value = false;
  }
}

watch(
  () => [route.params.contractId, route.query.versionId, route.query.sourceDocument] as const,
  (next, previous) => {
    if (next.every((value, index) => value === previous[index])) return;
    clearContractActionTransientState();
    activeTab.value = resolveInitialContractDetailTab();
    contractDetail.value = null;
    normalizedChangeVersions.value = [];
    void reloadContractDetail();
  },
  { flush: "sync" }
);

function routeContractId() {
  const value = route.params.contractId;
  return typeof value === "string" ? value : Array.isArray(value) ? String(value[0] ?? "") : "";
}

function routeVersionId() {
  const value = route.query?.versionId;
  return typeof value === "string" ? value : Array.isArray(value) ? String(value[0] ?? "") : "";
}

async function resolveContractRecordId(routeId: string) {
  if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(routeId)) return routeId;
  const ledger = await fetchContractLifecycleLedger("formal_ledger", 1, 20, { keyword: routeId });
  const contractId = ledger.rows.find(row => row.id === routeId || row.contractNo === routeId)?.contractId;
  if (!contractId) throw new Error("未找到当前合同的台账记录，请刷新后重试。");
  return contractId;
}

async function downloadArchiveBundleWithCapability(contractId: string, archiveRequestIsCurrent: () => boolean) {
  const capability = await getArchiveBundleCapability("contract", contractId);
  const operationAllowed = capability.canDownload;
  if (!operationAllowed) throw new Error("当前账号无权下载该合同的归档资料");
  const stillCurrent = archiveRequestIsCurrent();
  if (!stillCurrent) throw new Error("当前合同已变化，请重新打开档案下载");
  return downloadContractArchiveBundle(contractId);
}

async function downloadArchiveBundle() {
  if (!isEffectiveContract.value || !hasArchivableFiles.value || archiveBundleBusy.value) return;
  const routeId = routeContractId();
  const versionId = currentContractVersionId();
  const actorId = auth.user?.id;
  const current = () => archiveBundleDialog.value && auth.user?.id === actorId &&
    isCurrentSensitiveContractTarget(versionId, routeId);
  archiveBundleBusy.value = true;
  archiveBundleError.value = "";
  try {
    const contractId = await resolveContractRecordId(routeId);
    if (!current()) return;
    const file = await downloadArchiveBundleWithCapability(contractId, current);
    if (!current()) return;
    saveBlob(file.blob, file.fileName);
    toastSuccess("文件已开始下载");
    archiveBundleDialog.value = false;
    counterpartyStatementDialog.value = false;
  } catch (error) {
    if (current()) archiveBundleError.value = formatUnknownApiError(error, "打包下载档案失败，请重试");
  } finally {
    archiveBundleBusy.value = false;
  }
}

function openPaymentWorkbench() {
  const detail = contractDetail.value;
  if (!detail?.canCreatePayment || !detail.projectId || detail.historyReadOnly) return;
  const contractId = detail.contractId?.trim() || detail.id;
  if (!contractId) return;
  openRouteInNewTab(router, {
    path: "/付款工作台",
    query: {
      project: detail.projectId,
      contract: contractId
    }
  });
}

async function openSupplementWorkbench() {
  if (!isEffectiveContract.value || !canDraftSupplement.value || supplementBusy.value) return;
  const routeId = routeContractId();
  const versionId = currentContractVersionId();
  const actorId = auth.user?.id;
  const current = () => auth.user?.id === actorId && isCurrentSensitiveContractTarget(versionId, routeId);
  supplementBusy.value = true;
  try {
    const originalContractId = await resolveContractRecordId(routeId);
    if (current()) void router.push({ path: "/合同工作台/新建", query: { originalContractId } });
  } catch (error) {
    if (current()) setActionError(error, "无法打开变更与补充协议工作台");
  } finally {
    supplementBusy.value = false;
  }
}

function cleanupUncommittedContractFinalUploads() {
  for (const item of contractFinalUploaderItems.value) {
    if (item.uploadedInSession && item.fileId) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

function clearContractActionTransientState() {
  cleanupUncommittedContractFinalUploads();
  signingMaterialChangeSubmissionToken += 1;
  contractReviewSubmissionToken += 1;
  contractReviewDialogGeneration += 1;
  contractReviewInFlight = null;
  contractReviewResultUnknown = false;
  confirmedOwnerContractRiskSnapshot.value = null;
  lastSyncedApprovalFlowKey = "";
  clearContractReviewInlineError();
  contractReviewCapability.value = null;
  contractLifecycleAvailableActions.value = null;
  contractLifecycleAvailableActionKeys.value = null;
  contractWithdrawalSubmissionToken += 1;
  contractWithdrawalDialogGeneration += 1;
  contractWithdrawalDialogContext = null;
  contractWithdrawalInFlight = null;
  contractWithdrawalResultUnknown = false;
  contractArchiveForm.approvalComment = "";
  contractArchiveForm.selfReviewReason = "";
  contractArchiveForm.ownerContractRiskConfirmed = false;
  contractArchiveForm.selfReviewPassword = "";
  inlineApprovalPanelRef.value?.reset();
  contractArchiveUploadFiles.value = [];
  contractArchiveUploaderItems.value = [];
  signingMaterialChangeDialogContext.value = null;
  signingMaterialChangeDialogVisible.value = false;
  signingMaterialChangeDialogError.value = "";
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
  contractFileDownloadCapabilityRequestId += 1;
  contractFileDownloadAction.value = null;
  contractFileDownloadTargetId.value = "";
  archiveActionBusy.value = "";
  contractFinalUploadFiles.value = [];
  contractFinalUploaderItems.value = [];
  stagedFinalAssociations.value = {};
  finalUploadConfirmations.value = [];
  finalArchiveConfirmations.value = [];
}

function approvalRouteLabel(roleKeys: string[]) {
  return contractApprovalRouteText(roleKeys);
}

function changeTypeLabel(value: unknown) {
  return contractChangeTypeLabel(value);
}

function requiredText(raw: string, label: string) {
  const value = raw.trim();
  if (!value) throw new Error(`${label}不能为空`);
  return value;
}

function currentContractVersionId() {
  return requiredText(contractDetail.value?.contractVersionId ?? "", "合同");
}

function isCurrentSensitiveContractTarget(
  contractVersionId: string,
  targetRouteContractId: string
) {
  return Boolean(targetRouteContractId) &&
    routeContractId() === targetRouteContractId &&
    contractDetail.value?.contractVersionId === contractVersionId;
}

function returnedId(result: unknown) {
  if (result && typeof result === "object" && "id" in result) {
    return String((result as { id: unknown }).id);
  }
  return "";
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
    Partial<Pick<SensitiveActionState, "confirmText" | "confirmTheme" | "requireReason" | "requirePassword" | "reasonLabel" | "targetFileId" | "targetContractVersionId" | "targetFormalFileId">>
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
    targetFileId: config.targetFileId ?? "",
    targetRouteContractId: routeContractId(),
    targetContractVersionId: config.targetContractVersionId ?? currentContractVersionId(),
    targetFormalFileId: config.targetFormalFileId ?? "",
    error: "",
    errorCode: null
  });
}

async function uploadAndAssociateContractArchiveFile(file: File): Promise<JgFileUploadResult> {
  const key = "upload";
  const contractId = routeContractId();
  const contractVersionId = currentContractVersionId();
  beginContractLifecycleAction(key);
  try {
    const uploadedFile = await uploadContractArchivePrivateFileWithCapability(
      contractId,
      contractVersionId,
      file,
      file.name
    );
    const result = await associateContractArchiveFileWithCapability(
      contractId,
      contractVersionId,
      { fileId: uploadedFile.id }
    );
    contractArchiveForm.archiveFileId = returnedId(result);
    contractArchiveUploadFiles.value = [];
    await completeContractLifecycleAction();
    return {
      fileId: uploadedFile.id,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size
    };
  } catch (error) {
    failContractLifecycleAction(error);
    throw error;
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function uploadFinalContractScanFile(file: File): Promise<JgFileUploadResult> {
  const contractId = routeContractId();
  const contractVersionId = currentContractVersionId();
  const approvalOriginal = activeApprovalOriginal.value;
  const currentContent = documentContentCoordinates(contractDetail.value);
  if (!approvalOriginal || !sameDocumentContent(
    formalDocumentContentCoordinates(approvalOriginal),
    currentContent
  )) {
    throw new Error("未找到当前文书内容对应的审批前乙方签章原件");
  }
  const uploaded = await uploadContractFinalPrivateFileWithCapability(
    contractId,
    contractVersionId,
    file,
    file.name,
    currentContent
  );
  stagedFinalAssociations.value = {
    ...stagedFinalAssociations.value,
    [contractVersionId]: {
      fileId: uploaded.id,
      contractVersionId,
      ...currentContent,
      declaration: finalDeclarationPayload([...finalConfirmationKeys])
    }
  };
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type || undefined,
    sizeBytes: file.size
  };
}

function handleFinalContractUploaderRemove(item: JgUploaderFileItem) {
  const contractVersionId = contractDetail.value?.contractVersionId;
  if (!contractVersionId) return;
  const existing = stagedFinalAssociations.value[contractVersionId];
  if (existing && (!item.fileId || existing.fileId === item.fileId)) {
    const next = { ...stagedFinalAssociations.value };
    delete next[contractVersionId];
    stagedFinalAssociations.value = next;
  }
}

function requestContractArchiveConfirmation() {
  try {
    currentContractVersionId();
    requiredText(contractArchiveForm.archiveFileId, "归档文件");
  } catch (error) {
    setActionError(error, "确认归档信息不完整，请修正后重试。");
    return;
  }
  const effect = pendingArchiveEffect.value;
  openSensitiveAction("archiveConfirm", {
    title: "确认合同归档？",
    description: effect
      ? `确认后合同 v${effect.versionNo} 将替代合同 v${effect.effect.replacesVersionNo}，金额由 ¥${centsTextToYuanText(effect.effect.beforeAmountCents)} 调整为 ¥${centsTextToYuanText(effect.effect.afterAmountCents)}；历史结算和付款继续引用原合同版本。`
      : "确认后当前合同版本将生效，付款条款锁定，后续结算和付款会以该版本为准。",
    confirmText: "确认归档并生效",
    requirePassword: true
  });
}

function goToContractWorkbenchSubmission() {
  const versionId = currentContractVersionId();
  void router.push({
    path: `/合同工作台/${routeContractId()}`,
    query: { versionId }
  });
}

function currentContractReviewDialogContext(
  decision: ContractApprovalReviewActionDecision
): ContractReviewDialogContext | null {
  const capability = contractReviewCapability.value;
  const coordinates = capability?.reviewApprovalContext;
  const routeId = routeContractId();
  if (
    !capability ||
    !coordinates ||
    !routeId ||
    !contractReviewActionEnabled() ||
    !matchesContractIdentity(capability, routeId) ||
    capability.lifecycleUpdatedAt !== coordinates.expectedContractUpdatedAt
  ) {
    return null;
  }
  return Object.freeze({
    routeContractId: routeId,
    contractId: capability.id,
    contractVersionId: capability.contractVersionId,
    expectedContractUpdatedAt: coordinates.expectedContractUpdatedAt,
    expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
    expectedNodeIndex: coordinates.expectedNodeIndex,
    expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
    expectedParallelApprovalEpoch: coordinates.expectedParallelApprovalEpoch,
    decision,
    ownerContractRisk: freezeContractReviewOwnerRisk(
      capability.ownerContractRisk
    )
  });
}

function freezeContractReviewOwnerRisk(
  risk: ContractDetailReadModel["ownerContractRisk"] | null | undefined
): ContractApprovalOwnerRiskSnapshot | null {
  return risk
    ? Object.freeze({
        status: risk.status,
        ownerContractAmountCents: risk.ownerContractAmountCents,
        downstreamContractAmountCents: risk.downstreamContractAmountCents,
        excessAmountCents: risk.excessAmountCents,
        message: risk.message,
        requiresExplicitConfirmation: risk.requiresExplicitConfirmation
      })
    : null;
}

function sameContractReviewOwnerRisk(
  left: ContractApprovalOwnerRiskSnapshot | null,
  right: ContractApprovalOwnerRiskSnapshot | null
) {
  if (left === null || right === null) return left === right;
  return left.status === right.status &&
    left.ownerContractAmountCents === right.ownerContractAmountCents &&
    left.downstreamContractAmountCents === right.downstreamContractAmountCents &&
    left.excessAmountCents === right.excessAmountCents &&
    left.message === right.message &&
    left.requiresExplicitConfirmation === right.requiresExplicitConfirmation;
}

async function scrollToContractApprovalPanel() {
  activeTab.value = "process";
  await nextTick();
  if (typeof document === "undefined") return;
  const refEl = inlineApprovalSectionRef.value;
  const panel =
    refEl && typeof refEl.scrollIntoView === "function"
      ? refEl
      : document.getElementById("contract-inline-approval-panel");
  if (panel && typeof panel.scrollIntoView === "function") {
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (panel && typeof panel.focus === "function") {
    panel.focus({ preventScroll: true });
  }
}

async function scrollToWorkCompletionSection() {
  activeTab.value = "overview";
  await nextTick();
  if (typeof document === "undefined") return;
  const refEl = workCompletionAnchorRef.value;
  const target =
    refEl && typeof refEl.scrollIntoView === "function"
      ? refEl
      : document.getElementById("contract-work-completion-anchor");
  if (target && typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (target && typeof target.focus === "function") {
    target.focus({ preventScroll: true });
  }
}

function requireConfirmations(selected: readonly string[], required: readonly string[], message: string) {
  if (!required.every((key) => selected.includes(key))) throw new Error(message);
}

function finalDeclarationPayload(selected: readonly string[]) {
  requireConfirmations(
    selected,
    finalConfirmationKeys,
    "请逐项确认最终版签署、盖章、页序和内容声明"
  );
  return {
    firstPartySignedOrStamped: true,
    companySealCompleted: true,
    crossPageSealCompleted: true,
    signingDateCompleted: true,
    onlyPermittedSignatureChanges: true,
    documentOrderConfirmed: true
  };
}

function captureSigningMaterialChangeContext() {
  const detail = contractReviewCapability.value;
  const coordinates = detail?.signingMaterialChangeContext;
  const sealTask = detail?.sealTask;
  const routeId = routeContractId();
  if (
    !detail ||
    !coordinates ||
    !sealTask ||
    !routeId ||
    !signingMaterialChangeActionEnabled() ||
    detail.draftRevision !== coordinates.expectedRevision ||
    sealTask.id !== coordinates.expectedSealTaskId
  ) {
    return null;
  }
  return {
    routeContractId: routeId,
    contractId: detail.id,
    contractVersionId: detail.contractVersionId,
    ...coordinates
  } satisfies ContractSigningMaterialChangeActionContext;
}

function requestSigningMaterialChange() {
  const context = captureSigningMaterialChangeContext();
  if (!context) {
    setActionError(
      new Error("合同签署状态已变化"),
      "无法申报签署内容实质变化，请刷新后重试。"
    );
    return;
  }
  signingMaterialChangeSubmissionToken += 1;
  signingMaterialChangeDialogContext.value = context;
  signingMaterialChangeDialogError.value = "";
  signingMaterialChangeDialogVisible.value = true;
}

function requestFinalContractUpload() {
  let contractVersionId = "";
  try {
    contractVersionId = currentContractVersionId();
    const detail = contractDetail.value;
    const approvalOriginal = activeApprovalOriginal.value;
    const currentContent = documentContentCoordinates(detail);
    if (!approvalOriginal || !sameDocumentContent(
      formalDocumentContentCoordinates(approvalOriginal),
      currentContent
    )) {
      throw new Error("未找到当前文书内容对应的审批前乙方签章原件");
    }
    if (hasPendingFinalContractUpload.value) {
      throw new Error("双方最终版原件正在上传或上传失败，请等待完成或重试");
    }
    finalDeclarationPayload(finalUploadConfirmations.value);
    const staged = stagedFinalAssociation.value;
    if (staged) {
      if (staged.contractVersionId !== currentContractVersionId() ||
        !sameDocumentContent(staged, currentContent)) {
        throw new Error("已暂存文件不属于当前合同内容，请重新选择双方最终版原件");
      }
    } else {
      if (!selectedContractFinalFile.value) throw new Error("双方最终版原件不能为空");
    }
  } catch (error) {
    setActionError(error, "请补全双方最终版资料后重试。");
    return;
  }
  openSensitiveAction("finalUpload", {
    title: "确认上传双方最终版？",
    description: "系统将核对已上传的双方最终版原件并关联到当前合同版本；关联失败时会保留已上传文件供重试。",
    confirmText: "确认上传",
    targetContractVersionId: contractVersionId
  });
}

function requestFinalContractCorrection() {
  let contractVersionId = "";
  try {
    contractVersionId = currentContractVersionId();
    if (!activeMutuallySignedFinal.value) throw new Error("未找到可退回的双方最终版");
  } catch (error) {
    setActionError(error, "无法退回补正，请刷新后重试。");
    return;
  }
  openSensitiveAction("finalReturn", {
    title: "确认退回双方最终版补正？",
    description: "退回原因会作为合同归档证据保存；请清楚说明缺页、错页或签署资料问题。",
    confirmText: "确认退回补正",
    confirmTheme: "danger",
    requireReason: true,
    reasonLabel: "补正原因",
    targetContractVersionId: contractVersionId,
    targetFormalFileId: activeMutuallySignedFinal.value?.formalFileId ?? ""
  });
}

function requestFinalContractConfirmation() {
  let contractVersionId = "";
  try {
    contractVersionId = currentContractVersionId();
    if (!activeMutuallySignedFinal.value) throw new Error("未找到待确认的双方最终版");
    finalDeclarationPayload(finalArchiveConfirmations.value);
  } catch (error) {
    setActionError(error, "请补全归档确认声明后重试。");
    return;
  }
  openSensitiveAction("finalConfirm", {
    title: "确认双方最终版并归档？",
    description: "确认后合同版本生效并冻结当前选定的归档原件；该操作会写入审计记录。",
    confirmText: "确认归档",
    targetContractVersionId: contractVersionId,
    targetFormalFileId: activeMutuallySignedFinal.value?.formalFileId ?? ""
  });
}

function currentContractWithdrawalCoordinates(): ContractWithdrawalDialogContext | null {
  const capability = contractReviewCapability.value;
  const coordinates = capability?.withdrawApprovalContext;
  const enabledActions = capability?.availableActions.filter(
    (action) => action.key === "withdraw_approval" && action.enabled
  ) ?? [];
  const currentRouteContractId = routeContractId();
  if (
    !capability ||
    !coordinates ||
    enabledActions.length !== 1 ||
    !contractWithdrawalActionEnabled() ||
    !currentRouteContractId ||
    !matchesContractIdentity(capability, currentRouteContractId) ||
    !capability.contractVersionId ||
    capability.lifecycleUpdatedAt !== coordinates.expectedContractUpdatedAt ||
    !coordinates.expectedContractUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    return null;
  }

  return Object.freeze({
    routeGeneration: detailRequestId,
    detailEpoch: detailRequestId,
    dialogGeneration: contractWithdrawalDialogGeneration,
    routeContractId: currentRouteContractId,
    contractId: capability.id,
    contractVersionId: capability.contractVersionId,
    expectedContractUpdatedAt: coordinates.expectedContractUpdatedAt,
    expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
    expectedNodeIndex: coordinates.expectedNodeIndex,
    expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt
  });
}

function requestContractWithdrawal() {
  const context = currentContractWithdrawalCoordinates();
  if (!context || contractWithdrawalResultUnknown) return;
  contractWithdrawalDialogGeneration += 1;
  contractWithdrawalDialogContext = Object.freeze({
    ...context,
    dialogGeneration: contractWithdrawalDialogGeneration
  });
  openSensitiveAction("withdrawal", {
    title: "确认撤回合同审批？",
    description: "撤回会中止当前审批流并将同一合同版本退回草稿；历史审批和撤回记录不会删除。",
    confirmText: "确认撤回",
    confirmTheme: "danger",
    targetContractVersionId: context.contractVersionId
  });
}

function requestContractAssignment(kind: "transfer" | "delegate") {
  try {
    requiredText(contractArchiveForm.assignmentUserId, "目标处理人");
  } catch (error) {
    setActionError(error, "请选择目标处理人后重试。");
    return;
  }
  openSensitiveAction(kind, {
    title: kind === "transfer" ? "确认转审？" : "确认委托？",
    description: kind === "transfer"
      ? "当前合同审批任务将转交给所选处理人，并写入完整审批记录。"
      : "当前合同审批任务将委托给所选处理人，并保留委托关系与审计记录。",
    confirmText: kind === "transfer" ? "确认转审" : "确认委托"
  });
}

async function prepareContractFileDownloadCapability(fileId: string) {
  const requestId = ++contractFileDownloadCapabilityRequestId;
  const capturedRouteContractId = routeContractId();
  const capturedContractVersionId = currentContractVersionId();
  contractFileDownloadAction.value = null;
  contractFileDownloadTargetId.value = "";
  try {
    const capability = await getPrivateFileDownloadTicketCapability(fileId);
    if (
      requestId !== contractFileDownloadCapabilityRequestId ||
      capturedRouteContractId !== routeContractId() ||
      capturedContractVersionId !== contractReviewCapability.value?.contractVersionId
    ) {
      return false;
    }
    if (
      capability.action.key !== "create_private_file_download_ticket" ||
      !capability.action.enabled
    ) {
      throw new Error("当前账号不能下载该合同文件");
    }
    contractFileDownloadAction.value = capability.action;
    contractFileDownloadTargetId.value = fileId;
    return true;
  } catch (error) {
    if (requestId === contractFileDownloadCapabilityRequestId) {
      setActionError(error, "无法读取合同文件下载权限，请刷新后重试。");
    }
    return false;
  }
}

function requirePreparedContractFileDownload(fileId: string) {
  const action = contractFileDownloadAction.value;
  const allowed =
    contractFileDownloadTargetId.value === fileId &&
    action?.key === "create_private_file_download_ticket" &&
    action.enabled === true;
  if (!allowed) {
    throw new Error("合同文件下载权限已变化，请关闭对话框后重试");
  }
}

async function requestFormalFileDownload(fileId: string) {
  try {
    requiredText(fileId, "合同正式文件");
  } catch (error) {
    setActionError(error, "无法下载合同正式文件，请刷新后重试。");
    return;
  }
  if (!(await prepareContractFileDownloadCapability(fileId))) return;
  sensitiveAction.kind = "formalFileDownload";
  sensitiveAction.targetFileId = fileId;
  sensitiveAction.targetContractVersionId = currentContractVersionId();
  sensitiveAction.targetRouteContractId = routeContractId();
  await confirmContractFileAccess();
}

async function requestFormalFilePreview(document: { id: string; available: boolean }) {
  if (!document.available) {
    setActionError(new Error("当前正式文件尚未留存，不能预览"), "无法预览合同正式文件，请刷新后重试。");
    return;
  }
  try {
    requiredText(document.id, "合同正式文件");
  } catch (error) {
    setActionError(error, "无法预览合同正式文件，请刷新后重试。");
    return;
  }
  if (!(await prepareContractFileDownloadCapability(document.id))) return;
  sensitiveAction.kind = "formalFilePreview";
  sensitiveAction.targetFileId = document.id;
  sensitiveAction.targetContractVersionId = currentContractVersionId();
  sensitiveAction.targetRouteContractId = routeContractId();
  await confirmContractFileAccess();
}

function beginContractLifecycleAction(key: string) {
  archiveActionBusy.value = key;
  archiveActionMessage.value = "";
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
}

async function completeContractLifecycleAction() {
  await reloadContractDetail();
  archiveActionMessageTone.value = "success";
  archiveActionMessage.value = "操作已提交，合同详情已刷新。";
  return true;
}

function failContractLifecycleAction(error: unknown) {
  archiveActionMessageTone.value = "danger";
  const reason = formatUnknownApiError(error, "未知错误");
  archiveActionMessage.value = `操作未完成：${reason}。已保留当前输入，请核对后重试。`;
  sensitiveAction.error = archiveActionMessage.value;
  sensitiveAction.errorCode = extractApiErrorCode(error);
  return false;
}

function finishContractLifecycleAction(key: string) {
  if (archiveActionBusy.value === key) archiveActionBusy.value = "";
}

function finishSensitiveContractAction(succeeded: boolean) {
  if (!succeeded) {
    sensitiveAction.error = archiveActionMessage.value || "操作未完成，请核对信息后重试。";
    return false;
  }
  contractFileDownloadCapabilityRequestId += 1;
  contractFileDownloadAction.value = null;
  contractFileDownloadTargetId.value = "";
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.errorCode = null;
  return true;
}

async function confirmContractArchiveAction(values: { password: string }) {
  const key = "confirm";
  beginContractLifecycleAction(key);
  try {
    const versionId = sensitiveAction.targetContractVersionId;
    await confirmContractArchiveWithCapability(
      routeContractId(),
      versionId,
      {
        archiveFileId: requiredText(contractArchiveForm.archiveFileId, "归档文件"),
        confirmationPassword: values.password
      }
    );
    const completed = finishSensitiveContractAction(await completeContractLifecycleAction());
    if (completed) {
      await notifyContractContinuousApprovalCompleted({
        action: "confirm_archive",
        businessType: "contract_version",
        businessId: versionId
      });
    }
    return completed;
  } catch (error) {
    const stolenCheck = await checkContractActionStolenError(error, {
      action: "confirm_archive",
      businessType: "contract_version",
      businessId: sensitiveAction.targetContractVersionId
    });
    if (stolenCheck.handledAsStolen) {
      archiveActionMessageTone.value = "success";
      archiveActionMessage.value = stolenCheck.errorMessage;
      return finishSensitiveContractAction(true);
    }
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmFinalContractUpload() {
  const key = "finalUpload";
  beginContractLifecycleAction(key);
  try {
    const contractId = routeContractId();
    const contractVersionId = sensitiveAction.targetContractVersionId;
    if (!isCurrentSensitiveContractTarget(contractVersionId, sensitiveAction.targetRouteContractId)) {
      throw new Error("合同已切换，已停止关联暂存文件");
    }
    const file = selectedContractFinalFile.value;
    const approvalOriginal = activeApprovalOriginal.value;
    const currentContent = documentContentCoordinates(contractDetail.value);
    if (!approvalOriginal || !sameDocumentContent(
      formalDocumentContentCoordinates(approvalOriginal),
      currentContent
    )) {
      throw new Error("未找到当前文书内容对应的审批前乙方签章原件");
    }
    let staged = stagedFinalAssociations.value[contractVersionId] ?? null;
    const declaration = finalDeclarationPayload([
      ...finalUploadConfirmations.value
    ]);
    if (!staged) {
      if (!file) throw new Error("双方最终版原件不能为空");
      const uploaded = await uploadContractFinalPrivateFileWithCapability(
        contractId,
        contractVersionId,
        file,
        file.name,
        currentContent
      );
      staged = {
        fileId: uploaded.id,
        contractVersionId,
        ...currentContent,
        declaration
      };
      stagedFinalAssociations.value = {
        ...stagedFinalAssociations.value,
        [contractVersionId]: staged
      };
      if (!isCurrentSensitiveContractTarget(contractVersionId, sensitiveAction.targetRouteContractId)) {
        throw new Error("合同已切换，已停止关联暂存文件");
      }
    } else {
      staged = {
        ...staged,
        declaration
      };
    }
    if (
      staged.contractVersionId !== contractVersionId ||
      !sameDocumentContent(staged, currentContent)
    ) {
      throw new Error("已暂存文件不属于当前合同内容，请重新选择双方最终版原件");
    }
    await associateContractFinalFileWithCapability(
      contractId,
      contractVersionId,
      staged
    );
    const remainingStaged = { ...stagedFinalAssociations.value };
    delete remainingStaged[contractVersionId];
    stagedFinalAssociations.value = remainingStaged;
    contractFinalUploadFiles.value = [];
    contractFinalUploaderItems.value = [];
    finalUploadConfirmations.value = [];
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmFinalContractReturn(values: { reason: string }) {
  const key = "finalReturn";
  beginContractLifecycleAction(key);
  try {
    const versionId = sensitiveAction.targetContractVersionId;
    if (!isCurrentSensitiveContractTarget(
      versionId,
      sensitiveAction.targetRouteContractId
    )) {
      throw new Error("合同已切换，已停止退回补正");
    }
    await returnContractFinalFileWithCapability(
      routeContractId(),
      versionId,
      {
        formalFileId: requiredText(sensitiveAction.targetFormalFileId, "双方最终版"),
        reason: requiredText(values.reason, "补正原因")
      }
    );
    const completed = finishSensitiveContractAction(await completeContractLifecycleAction());
    if (completed) {
      await notifyContractContinuousApprovalCompleted({
        action: "return_final_contract",
        businessType: "contract_version",
        businessId: versionId
      });
    }
    return completed;
  } catch (error) {
    const stolenCheck = await checkContractActionStolenError(error, {
      action: "return_final_contract",
      businessType: "contract_version",
      businessId: sensitiveAction.targetContractVersionId
    });
    if (stolenCheck.handledAsStolen) {
      archiveActionMessageTone.value = "success";
      archiveActionMessage.value = stolenCheck.errorMessage;
      return finishSensitiveContractAction(true);
    }
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmFinalContractConfirmation() {
  const key = "finalConfirm";
  beginContractLifecycleAction(key);
  try {
    const versionId = sensitiveAction.targetContractVersionId;
    if (!isCurrentSensitiveContractTarget(
      versionId,
      sensitiveAction.targetRouteContractId
    )) {
      throw new Error("合同已切换，已停止归档确认");
    }
    await confirmContractFinalFileWithCapability(
      routeContractId(),
      versionId,
      {
        formalFileId: requiredText(sensitiveAction.targetFormalFileId, "双方最终版"),
        ...finalDeclarationPayload(finalArchiveConfirmations.value)
      }
    );
    const completed = finishSensitiveContractAction(await completeContractLifecycleAction());
    if (completed) {
      await notifyContractContinuousApprovalCompleted({
        action: "confirm_final_contract",
        businessType: "contract_version",
        businessId: versionId
      });
    }
    return completed;
  } catch (error) {
    const stolenCheck = await checkContractActionStolenError(error, {
      action: "confirm_final_contract",
      businessType: "contract_version",
      businessId: sensitiveAction.targetContractVersionId
    });
    if (stolenCheck.handledAsStolen) {
      archiveActionMessageTone.value = "success";
      archiveActionMessage.value = stolenCheck.errorMessage;
      return finishSensitiveContractAction(true);
    }
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmContractTransfer() {
  const key = "transferApproval";
  beginContractLifecycleAction(key);
  try {
    const contractId = routeContractId();
    const contractVersionId = currentContractVersionId();
    const toUserId = requiredText(contractArchiveForm.assignmentUserId, "目标处理人");
    await transferContractApprovalWithCapability(contractId, contractVersionId, { toUserId });
    resetContractInlineApprovalState("succeeded");
    const completed = finishSensitiveContractAction(await completeContractLifecycleAction());
    if (completed) {
      await notifyContractContinuousApprovalCompleted({
        action: "transfer",
        businessType: "contract_version",
        businessId: contractVersionId
      });
    }
    return completed;
  } catch (error) {
    const stolenCheck = await checkContractActionStolenError(error, {
      action: "transfer",
      businessType: "contract_version"
    });
    if (stolenCheck.handledAsStolen) {
      resetContractInlineApprovalState("stolen");
      await reloadContractDetail();
      archiveActionMessageTone.value = "success";
      archiveActionMessage.value = stolenCheck.errorMessage;
      return finishSensitiveContractAction(true);
    }
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmContractDelegate() {
  const key = "delegateApproval";
  beginContractLifecycleAction(key);
  try {
    const contractId = routeContractId();
    const contractVersionId = currentContractVersionId();
    const toUserId = requiredText(contractArchiveForm.assignmentUserId, "目标处理人");
    await delegateContractApprovalWithCapability(contractId, contractVersionId, { toUserId });
    resetContractInlineApprovalState("succeeded");
    const completed = finishSensitiveContractAction(await completeContractLifecycleAction());
    if (completed) {
      await notifyContractContinuousApprovalCompleted({
        action: "delegate",
        businessType: "contract_version",
        businessId: contractVersionId
      });
    }
    return completed;
  } catch (error) {
    const stolenCheck = await checkContractActionStolenError(error, {
      action: "delegate",
      businessType: "contract_version"
    });
    if (stolenCheck.handledAsStolen) {
      resetContractInlineApprovalState("stolen");
      await reloadContractDetail();
      archiveActionMessageTone.value = "success";
      archiveActionMessage.value = stolenCheck.errorMessage;
      return finishSensitiveContractAction(true);
    }
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmContractFileAccess() {
  const actionKind = sensitiveAction.kind;
  const actorId = auth.user?.id;
  const key = actionKind === "formalFilePreview"
    ? "formalFilePreview"
    : actionKind === "formalFileDownload"
      ? "formalFileDownload"
      : "download";
  beginContractLifecycleAction(key);
  try {
    const fileId = requiredText(sensitiveAction.targetFileId, "合同正式文件");
    requirePreparedContractFileDownload(fileId);
    if (actionKind === "formalFilePreview") {
      const preview = await downloadContractPrivateFileByTicket(fileId, {
        downloadReason: "合同详情在线预览",
        accessMode: "preview"
      }, "preview-blob");
      const file = documentGroups.value.flatMap(group => group.files).find(item => item.id === fileId);
      if (preview && file?.previewType && auth.user?.id === actorId &&
        isCurrentSensitiveContractTarget(sensitiveAction.targetContractVersionId, sensitiveAction.targetRouteContractId)) {
        closeDocumentPreview();
        documentPreview.value = {
          name: file.name,
          url: URL.createObjectURL(preview.blob),
          blob: preview.blob,
          type: preview.blob.type.startsWith("image/") ? "image" : file.previewType,
          objectUrl: true
        };
      }
    } else {
      await downloadContractPrivateFileByTicket(fileId, {
        downloadReason: actionKind === "formalFileDownload" ? "合同正式文件下载" : "合同归档文件下载"
      });
      toastSuccess("文件已开始下载");
    }
    return finishSensitiveContractAction(true);
  } catch (error) {
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

function captureSigningMaterialChangeSubmission(values: {
  reason: string;
  password: string;
}): SigningMaterialChangeSubmissionContext | null {
  const owner = signingMaterialChangeDialogContext.value;
  const capability = contractReviewCapability.value;
  const coordinates = capability?.signingMaterialChangeContext;
  const actionCount = capability?.availableActions.filter(
    (action) =>
      action.key === "report_signing_material_change" && action.enabled
  ).length ?? 0;
  if (
    !owner ||
    !capability ||
    !coordinates ||
    actionCount !== 1 ||
    !matchesContractIdentity(capability, owner.contractId) ||
    capability.contractVersionId !== owner.contractVersionId ||
    coordinates.expectedRevision !== owner.expectedRevision ||
    coordinates.expectedSealTaskId !==
      owner.expectedSealTaskId ||
    coordinates.expectedStatus !== owner.expectedStatus
  ) {
    signingMaterialChangeDialogError.value =
      "合同签署状态已变化，请关闭并刷新详情后重试。";
    return null;
  }
  if (archiveActionBusy.value) {
    signingMaterialChangeDialogError.value = "当前操作正在提交，请等待本次操作完成。";
    return null;
  }
  const reason = values.reason.trim();
  if (!reason) {
    signingMaterialChangeDialogError.value = "实质变化原因不能为空。";
    return null;
  }
  archiveActionBusy.value = "signingMaterialChange";
  archiveActionMessage.value = "";
  return {
    ...owner,
    submissionToken: signingMaterialChangeSubmissionToken,
    reason
  };
}

function ownsSigningMaterialChangeSubmission(
  context: SigningMaterialChangeSubmissionContext
) {
  return context.submissionToken === signingMaterialChangeSubmissionToken &&
    routeContractId() === context.routeContractId;
}

function signingMaterialChangeSubmissionIsCurrent(
  context: SigningMaterialChangeSubmissionContext
) {
  return ownsSigningMaterialChangeSubmission(context) &&
    signingMaterialChangeDialogContext.value?.contractVersionId ===
      context.contractVersionId;
}

function closeSigningMaterialChangeDialog(
  context: SigningMaterialChangeSubmissionContext
) {
  if (!ownsSigningMaterialChangeSubmission(context)) return;
  signingMaterialChangeDialogVisible.value = false;
  signingMaterialChangeDialogContext.value = null;
  signingMaterialChangeDialogError.value = "";
}

async function completeSigningMaterialChange(
  context: SigningMaterialChangeSubmissionContext
) {
  if (!signingMaterialChangeSubmissionIsCurrent(context)) return;
  const refreshed = await reloadContractDetail();
  if (!ownsSigningMaterialChangeSubmission(context)) return;
  archiveActionMessageTone.value = "success";
  archiveActionMessage.value = refreshed
    ? "签署实质变化已申报，合同已退回草稿并等待重新办理。"
    : "签署实质变化已申报，但详情刷新失败；请手动刷新，不要重复提交。";
  closeSigningMaterialChangeDialog(context);
}

async function failSigningMaterialChange(
  context: SigningMaterialChangeSubmissionContext,
  error: unknown
) {
  if (!ownsSigningMaterialChangeSubmission(context)) return;
  if (error instanceof ContractSigningMaterialChangeResultUnknownError) {
    const refreshed = await reloadContractDetail();
    if (!ownsSigningMaterialChangeSubmission(context)) return;
    const authoritative = contractReviewCapability.value;
    const confirmed =
      refreshed &&
      authoritative?.draftRevision === context.expectedRevision + 1 &&
      !authoritative.signingMaterialChangeContext;
    archiveActionMessageTone.value = confirmed ? "success" : "danger";
    archiveActionMessage.value = confirmed
      ? "申报响应曾中断，但已重新读取并确认合同已退回草稿。"
      : "申报结果暂时无法确认；系统已尝试重新读取详情。请人工核对当前状态，不要直接重复提交。";
    closeSigningMaterialChangeDialog(context);
    return;
  }
  if (!signingMaterialChangeSubmissionIsCurrent(context)) return;
  archiveActionMessageTone.value = "danger";
  const message = formatUnknownApiError(error, "未知错误");
  archiveActionMessage.value = `申报未完成：${message}`;
  signingMaterialChangeDialogError.value = archiveActionMessage.value;
}

function finishSigningMaterialChange(
  context: SigningMaterialChangeSubmissionContext
) {
  if (
    ownsSigningMaterialChangeSubmission(context) &&
    archiveActionBusy.value === "signingMaterialChange"
  ) {
    archiveActionBusy.value = "";
  }
}

function confirmSigningMaterialChange(values: {
  reason: string;
  password: string;
}) {
  return executeContractSigningMaterialChange({
    capture: () => captureSigningMaterialChangeSubmission(values),
    current: signingMaterialChangeSubmissionIsCurrent,
    stale: () => undefined,
    reason: (context) => context.reason,
    complete: completeSigningMaterialChange,
    fail: failSigningMaterialChange,
    finish: finishSigningMaterialChange
  });
}

function contractReviewOwnerScope(context: ContractReviewDialogContext) {
  return [
    context.routeContractId,
    context.contractVersionId,
    context.expectedApprovalInstanceId
  ].join("\u0000");
}

function captureContractReviewContext(
  decision: ContractApprovalReviewActionDecision,
  payload: JgInlineApprovalActionPayload
): ContractApprovalReviewActionContext | null {
  const freshDialog = currentContractReviewDialogContext(decision);
  if (
    !freshDialog ||
    archiveActionBusy.value ||
    contractReviewResultUnknown
  ) {
    contractReviewInlineError.value =
      "合同审批资格或审批坐标已变化，请刷新详情后重试。";
    contractReviewInlineErrorCode.value = null;
    return null;
  }

  const comment = (payload.comment ?? contractArchiveForm.approvalComment).trim() || undefined;
  if (decision === "reject" && !comment) {
    contractReviewInlineError.value = "驳回原因不能为空。";
    contractReviewInlineErrorCode.value = null;
    return null;
  }
  let selfReviewPayload: ReturnType<typeof buildApprovalSelfReviewPayload>;
  try {
    selfReviewPayload = buildApprovalSelfReviewPayload(
      requiresContractSelfReviewConfirmation.value,
      {
        selfReviewReason: payload.selfReviewReason || contractArchiveForm.selfReviewReason,
        confirmationPassword: payload.confirmationPassword || contractArchiveForm.selfReviewPassword
      }
    );
  } catch (error) {
    contractReviewInlineError.value = formatUnknownApiError(error, "合同自审确认信息不完整。");
    contractReviewInlineErrorCode.value = null;
    return null;
  }
  const risk = freshDialog.ownerContractRisk;
  if (
    decision === "approve" &&
    risk?.requiresExplicitConfirmation &&
    (
      !contractArchiveForm.ownerContractRiskConfirmed ||
      !sameContractReviewOwnerRisk(confirmedOwnerContractRiskSnapshot.value, risk)
    )
  ) {
    contractReviewInlineError.value = "请先勾选确认业主主合同缺失或超额风险";
    contractReviewInlineErrorCode.value = null;
    return null;
  }

  contractReviewDialogGeneration += 1;
  const operationId = ++contractReviewOperationId;
  contractReviewSubmissionToken = operationId;
  archiveActionBusy.value = "reviewApproval";
  archiveActionMessage.value = "";
  clearContractReviewInlineError();
  return {
    ownerScope: contractReviewOwnerScope(freshDialog),
    routeGeneration: detailRequestId,
    detailEpoch: detailRequestId,
    dialogGeneration: contractReviewDialogGeneration,
    operationId,
    routeContractId: freshDialog.routeContractId,
    contractId: freshDialog.contractId,
    contractVersionId: freshDialog.contractVersionId,
    expectedContractUpdatedAt: freshDialog.expectedContractUpdatedAt,
    expectedApprovalInstanceId: freshDialog.expectedApprovalInstanceId,
    expectedNodeIndex: freshDialog.expectedNodeIndex,
    expectedApprovalUpdatedAt: freshDialog.expectedApprovalUpdatedAt,
    expectedParallelApprovalEpoch: freshDialog.expectedParallelApprovalEpoch,
    decision,
    requiresSelfReviewConfirmation: requiresContractSelfReviewConfirmation.value,
    ...(comment ? { comment } : {}),
    ...selfReviewPayload,
    ownerContractRisk: risk ? { ...risk } : null,
    ownerContractRiskConfirmed: Boolean(
      risk?.requiresExplicitConfirmation &&
      contractArchiveForm.ownerContractRiskConfirmed
    )
  };
}

function ownsContractReviewSubmission(context: ContractApprovalReviewActionContext) {
  return context.operationId === contractReviewSubmissionToken &&
    context.ownerScope === contractReviewOwnerScope(context) &&
    routeContractId() === context.routeContractId;
}

function contractReviewSubmissionIsCurrent(
  context: ContractApprovalReviewActionContext
) {
  const fresh = currentContractReviewDialogContext(context.decision);
  return ownsContractReviewSubmission(context) &&
    context.routeGeneration === detailRequestId &&
    context.detailEpoch === detailRequestId &&
    context.dialogGeneration === contractReviewDialogGeneration &&
    Boolean(fresh) &&
    fresh!.contractId === context.contractId &&
    fresh!.contractVersionId === context.contractVersionId &&
    (context.expectedParallelApprovalEpoch === undefined
      ? fresh!.expectedContractUpdatedAt === context.expectedContractUpdatedAt &&
        fresh!.expectedApprovalUpdatedAt === context.expectedApprovalUpdatedAt
      : fresh!.expectedParallelApprovalEpoch === context.expectedParallelApprovalEpoch) &&
    fresh!.expectedApprovalInstanceId === context.expectedApprovalInstanceId &&
    fresh!.expectedNodeIndex === context.expectedNodeIndex &&
    sameContractReviewOwnerRisk(context.ownerContractRisk, fresh!.ownerContractRisk);
}

async function completeContractReview(
  context: ContractApprovalReviewActionContext
) {
  if (!ownsContractReviewSubmission(context)) return;
  const businessId =
    context.contractVersionId || contractDetail.value?.contractVersionId || routeContractId();
  resetContractInlineApprovalState("succeeded");
  let refreshed = false;
  try {
    refreshed = await reloadContractDetail();
  } catch {
    refreshed = false;
  }
  if (!ownsContractReviewSubmission(context)) return;
  archiveActionMessageTone.value = "success";
  archiveActionMessage.value = refreshed
    ? "合同审批已处理，权威合同详情已刷新。"
    : "合同审批已处理，但详情刷新失败；请手动刷新，不要重复提交。";
  try {
    await notifyContractContinuousApprovalCompleted({
      action: context.decision,
      businessType: "contract_version",
      businessId
    });
  } catch {
    // Continuous approval queue refresh failure must not overturn a succeeded approval decision
  }
}

function staleContractReview(context: ContractApprovalReviewActionContext) {
  if (!ownsContractReviewSubmission(context)) return;
  archiveActionMessageTone.value = "danger";
  archiveActionMessage.value =
    "合同审批资格或审批坐标已变化，本次没有提交；请刷新详情后重试。";
  contractReviewInlineError.value = archiveActionMessage.value;
  contractReviewInlineErrorCode.value = null;
}

async function failContractReview(
  context: ContractApprovalReviewActionContext,
  error: unknown
) {
  if (!ownsContractReviewSubmission(context)) return;
  if (error instanceof ContractApprovalReviewResultUnknownError) {
    const refreshed = await reloadContractDetail();
    if (!ownsContractReviewSubmission(context)) return;
    contractReviewResultUnknown = true;
    archiveActionMessageTone.value = "danger";
    archiveActionMessage.value = refreshed
      ? "审批提交结果暂时无法确认，系统已续读权威详情；请人工核对当前进度，不要重复提交。"
      : "审批提交结果暂时无法确认，权威详情也未能刷新；请重新进入合同详情核对，不要重复提交。";
    contractReviewInlineError.value = archiveActionMessage.value;
    contractReviewInlineErrorCode.value = null;
  } else {
    const stolenCheck = await checkContractActionStolenError(error, {
      action: context.decision,
      businessType: "contract_version",
      businessId: context.contractVersionId || contractDetail.value?.contractVersionId || routeContractId()
    });
    if (!ownsContractReviewSubmission(context)) return;
    if (stolenCheck.handledAsStolen) {
      resetContractInlineApprovalState("stolen");
      await reloadContractDetail();
      if (!ownsContractReviewSubmission(context)) return;
      archiveActionMessageTone.value = "success";
      archiveActionMessage.value = stolenCheck.errorMessage;
      return;
    }
    archiveActionMessageTone.value = "danger";
    archiveActionMessage.value = `合同审批未完成：${stolenCheck.errorMessage}`;
    contractReviewInlineError.value = archiveActionMessage.value;
    contractReviewInlineErrorCode.value = extractApiErrorCode(error);
  }
}

function finishContractReview(context: ContractApprovalReviewActionContext) {
  if (
    ownsContractReviewSubmission(context) &&
    archiveActionBusy.value === "reviewApproval"
  ) {
    archiveActionBusy.value = "";
  }
}

function confirmContractReviewApprove(payload: JgInlineApprovalActionPayload) {
  if (contractReviewInFlight) return contractReviewInFlight;
  const execution = executeContractApprovalReviewAction({
    decision: "approve",
    capture: () => captureContractReviewContext("approve", payload),
    preflight: (context) => prepareContractApprovalReviewAction({
      ...context,
      isCurrent: contractReviewSubmissionIsCurrent
    }),
    current: contractReviewSubmissionIsCurrent,
    stale: staleContractReview,
    complete: completeContractReview,
    fail: failContractReview,
    finish: finishContractReview
  }).then((result) => result.status === "completed");
  contractReviewInFlight = execution;
  void execution.finally(() => {
    if (contractReviewInFlight === execution) {
      contractReviewInFlight = null;
    }
  });
  return execution;
}

function confirmContractReviewReject(payload: JgInlineApprovalActionPayload) {
  if (contractReviewInFlight) return contractReviewInFlight;
  const decision = payload.returnTarget === "previous" ? "return_to_previous" : "reject";
  const execution = executeContractApprovalReviewAction({
    decision,
    capture: () => captureContractReviewContext(decision, payload),
    preflight: (context) => prepareContractApprovalReviewAction({
      ...context,
      isCurrent: contractReviewSubmissionIsCurrent
    }),
    current: contractReviewSubmissionIsCurrent,
    stale: staleContractReview,
    complete: completeContractReview,
    fail: failContractReview,
    finish: finishContractReview
  }).then((result) => result.status === "completed");
  contractReviewInFlight = execution;
  void execution.finally(() => {
    if (contractReviewInFlight === execution) {
      contractReviewInFlight = null;
    }
  });
  return execution;
}

function contractWithdrawalOwnerScope(
  context:
    | ContractWithdrawalDialogContext
    | ContractApprovalWithdrawalActionContext
) {
  return [
    context.routeContractId,
    context.contractVersionId,
    context.expectedApprovalInstanceId
  ].join("\u0000");
}

function sameContractWithdrawalCoordinates(
  expected: ContractWithdrawalDialogContext,
  actual: ContractWithdrawalDialogContext
) {
  return (
    expected.routeGeneration === actual.routeGeneration &&
    expected.detailEpoch === actual.detailEpoch &&
    expected.dialogGeneration === actual.dialogGeneration &&
    expected.routeContractId === actual.routeContractId &&
    expected.contractId === actual.contractId &&
    expected.contractVersionId === actual.contractVersionId &&
    expected.expectedContractUpdatedAt ===
      actual.expectedContractUpdatedAt &&
    expected.expectedApprovalInstanceId ===
      actual.expectedApprovalInstanceId &&
    expected.expectedNodeIndex === actual.expectedNodeIndex &&
    expected.expectedApprovalUpdatedAt ===
      actual.expectedApprovalUpdatedAt
  );
}

function captureContractWithdrawalContext(): ContractApprovalWithdrawalActionContext | null {
  const dialog = contractWithdrawalDialogContext;
  const fresh = currentContractWithdrawalCoordinates();
  if (
    !dialog ||
    !fresh ||
    !sameContractWithdrawalCoordinates(dialog, fresh) ||
    archiveActionBusy.value ||
    contractWithdrawalResultUnknown ||
    !sensitiveAction.visible ||
    sensitiveAction.kind !== "withdrawal"
  ) {
    return null;
  }

  const operationId = ++contractWithdrawalOperationId;
  contractWithdrawalSubmissionToken = operationId;
  archiveActionBusy.value = "withdrawApproval";
  archiveActionMessage.value = "";
  sensitiveAction.error = "";
  sensitiveAction.errorCode = null;
  return Object.freeze({
    action: "withdraw",
    ownerScope: contractWithdrawalOwnerScope(dialog),
    routeGeneration: dialog.routeGeneration,
    detailEpoch: dialog.detailEpoch,
    dialogGeneration: dialog.dialogGeneration,
    operationId,
    routeContractId: dialog.routeContractId,
    contractId: dialog.contractId,
    contractVersionId: dialog.contractVersionId,
    expectedContractUpdatedAt: dialog.expectedContractUpdatedAt,
    expectedApprovalInstanceId: dialog.expectedApprovalInstanceId,
    expectedNodeIndex: dialog.expectedNodeIndex,
    expectedApprovalUpdatedAt: dialog.expectedApprovalUpdatedAt
  });
}

function ownsContractWithdrawalSubmission(
  context: ContractApprovalWithdrawalActionContext
) {
  return context.operationId === contractWithdrawalSubmissionToken &&
    context.ownerScope === contractWithdrawalOwnerScope(context) &&
    routeContractId() === context.routeContractId;
}

function contractWithdrawalSubmissionIsCurrent(
  context: ContractApprovalWithdrawalActionContext
) {
  const current = currentContractWithdrawalCoordinates();
  return ownsContractWithdrawalSubmission(context) &&
    context.routeGeneration === detailRequestId &&
    context.detailEpoch === detailRequestId &&
    context.dialogGeneration === contractWithdrawalDialogGeneration &&
    sensitiveAction.visible &&
    sensitiveAction.kind === "withdrawal" &&
    Boolean(current) &&
    current?.contractId === context.contractId &&
    current.contractVersionId === context.contractVersionId &&
    current.expectedContractUpdatedAt ===
      context.expectedContractUpdatedAt &&
    current.expectedApprovalInstanceId ===
      context.expectedApprovalInstanceId &&
    current.expectedNodeIndex === context.expectedNodeIndex &&
    current.expectedApprovalUpdatedAt ===
      context.expectedApprovalUpdatedAt;
}

async function completeContractWithdrawal(
  context: ContractApprovalWithdrawalActionContext
) {
  if (!ownsContractWithdrawalSubmission(context)) return;
  resetContractInlineApprovalState("succeeded");
  const refreshed = await reloadContractDetail();
  if (!ownsContractWithdrawalSubmission(context)) return;
  archiveActionMessageTone.value = "success";
  archiveActionMessage.value = refreshed
    ? "合同审批已撤回，权威合同详情已刷新。"
    : "合同审批已撤回，但详情刷新失败；请手动刷新，不要重复提交。";
  contractWithdrawalDialogContext = null;
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
}

function staleContractWithdrawal(
  context: ContractApprovalWithdrawalActionContext
) {
  if (!ownsContractWithdrawalSubmission(context)) return;
  archiveActionMessageTone.value = "danger";
  archiveActionMessage.value =
    "合同撤回资格或审批坐标已变化，本次没有提交；请关闭对话框并刷新详情。";
  sensitiveAction.error = archiveActionMessage.value;
  sensitiveAction.errorCode = null;
}

async function failContractWithdrawal(
  context: ContractApprovalWithdrawalActionContext,
  error: unknown
) {
  if (!ownsContractWithdrawalSubmission(context)) return;
  if (error instanceof ContractApprovalWithdrawalResultUnknownError) {
    const refreshed = await reloadContractDetail();
    if (!ownsContractWithdrawalSubmission(context)) return;
    contractWithdrawalResultUnknown = true;
    archiveActionMessageTone.value = "danger";
    archiveActionMessage.value = refreshed
      ? "合同审批撤回结果暂时无法确认，系统已续读权威详情；请人工核对当前状态，不要重复提交。"
      : "合同审批撤回结果暂时无法确认，权威详情也未能刷新；请重新进入合同详情核对，不要重复提交。";
    contractWithdrawalDialogContext = null;
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    return;
  }

  archiveActionMessageTone.value = "danger";
  const message = formatUnknownApiError(error, "未知错误");
  archiveActionMessage.value = `合同审批撤回未完成：${message}`;
  sensitiveAction.error = archiveActionMessage.value;
  sensitiveAction.errorCode = extractApiErrorCode(error);
}

function finishContractWithdrawal(
  context: ContractApprovalWithdrawalActionContext
) {
  if (
    ownsContractWithdrawalSubmission(context) &&
    archiveActionBusy.value === "withdrawApproval"
  ) {
    archiveActionBusy.value = "";
  }
}

function confirmContractWithdrawal() {
  if (contractWithdrawalInFlight) return contractWithdrawalInFlight;
  const execution = executeContractApprovalWithdrawalAction({
    action: "withdraw",
    capture: captureContractWithdrawalContext,
    preflight: (context) => prepareContractApprovalWithdrawalAction({
      ...context,
      isCurrent: contractWithdrawalSubmissionIsCurrent
    }),
    current: contractWithdrawalSubmissionIsCurrent,
    stale: staleContractWithdrawal,
    complete: completeContractWithdrawal,
    fail: failContractWithdrawal,
    finish: finishContractWithdrawal
  }).then((result) => result.status === "completed");
  contractWithdrawalInFlight = execution;
  void execution.finally(() => {
    if (contractWithdrawalInFlight === execution) {
      contractWithdrawalInFlight = null;
    }
  });
  return execution;
}

async function submitContractPdfGeneration() {
  const key = "pdf";
  const contractId = routeContractId();
  const contractVersionId = currentContractVersionId();
  beginContractLifecycleAction(key);
  try {
    await generateContractPdfArchiveWithCapability(contractId, contractVersionId);
    await completeContractLifecycleAction();
  } catch (error) {
    failContractLifecycleAction(error);
  } finally {
    finishContractLifecycleAction(key);
  }
}

onMounted(async () => {
  await reloadContractDetail();
});

onBeforeUnmount(() => {
  closeDocumentPreview();
  detailRequestId += 1;
  clearContractActionTransientState();
});

useUnsavedChangesGuard({
  isDirty: computed(() =>
    Boolean(
      contractArchiveForm.approvalComment.trim() ||
      contractArchiveForm.selfReviewReason.trim() ||
      contractArchiveForm.ownerContractRiskConfirmed ||
      contractArchiveUploadFiles.value.length ||
      contractFinalUploadFiles.value.length ||
      contractFinalUploaderItems.value.length ||
      finalUploadConfirmations.value.length ||
      finalArchiveConfirmations.value.length
    )
  ),
  discardChanges: () => {
    cleanupUncommittedContractFinalUploads();
    contractArchiveForm.approvalComment = "";
    contractArchiveForm.selfReviewReason = "";
    contractArchiveForm.selfReviewPassword = "";
    contractArchiveForm.ownerContractRiskConfirmed = false;
    confirmedOwnerContractRiskSnapshot.value = null;
    contractArchiveUploadFiles.value = [];
    contractArchiveUploaderItems.value = [];
    contractFinalUploadFiles.value = [];
    contractFinalUploaderItems.value = [];
    stagedFinalAssociations.value = {};
    finalUploadConfirmations.value = [];
    finalArchiveConfirmations.value = [];
  },
  message: "当前合同审批或归档表单有尚未提交的内容，离开后已填写的信息将丢失，确定要离开吗？"
});
</script>

<style scoped>
.contract-heading-facts { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.contract-overview-split { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(280px, 0.85fr); gap: var(--jg-space-lg); align-items: start; min-width: 0; }
.contract-overview-main { display: grid; gap: var(--jg-space-lg); min-width: 0; }
.contract-overview-aside { min-width: 0; }
.archive-effect-confirmation { display: grid; gap: var(--jg-space-xs); }
.contract-inline-approval-wrap { grid-column: 1 / -1; min-width: 0; outline: none; scroll-margin-top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset) + var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }

.legacy-debt-deduct-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  margin-bottom: var(--jg-space-md);
}

.legacy-debt-deduct-strip__info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.legacy-debt-deduct-strip__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.contract-detail-page {
  max-width: min(100%, var(--jg-layout-detail-max-width));
}

.detail-cockpit {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  align-items: start;
  min-width: 0;
}

.detail-back-bar {
  display: flex;
  align-items: center;
  margin-bottom: var(--jg-space-xs);
}

.detail-cockpit__main,
.detail-cockpit__aside {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  align-content: start;
  min-width: 0;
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
  .contract-inline-approval-wrap {
    scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg));
  }

  .contract-detail-page--has-mobile-approval :deep(.jg-detail-header__actions > .t-button--variant-base.t-button--theme-primary) {
    display: none;
  }

  .detail-back-bar {
    flex-wrap: wrap;
  }

  .contract-detail-page :deep(.jg-detail-header__layout) {
    padding: var(--jg-space-md);
    gap: var(--jg-space-sm);
  }

  .contract-detail-page :deep(.jg-detail-header__actions) {
    width: 100%;
    gap: var(--jg-space-xs);
  }

  .contract-detail-page :deep(.jg-detail-header__actions > .t-button) {
    flex: 1 1 auto;
    min-width: 0;
  }

  .legacy-debt-deduct-strip {
    flex-direction: column;
    align-items: flex-start;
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

@container jg-page (max-width: 960px) {
  .contract-overview-split {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .contract-overview-split {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
