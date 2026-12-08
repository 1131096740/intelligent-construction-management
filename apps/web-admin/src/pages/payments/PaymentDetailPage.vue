<template>
  <section class="payment-detail-page jg-responsive-detail" :class="{ 'payment-detail-page--review': paymentReviewEnabled }">
    <BusinessDetailHeader
      :business-code="paymentDetailHeaderView.businessCode"
      :title="paymentDetailHeaderView.title"
      :status="paymentDetailHeaderView.status"
      :status-tone="paymentDetailHeaderView.statusTone"
      :owner="paymentReviewEnabled ? '-' : paymentDetailHeaderView.owner"
      :current-node="paymentReviewEnabled ? '-' : paymentDetailHeaderView.currentNode"
      :next-step="paymentReviewEnabled ? '-' : paymentDetailHeaderView.nextStep"
      :requested-amount="paymentReviewEnabled ? '' : paymentRequestedAmountView"
      :primary-action-label="paymentHeaderPrimaryActionLabel"
      :primary-action-disabled="detailLoading"
      @primary-action="openPrimaryAction"
    >
      <template #actions>
        <t-button
          v-if="openedFromPaymentLedger"
          variant="outline"
          @click="router.back()"
        >
          返回付款台账
        </t-button>
        <t-button
          v-if="isPaymentActionEnabled('download_approval_form')"
          variant="outline"
          :loading="actionBusy === 'approvalForm'"
          @click="requestApprovalFormDownload"
        >
          {{ paymentDetail?.availableActions.find(action => action.key === "download_approval_form")?.label ?? "下载审批单 PDF" }}
        </t-button>
        <t-button
          variant="outline"
          :disabled="detailLoading"
          @click="reloadPaymentDetail"
        >
          刷新
        </t-button>
        <t-button
          v-if="!paymentReviewEnabled"
          variant="text"
          :disabled="detailLoading || !paymentDetail"
          @click="openChainLink('/audit')"
        >
          审计记录
        </t-button>
      </template>
    </BusinessDetailHeader>

    <section
      v-if="detailLoading && !paymentDetail"
      class="detail-loading-skeleton"
      aria-label="正在读取付款详情"
      aria-busy="true"
    >
      <div class="detail-loading-skeleton__tabs">
        <span
          v-for="tab in 6"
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
      <p>正在读取审批、实付、凭证与关联记录，请稍候。</p>
    </section>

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
      <ApprovalRejectionBanner
        business-type="payment_request"
        :business-id="paymentDetail.id"
        :active="!paymentReviewEnabled"
        :refresh-key="JSON.stringify(paymentDetail)"
      />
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
      <template v-if="paymentReviewEnabled">
        <dl class="payment-review-facts" aria-label="付款审批摘要">
          <div>
            <dt>申请金额</dt>
            <dd class="payment-review-facts__amount">{{ paymentRequestedAmountView }}</dd>
          </div>
          <div>
            <dt>收款方</dt>
            <dd>{{ paymentReviewPayeeView }}</dd>
          </div>
          <div v-if="paymentReviewMatterView" class="payment-review-facts__matter">
            <dt>付款事由</dt>
            <dd>{{ paymentReviewMatterView }}</dd>
          </div>
          <div class="payment-review-facts__node">
            <dt>当前节点</dt>
            <dd>{{ paymentReviewNodeView }}</dd>
          </div>
        </dl>
      </template>

      <DutySmsStatusPanel
        v-if="auth.user?.id && paymentReviewEnabled"
        :key="`${auth.user.id}:${paymentDetail.id}:${paymentApprovalCapability?.reviewApprovalContext?.expectedApprovalInstanceId}:${paymentApprovalCapability?.reviewApprovalContext?.expectedNodeIndex}:${paymentApprovalCapability?.reviewApprovalContext?.expectedApprovalUpdatedAt}`"
        domain="payments"
        label="付款审批待办短信"
        :business-id="paymentDetail.id"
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

      <section
        v-if="!paymentReviewEnabled && activeTab === 'overview'"
        class="tab-content"
        aria-label="付款概览"
      >
        <section
          v-if="paymentDetail.businessEntryHistory?.length"
          class="content-panel"
          aria-label="付款申请提交记录"
        >
          <header class="section-heading">
            <div>
              <h2>提交记录</h2>
              <p>按付款申请创建时冻结的字段定义和值展示。</p>
            </div>
          </header>
          <BusinessEntryGrid
            v-for="snapshot in paymentDetail.businessEntryHistory"
            :key="`${snapshot.sceneKey}:${snapshot.revision}:${snapshot.frozenAt}`"
            :definition="snapshot.definition"
            :model-value="[frozenSnapshotDraft(snapshot)]"
            :readonly="true"
          />
        </section>

        <section class="content-panel content-panel--plain">
          <header class="section-heading">
            <div>
              <h2>审批与合同信息</h2>
              <p>审批状态与实际付款状态分开呈现，避免把审批通过误解为已付款。</p>
            </div>
          </header>
          <dl class="meta-grid">
            <div
              v-for="item in paymentOverviewMetaView"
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

        <section class="content-panel overview-grid">
          <div class="overview-section">
            <header class="section-heading">
              <div>
                <h2>基础信息</h2>
                <p>展示本次申请的来源、金额和经办信息。</p>
              </div>
            </header>
            <dl class="info-list">
              <template
                v-for="item in paymentBaseInfoUniqueView"
                :key="item.label"
              >
                <dt>{{ item.label }}</dt>
                <dd :class="{ 'payment-agreement-text': item.label.includes('付款约定') }">
                  {{ item.value }}
                </dd>
              </template>
            </dl>
          </div>

          <div class="overview-section">
            <header class="section-heading">
              <div>
                <h2>追溯规则</h2>
                <p>用于解释这笔付款为什么能办、如何继续办理。</p>
              </div>
            </header>
            <ul class="rule-list">
              <li
                v-for="rule in paymentTraceRulesView"
                :key="rule"
              >
                {{ rule }}
              </li>
            </ul>
          </div>
        </section>

        <div class="execution-boundary">
          <span aria-hidden="true" />
          <strong>实付办理说明</strong>
          <p>{{ paymentExecutionBlockMessageView }}</p>
        </div>
      </section>

      <section
        v-else-if="activeTab === 'process'"
        class="tab-content"
        aria-label="付款流程"
      >
        <section class="content-panel">
          <header v-if="!paymentReviewEnabled" class="section-heading">
            <div>
              <h2>当前办理动作</h2>
              <p>敏感动作先校验当前输入，再通过统一确认对话框提交。</p>
            </div>
          </header>

          <BusinessActionPanel
            v-if="!paymentReviewEnabled"
            :actions="paymentOperationalActions"
          />

          <BusinessDraftAction
            :actions="paymentDetail.availableActions"
            :blocked-reasons="paymentDetail.blockedReasons"
            :subject="paymentDraftActionSubject"
            :execute="executePaymentDraftAction"
          />

          <div
            v-if="paymentDetail.remainderWithdrawalContext && isPaymentActionEnabled('withdraw_remainder')"
            class="action-group"
          >
            <div class="action-title">
              <strong>撤回并调整余款</strong>
              <span>剩余待付 {{ formatCents(paymentDetail.remainderWithdrawalContext.remainingAmountCents) }}</span>
            </div>
            <div class="action-fields">
              <MoneyInput v-model="remainderForm.amountYuan" label="调整后的待付金额" required />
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
            v-if="paymentDetail.revisionSubmissionContext && isPaymentActionEnabled('revise_and_submit')"
            class="action-group"
          >
            <div class="action-title">
              <strong>修改并重新提交</strong>
            </div>
            <div class="action-fields">
              <MoneyInput
                v-model="paymentRevisionForm.amountYuan"
                label="申请金额"
                required
              />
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
                theme="primary"
                :loading="actionBusy === 'revision'"
                :disabled="Boolean(actionBusy)"
                @click="submitPaymentRevision"
              >
                重新提交审批
              </t-button>
            </div>
          </div>

          <t-alert
            v-if="paymentDetail.disabledReasons.length"
            theme="info"
            title="当前不可办理原因"
            :message="paymentDetail.disabledReasons.join('；')"
          />

          <BusinessEntryReadonlySnapshot
            v-for="snapshot in paymentDetail.financeEntry?.history ?? []"
            :key="snapshot.target?.entityId"
            :submitted-record="snapshot"
          />

          <div class="action-grid">
            <div
              v-if="showPaymentApprovalActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>付款审批</strong>
                <span>{{ paymentReviewNodeView }}</span>
              </div>
              <div
                v-if="paymentReviewEnabled"
                class="action-fields"
              >
                <div class="payment-review-amount">
                  <template v-if="canAdjustApprovedAmount && editingApprovedAmount">
                    <MoneyInput
                      v-model="paymentActionForm.approvedAmountYuan"
                      label="审批金额（可选）"
                      :placeholder="paymentRequestedAmountInput || '输入调整后的金额'"
                    />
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
                <label class="action-field action-field--wide">
                  <span>审批意见</span>
                  <t-textarea
                    v-model="paymentActionForm.approvalComment"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                    :placeholder="parallelPaymentReview ? '驳回时必须填写驳回意见' : '驳回时必须填写原因'"
                  />
                </label>
                <div
                  v-if="requiresPaymentSelfReviewConfirmation"
                  class="self-review-field action-field--wide"
                >
                  <t-alert
                    theme="warning"
                    title="本人申请审批二次确认"
                    message="当前单据由您本人发起，请填写独立自审原因；当前密码将在确认对话框中输入。"
                  />
                  <label class="action-field">
                    <span>自审原因 <b aria-hidden="true">*</b></span>
                    <t-textarea
                      v-model="paymentActionForm.selfReviewReason"
                      :autosize="{ minRows: 2, maxRows: 4 }"
                      placeholder="请说明独立复核依据"
                    />
                  </label>
                </div>
              </div>
              <div class="action-buttons">
                <t-button
                  v-if="paymentReviewEnabled"
                  theme="primary"
                  variant="outline"
                  :loading="actionBusy === 'approval'"
                  @click="requestApproval('approve', $event)"
                >
                  通过
                </t-button>
                <t-button
                  v-if="paymentReviewEnabled && !parallelPaymentReview"
                  theme="danger"
                  variant="outline"
                  :loading="actionBusy === 'approval'"
                  @click="requestApproval('reject', $event)"
                >
                  驳回
                </t-button>
                <t-button
                  v-if="paymentReviewEnabled && paymentApprovalCapability?.reviewApprovalContext?.canReturnForRevision"
                  theme="danger"
                  variant="outline"
                  :loading="actionBusy === 'approval'"
                  @click="requestApproval('return_to_applicant', $event)"
                >
                  驳回（退回修改）
                </t-button>
              </div>
            </div>

            <div
              v-if="!registeredExecutionCapability?.supportedDomain && isPaymentActionEnabled('record_execution')"
              class="action-group"
            >
              <div class="action-title">
                <strong>出纳实付</strong>
                <span>凭证与密码缺一不可</span>
              </div>
              <div class="action-fields">
                <MoneyInput
                  v-model="paymentActionForm.executionAmountYuan"
                  label="实付金额"
                  required
                />
                <label class="action-field">
                  <CompanyBankEventSelect
                    v-model="paymentActionForm.bankReceiptReference"
                    :project-id="paymentDetail?.projectId ?? ''"
                  />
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
                  />
                  <small>{{ paymentVoucherFileSummary }}</small>
                </div>
              </div>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('record_execution')"
                  :variant="buttonVariant('record_execution')"
                  :loading="actionBusy === 'execution'"
                  @click="requestExecution"
                >
                  确认登记实付
                </t-button>
              </div>
            </div>

            <div
              v-if="isPaymentActionEnabled('record_finance')"
              class="action-group"
            >
              <div class="action-title">
                <strong>财务入账</strong>
                <span>基于已实付金额登记</span>
              </div>
              <PaymentFinanceEntryForm
                v-if="paymentDetail.financeEntry"
                v-model:amount-yuan="paymentActionForm.financeAmountYuan"
                v-model:occurred-at="paymentActionForm.occurredAt"
                :definition="paymentDetail.financeEntry.definition"
                :disabled="Boolean(actionBusy)"
              />
              <t-alert
                v-else
                theme="warning"
                title="财务入账字段尚未加载，请刷新后重试"
              />
              <t-button
                :theme="buttonTheme('record_finance')"
                :variant="buttonVariant('record_finance')"
                :loading="actionBusy === 'finance'"
                :disabled="!paymentDetail.financeEntry"
                @click="requestFinance"
              >
                确认入账
              </t-button>
            </div>

            <div
              v-if="isPaymentActionEnabled('archive_pdf')"
              class="action-group"
            >
              <div class="action-title">
                <strong>归档文件</strong>
                <span>上传或生成财务归档件</span>
              </div>
              <div class="action-field">
                <span>财务归档 PDF</span>
                <t-upload
                  v-model="paymentPdfArchiveFiles"
                  theme="file-input"
                  :auto-upload="false"
                  :max="1"
                  :accept="PDF_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :size-limit="pdfArchiveUploadSizeLimit"
                  :disabled="actionBusy === 'pdfArchive'"
                  placeholder="选择财务归档 PDF"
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
                  登记归档
                </t-button>
                <t-button
                  variant="outline"
                  :loading="actionBusy === 'pdfGenerate'"
                  @click="requestGeneratedPdfArchive"
                >
                  生成归档文件
                </t-button>
              </div>
            </div>

            <div
              v-if="showPaymentAssistanceActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>审批辅助</strong>
                <span>撤回、催办、转审与委托</span>
              </div>
              <label
                v-if="isPaymentActionEnabled('transfer_approval') || isPaymentActionEnabled('delegate_approval')"
                class="action-field"
              >
                <span>目标处理人</span>
                <t-select
                  v-model="paymentActionForm.assignmentUserId"
                  :options="assignmentUserOptions"
                  placeholder="请选择"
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
                  撤回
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

            <div
              v-if="isPaymentActionEnabled('download_file')"
              class="action-group"
            >
              <div class="action-title">
                <strong>敏感文件下载</strong>
                <span>签发短时效票据并记录审计</span>
              </div>
              <label class="action-field">
                <span>付款文件 <b aria-hidden="true">*</b></span>
                <t-select
                  v-model="paymentActionForm.downloadFileId"
                  :options="paymentEvidenceFileOptions"
                  placeholder="请选择"
                />
              </label>
              <t-button
                variant="outline"
                :loading="actionBusy === 'download'"
                @click="requestPaymentFileDownload()"
              >
                下载文件
              </t-button>
            </div>
          </div>
        </section>
      </section>

      <section
        v-else-if="activeTab === 'evidence'"
        class="tab-content"
        aria-label="付款凭证资料"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>凭证与归档资料</h2>
              <p>文件下载须校验权限、当前密码和下载原因，并记录审计。</p>
            </div>
          </header>
          <EvidenceFileCards :files="paymentEvidenceFilesView">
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
      </section>

      <section
        v-else-if="activeTab === 'execution'"
        class="tab-content"
        aria-label="付款实付与入账"
      >
        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>实付与入账覆盖</h2>
              <p>按实付记录核对付款凭证、已入账与未入账金额。</p>
            </div>
          </header>
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="paymentExecutionCoverageColumns"
            :data="paymentExecutionCoverageRowsView"
            empty="暂无实付或入账记录"
          />
        </section>

        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>实付分摊台账</h2>
              <p>按系统台账核对各笔实付的来源分摊与抵扣。</p>
            </div>
          </header>
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="paymentExecutionAllocationColumns"
            :data="paymentExecutionAllocationRowsView"
            empty="暂无实付分摊数据"
          />
        </section>
      </section>

      <section
        v-else-if="activeTab === 'related'"
        class="tab-content"
        aria-label="付款关联记录"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>业务链路</h2>
              <p>查看当前付款关联的合同、结算及其他业务记录。</p>
            </div>
          </header>
          <div class="chain-links">
            <t-link
              v-for="link in paymentDetailChainLinksView"
              :key="link.to"
              theme="primary"
              @click="openChainLink(link.to)"
            >
              {{ link.label }}
            </t-link>
            <EmptyBusinessState
              v-if="!paymentDetailChainLinksView.length"
              title="暂无关联记录"
              description="当前付款暂无可跳转的关联业务记录。"
            />
          </div>
        </section>
      </section>

      <section
        v-else-if="activeTab === 'audit'"
        class="tab-content"
        aria-label="付款审计"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>审批与办理时间线</h2>
              <p>这里展示当前付款详情返回的时间线；全量安全审计请进入审计台账。</p>
            </div>
            <t-button
              variant="outline"
              @click="openChainLink('/audit')"
            >
              打开审计台账
            </t-button>
          </header>
          <ApprovalTimeline :items="paymentApprovalTimelineView" />
        </section>
      </section>
    </template>

    <section
      v-if="routePaymentId() && registeredExecutionCapability?.supportedDomain !== false && (!paymentReviewEnabled || activeTab === 'execution')"
      id="registered-payment-entry"
      aria-label="统一实付办理"
    >
      <t-alert
        v-if="registeredExecutionCapability?.supportedDomain && registeredExecutionCapability.blockedReason"
        theme="warning"
        :message="registeredExecutionCapability.blockedReason"
      />
      <t-alert
        v-if="registeredDetailRefreshWarning"
        theme="warning"
        :message="registeredDetailRefreshWarning"
      />
      <RegisteredPaymentExecutionPanel
        :key="routePaymentId()"
        :payment-reference="routePaymentId()"
        @recorded="refreshRegisteredPaymentDetail"
      />
    </section>

    <t-dialog
      v-model:visible="remainderConfirmationVisible"
      header="确认撤回原申请余款"
      :confirm-btn="{ content: '确认提交', loading: actionBusy === 'remainderWithdrawal' }"
      @confirm="submitRemainderWithdrawal"
    >
      <p>系统会停止原申请的余款登记，并保留原审批和实付记录。</p>
      <p v-if="preparedRemainderWithdrawal">调整后的待付金额为 {{ preparedRemainderWithdrawal.amountYuan }} 元。</p>
    </t-dialog>

    <SensitiveActionDialog
      v-if="paymentReviewActionEnabled('review_approval') && sensitiveAction.kind === 'approvalApprove'"
      v-model="sensitiveAction.visible"
      placement="center"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :require-password="sensitiveAction.requirePassword"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="actionBusy === 'approval'"
      :error="sensitiveAction.error"
      @confirm="confirmPaymentApprovalApprove"
      @cancel="cancelPaymentApprovalReview"
    >
      <template #summary>
        <dl class="payment-confirmation-facts" aria-label="本次批准付款信息">
          <div>
            <dt>最终批准金额</dt>
            <dd>{{ paymentReviewConfirmation.amountText }}</dd>
          </div>
          <div>
            <dt>收款方</dt>
            <dd>{{ paymentReviewConfirmation.payeeName }}</dd>
          </div>
        </dl>
      </template>
    </SensitiveActionDialog>
    <SensitiveActionDialog
      v-if="paymentReviewActionEnabled('review_approval') && sensitiveAction.kind === 'approvalReject' && paymentReviewConfirmation.decision === 'reject'"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :require-password="sensitiveAction.requirePassword"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="actionBusy === 'approval'"
      :error="sensitiveAction.error"
      @confirm="confirmPaymentApprovalReject"
      @cancel="cancelPaymentApprovalReview"
    />
    <SensitiveActionDialog
      v-if="paymentReviewActionEnabled('review_approval') && sensitiveAction.kind === 'approvalReject' && paymentReviewConfirmation.decision === 'return_to_applicant'"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-reason="sensitiveAction.requireReason"
      :require-password="sensitiveAction.requirePassword"
      :reason-label="sensitiveAction.reasonLabel"
      :loading="actionBusy === 'approval'"
      :error="sensitiveAction.error"
      @confirm="confirmPaymentApprovalReturn"
      @cancel="cancelPaymentApprovalReview"
    />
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
      @confirm="confirmPaymentExecution"
      @cancel="cancelPaymentExecution"
    />
    <SensitiveActionDialog
      v-if="sensitiveAction.kind !== 'approvalApprove' && sensitiveAction.kind !== 'approvalReject' && sensitiveAction.kind !== 'execution'"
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
      @confirm="executeSensitiveAction"
      @cancel="sensitiveAction.error = ''"
    />
    <ApprovalProgressPanel
      v-if="!paymentReviewEnabled || activeTab === 'process' || activeTab === 'audit'"
      business-type="payment_request"
      presentation="diagram"
      :business-id="paymentDetail?.id"
      :refresh-key="JSON.stringify(paymentDetail)"
    />
  </section>
</template>

<script setup lang="ts">
import { chinaDateTimeInput, requiredPastChinaDate } from "@jiangkong/shared-domain";
import CompanyBankEventSelect from "../../components/CompanyBankEventSelect.vue";
import type { BusinessEntryDraftPayload, BusinessEntryFrozenSnapshot, CoreFlowTone } from "@jiangkong/shared-domain";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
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
import { formatUnknownApiError } from "../../api/error-message";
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
  recordPaymentFinance,
  recordPaymentPdfArchive,
  reviseAndSubmitPaymentRequest,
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
import ApprovalTimeline from "../../components/ApprovalTimeline.vue";
import BusinessActionPanel from "../../components/BusinessActionPanel.vue";
import BusinessDraftAction, {
  type BusinessDraftActionRequest
} from "../../components/BusinessDraftAction.vue";
import BusinessDetailHeader from "../../components/BusinessDetailHeader.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import { useAuthStore } from "../../auth/auth.store";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import EvidenceFileCards from "../../components/EvidenceFileCards.vue";
import MoneyInput from "../../components/MoneyInput.vue";
import BusinessEntryReadonlySnapshot from "../../components/BusinessEntryReadonlySnapshot.vue";
import BusinessEntryGrid from "../../components/BusinessEntryGrid.vue";
import PaymentFinanceEntryForm from "./PaymentFinanceEntryForm.vue";
import RegisteredPaymentExecutionPanel from "./RegisteredPaymentExecutionPanel.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import { formatContractVersionLabel } from "../contracts/contract-labels";
import {
  CORE_ARCHIVE_UPLOAD_POLICY,
  PDF_ARCHIVE_UPLOAD_POLICY
} from "../../components/file-upload-policy.config";
import { buildFileUploadSummary } from "../../components/file-upload-summary.config";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import type {
  PaymentDetailTone,
  PaymentExecutionAllocationRow,
  PaymentExecutionCoverageRow
} from "./payment-detail.config";
import {
  buildPaymentDetailHeader,
  paymentDetailTabs,
  paymentExecutionAllocationColumns,
  paymentExecutionCoverageColumns
} from "./payment-detail.config";

type SensitiveActionKind =
  | "approvalApprove"
  | "approvalReject"
  | "approvalFormDownload"
  | "execution"
  | "finance"
  | "pdfArchive"
  | "pdfGenerate"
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
const router = useRouter();
const openedFromPaymentLedger = computed(() => {
  const state = window.history.state;
  return state?.paymentLedgerOrigin === routePaymentId() &&
    typeof state.back === "string" && state.back.split("?")[0] === "/付款管理";
});
const currentPaymentRouteId = computed(routePaymentId);
const paymentDetail = ref<PaymentLifecycleDetailReadModel | null>(null);
const paymentApprovalCapability =
  ref<PaymentLifecycleDetailReadModel | null>(null);
let paymentApprovalCapabilityGeneration = 0;
const detailLoading = ref(false);
const paymentDetailLoadError = ref("");
const props = defineProps<{ initialRecordTab?: "execution" }>();
const selectedTab = ref<string | null>(props.initialRecordTab ?? (route.query?.tab === "execution" ? "execution" : null));
const activeTab = computed({
  get: () => selectedTab.value ?? (paymentReviewEnabled.value ? "process" : "overview"),
  set: (value: string) => { selectedTab.value = value; }
});
const [paymentSourceTab, paymentProcessTab, ...paymentRecordTabs] = paymentDetailTabs;
const visiblePaymentDetailTabs = computed(() => paymentReviewEnabled.value
  ? [{ ...paymentProcessTab, label: "审批办理" }, paymentSourceTab, ...paymentRecordTabs]
  : paymentDetailTabs);
const assignmentUsers = ref<Array<{ id: string; name: string }>>([]);
const actionBusy = ref("");
const actionMessage = ref("");
const registeredDetailRefreshWarning = ref("");
const actionMessageTone = ref<"success" | "danger">("success");
const paymentVoucherFiles = ref<UploadFile[]>([]);
const paymentPdfArchiveFiles = ref<UploadFile[]>([]);
let paymentDetailRequestId = 0;
let paymentDetailRouteGeneration = 0;
let paymentDetailEpoch = 0;
let paymentReviewDialogGeneration = 0;
let paymentReviewTrigger: HTMLElement | null = null;
let paymentReviewOperationSequence = 0;
let paymentReviewBusyOwnerId = 0;
let paymentReviewComponentActive = true;
const paymentReviewOwnerScope = globalThis.crypto.randomUUID();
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
  error: ""
});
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
const paymentActionForm = reactive({
  bankReceiptReference:"",
  approvedAmountYuan: "",
  approvalComment: "",
  selfReviewReason: "",
  executionAmountYuan: "",
  paidAt: toDatetimePickerValue(new Date()),
  financeAmountYuan: "",
  occurredAt: toDatetimePickerValue(new Date()),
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
  paymentBaseInfoView.value.find((item) => ["收款方", "收款方名称", "收款单位"].includes(item.label))?.value || "未登记"
);
const paymentReviewMatterView = computed(() =>
  paymentBaseInfoView.value.find((item) => item.label === "本次付款事项")?.value.trim() || ""
);
const paymentReviewNodeView = computed(() =>
  paymentDetailHeaderView.value.currentNode
);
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
    }))
  );
});
const registeredExecutionCapability = computed(() => paymentDetail.value?.registeredExecutionCapability);
const paymentTraceRulesView = computed(() => paymentDetail.value?.traceRules ?? []);
const paymentExecutionAllocationRowsView = computed<PaymentExecutionAllocationRow[]>(() =>
  (paymentDetail.value?.executionAllocations ?? []).map((allocation) => ({
    id: allocation.id,
    executionCode: allocation.executionCode,
    settlementNo: allocation.settlementNo,
    stageName: allocation.stageName,
    allocationType: allocation.allocationType,
    amount: formatCents(allocation.amountCents)
  }))
);
const paymentExecutionCoverageRowsView = computed<PaymentExecutionCoverageRow[]>(() =>
  paymentDetail.value?.executionCoverages ?? []
);
const paymentExecutionBlockMessageView = computed(
  () => paymentDetail.value?.executionBlockMessage ?? "详情读取成功后显示付款执行规则。"
);
const paymentDetailChainLinksView = computed(() => paymentDetail.value?.chainLinks ?? []);
const paymentEvidenceFilesView = computed(() =>
  (paymentDetail.value?.evidenceFiles ?? []).map((file) => ({
    ...file,
    businessRef: paymentDetail.value?.id ?? "当前付款",
    auditHint: "下载需当前密码、下载原因和短时效链接，并记录审计"
  }))
);
const paymentApprovalTimelineView = computed(() => paymentDetail.value?.approvalTimeline ?? []);
const paymentEvidenceFileOptions = computed(() =>
  paymentEvidenceFilesView.value
    .filter((file) => file.canDownload)
    .map((file) => ({ label: `${file.fileName}（${file.purpose}）`, value: file.fileId }))
);
const selectedPaymentVoucherFile = computed(() => selectedUploadFile(paymentVoucherFiles.value));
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
const paymentOperationalActions = computed(() =>
  (paymentDetail.value?.availableActions ?? []).filter(
    (action) => !["abandon_application", "revise_and_submit", "withdraw_remainder"].includes(action.key) &&
      !(registeredExecutionCapability.value?.supportedDomain && action.key === "record_execution")
  )
);
const paymentDraftActionSubject = computed(() => ({
  businessCode: paymentDetail.value?.id ?? "—",
  name: paymentDetail.value?.title ?? "付款申请",
  lastSavedAt: paymentDetail.value?.lifecycleUpdatedAt ?? "更新时间未读取",
  impactScope: "结束当前退回待修改申请；审批、附件与操作历史继续保留"
}));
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
  return !registeredExecutionCapability.value?.supportedDomain && Boolean(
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
const canAdjustApprovedAmount = computed(() => !parallelPaymentReview.value);
const requiresPaymentSelfReviewConfirmation = computed(
  () =>
    paymentApprovalCapability.value?.availableActions.find(
      (action) => action.key === "review_approval" && action.enabled
    )?.requiresSelfReviewConfirmation === true
);
const showPaymentApprovalActions = computed(() => paymentReviewEnabled.value);
const showPaymentAssistanceActions = computed(
  () =>
    isPaymentActionEnabled("withdraw_approval") ||
    isPaymentActionEnabled("remind_approval") ||
    isPaymentActionEnabled("transfer_approval") ||
    isPaymentActionEnabled("delegate_approval")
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

async function executePaymentDraftAction(request: BusinessDraftActionRequest) {
  if (request.action !== "abandon_application") {
    throw new Error("当前付款申请不支持该结束操作，请刷新后重试");
  }
  const detail = paymentDetail.value;
  if (!detail?.lifecycleUpdatedAt) {
    throw new Error("付款申请版本信息未读取，请刷新详情后重试");
  }
  const action = detail.availableActions.find(
    (item) => item.key === request.action && item.enabled
  );
  if (!action) throw new Error("当前放弃申请操作已不可用，请刷新后重试");
  const reason = request.reason.trim();
  if (!reason) throw new Error("请填写放弃申请原因");
  const succeeded = await runPaymentAction("abandonApplication", () =>
    abandonPaymentRequestWithCapability(detail.id, {
      expectedUpdatedAt: detail.lifecycleUpdatedAt as string,
      reason
    })
  );
  if (!succeeded) throw new Error(actionMessage.value || "放弃付款申请失败，请重试");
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
  void router.push(to);
}

function openPrimaryAction() {
  if (!paymentHeaderPrimaryAction.value) return;
  if (registeredExecutionCapability.value?.supportedDomain && paymentHeaderPrimaryAction.value.key === "record_execution") {
    requestAnimationFrame(() => {
      document.getElementById("registered-payment-entry")?.scrollIntoView({ block: "start" });
    });
    return;
  }
  activeTab.value = "process";
  requestAnimationFrame(() => {
    document.querySelector(".action-grid")?.scrollIntoView({ block: "start" });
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
    if (!refreshed) registeredDetailRefreshWarning.value = "实际付款已登记，付款详情暂未刷新，请点击刷新核对；无需重复登记。";
  } catch {
    if (isCurrent()) registeredDetailRefreshWarning.value = "实际付款已登记，付款详情暂未刷新，请点击刷新核对；无需重复登记。";
  }
}

async function reloadPaymentDetail() {
  const requestId = ++paymentDetailRequestId;
  const routeGeneration = paymentDetailRouteGeneration;
  const paymentId = routePaymentId();
  paymentDetailEpoch += 1;
  invalidatePaymentReviewDialog(true);
  invalidatePaymentExecutionDialog(true);
  paymentApprovalCapabilityGeneration += 1;
  paymentApprovalCapability.value = null;
  if (!paymentId) {
    paymentDetail.value = null;
    paymentDetailLoadError.value = "缺少付款编号，无法定位单据。请返回付款台账重新进入。";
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
    const evidenceFileIds = viewDetail.evidenceFiles.map(
      (file) => file.fileId
    );
    paymentApprovalCapabilityGeneration += 1;
    paymentApprovalCapability.value = serverDetail;
    paymentDetail.value = viewDetail;
    const revision = viewDetail.revisionSubmissionContext;
    Object.assign(paymentRevisionForm, {
      amountYuan: revision ? centsTextToYuanText(revision.requestedAmountCents) : "",
      paymentMatter: revision?.paymentMatter ?? "",
      amountCalculationExplanation: revision?.amountCalculationExplanation ?? ""
    });
    registeredDetailRefreshWarning.value = "";
    if (!evidenceFileIds.includes(paymentActionForm.downloadFileId)) {
      paymentActionForm.downloadFileId = evidenceFileIds[0] ?? "";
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

function isPaymentReviewKind(
  kind: SensitiveActionKind | null
): kind is "approvalApprove" | "approvalReject" {
  return kind === "approvalApprove" || kind === "approvalReject";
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

function invalidatePaymentReviewDialog(close: boolean) {
  paymentReviewDialogGeneration += 1;
  clearPaymentReviewConfirmation();
  paymentReviewTrigger = null;
  if (close && isPaymentReviewKind(sensitiveAction.kind)) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    sensitiveAction.error = "";
  }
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
  }
}

function clearPaymentDetailTransientState() {
  const reviewOwnedBusy =
    paymentReviewBusyOwnerId !== 0 && actionBusy.value === "approval";
  paymentDetailRouteGeneration += 1;
  paymentDetailRequestId += 1;
  paymentDetailEpoch += 1;
  invalidatePaymentReviewDialog(true);
  invalidatePaymentExecutionDialog(true);
  paymentReviewBusyOwnerId = 0;
  paymentApprovalCapabilityGeneration += 1;
  paymentApprovalCapability.value = null;
  paymentDetail.value = null;
  detailLoading.value = false;
  paymentDetailLoadError.value = "";
  selectedTab.value = null;
  actionMessage.value = "";
  registeredDetailRefreshWarning.value = "";
  paymentVoucherFiles.value = [];
  paymentPdfArchiveFiles.value = [];
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.withdrawal = undefined;
  sensitiveAction.delegation = undefined;
  sensitiveAction.error = "";
  useRequestedApprovalAmount();
  paymentActionForm.approvalComment = "";
  paymentActionForm.selfReviewReason = "";
  paymentActionForm.executionAmountYuan = "";
  paymentActionForm.paidAt = toDatetimePickerValue(new Date());
  paymentActionForm.financeAmountYuan = "";
  paymentActionForm.occurredAt = toDatetimePickerValue(new Date());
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
  return `¥${centsTextToYuanText(amountCents)}`;
}

function requiredText(raw: string, label: string) {
  const value = raw.trim();
  if (!value) throw new Error(`${label}不能为空`);
  return value;
}

function currentPaymentId() {
  return requiredText(paymentDetail.value?.id ?? "", "付款编号");
}

function apiDownloadUrl(url: string) {
  return url.startsWith("/files/") ? `/api${url}` : url;
}

function selectedUploadFile(files: UploadFile[]) {
  const rawFile = files[0]?.raw;
  return rawFile instanceof File ? rawFile : null;
}

function setActionError(error: unknown, fallback: string) {
  actionMessageTone.value = "danger";
  actionMessage.value = `${formatUnknownApiError(error, fallback)}。请修正后重试。`;
}

function openSensitiveAction(
  kind: SensitiveActionKind,
  config: Pick<SensitiveActionState, "title" | "description"> &
    Partial<Pick<SensitiveActionState, "confirmText" | "confirmTheme" | "requireReason" | "requirePassword" | "reasonLabel" | "withdrawal" | "delegation">>
) {
  if (!isPaymentReviewKind(kind)) invalidatePaymentReviewDialog(false);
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
    error: ""
  });
}

function useRequestedApprovalAmount() {
  editingApprovedAmount.value = false;
  paymentActionForm.approvedAmountYuan = "";
}

function requestApproval(decision: PaymentApprovalReviewActionDecision, event?: MouseEvent) {
  const paymentId = paymentApprovalCapability.value?.id;
  const coordinates = paymentApprovalCapability.value?.reviewApprovalContext;
  let approvedAmountCents: string | undefined;
  try {
    if (
      !paymentReviewEnabled.value ||
      !paymentId ||
      !coordinates ||
      (decision === "return_to_applicant" && !coordinates.canReturnForRevision) ||
      routePaymentId() !== paymentId
    ) {
      throw new Error("付款审批资格或审批坐标未读取，请刷新详情后重试");
    }
    if (actionBusy.value || paymentReviewBusyOwnerId !== 0) {
      throw new Error("当前审批正在提交，请等待本次操作完成");
    }
    if (decision === "approve" && canAdjustApprovedAmount.value) {
      approvedAmountCents = optionalYuanAmount(paymentActionForm.approvedAmountYuan, "审批金额");
    } else if (decision !== "approve") {
      requiredText(paymentActionForm.approvalComment, "驳回原因");
    }
    if (requiresPaymentSelfReviewConfirmation.value) {
      buildApprovalSelfReviewPayload(true, {
        selfReviewReason: paymentActionForm.selfReviewReason,
        confirmationPassword: "validation"
      });
    }
  } catch (error) {
    setActionError(error, "付款审批信息不完整，请修正后重试。");
    return;
  }

  const trigger = event?.currentTarget;
  paymentReviewTrigger = trigger && trigger instanceof HTMLElement ? trigger : null;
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
    requiresSelfReviewConfirmation:
      requiresPaymentSelfReviewConfirmation.value
  });
  openSensitiveAction(decision === "approve" ? "approvalApprove" : "approvalReject", {
    title: decision === "approve" ? "确认通过付款审批？" : decision === "return_to_applicant" ? "确认退回付款申请？" : "确认驳回付款审批？",
    description: decision === "approve"
      ? parallelPaymentReview.value
        ? "所有待办岗位都通过后，付款申请才进入已批待付。"
        : "全部审批通过后，仍需财务或出纳登记实际付款。"
      : decision === "return_to_applicant" ? "本轮审批将终止，原申请人修改后可重新提交。" : "驳回后本轮审批将终止，驳回原因会写入审批历史。",
    confirmText: decision === "approve" ? "确认通过" : decision === "return_to_applicant" ? "确认退回" : "确认驳回",
    confirmTheme: decision === "approve" ? "primary" : "danger",
    requirePassword: requiresPaymentSelfReviewConfirmation.value
  });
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
  const expectedKind =
    context.decision === "approve" ? "approvalApprove" : "approvalReject";
  return (
    sensitiveAction.visible &&
    sensitiveAction.kind === expectedKind &&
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
  password: string
): PaymentApprovalReviewActionContext | null {
  const expectedKind =
    decision === "approve" ? "approvalApprove" : "approvalReject";
  const coordinates = paymentReviewConfirmation;
  if (
    sensitiveAction.kind !== expectedKind ||
    !sensitiveAction.visible ||
    coordinates.dialogGeneration !== paymentReviewDialogGeneration ||
    !coordinates.paymentId ||
    !coordinates.expectedPaymentUpdatedAt ||
    !coordinates.expectedApprovalInstanceId ||
    !Number.isInteger(coordinates.expectedNodeIndex) ||
    coordinates.expectedNodeIndex < 0 ||
    !coordinates.expectedApprovalUpdatedAt
  ) {
    sensitiveAction.error =
      "审批上下文已失效，请重新打开付款审批确认";
    return null;
  }
  if (actionBusy.value || paymentReviewBusyOwnerId !== 0) {
    sensitiveAction.error = "当前审批正在提交，请等待本次操作完成";
    return null;
  }

  try {
    const { approvedAmountCents } = coordinates;
    const comment = paymentActionForm.approvalComment.trim() || undefined;
    if (decision !== "approve" && !comment) {
      throw new Error("退回或驳回原因不能为空");
    }
    const selfReviewPayload = buildApprovalSelfReviewPayload(
      coordinates.requiresSelfReviewConfirmation,
      {
        selfReviewReason: paymentActionForm.selfReviewReason,
        confirmationPassword: password
      }
    );
    const context = Object.freeze({
      ownerScope: paymentReviewOwnerScope,
      routeGeneration: paymentDetailRouteGeneration,
      detailEpoch: paymentDetailEpoch,
      dialogGeneration: coordinates.dialogGeneration,
      operationId: ++paymentReviewOperationSequence,
      paymentId: coordinates.paymentId,
      expectedPaymentUpdatedAt:
        coordinates.expectedPaymentUpdatedAt,
      expectedApprovalInstanceId:
        coordinates.expectedApprovalInstanceId,
      expectedNodeIndex: coordinates.expectedNodeIndex,
      expectedApprovalUpdatedAt:
        coordinates.expectedApprovalUpdatedAt,
      decision,
      requiresSelfReviewConfirmation:
        coordinates.requiresSelfReviewConfirmation,
      ...(approvedAmountCents ? { approvedAmountCents } : {}),
      ...(comment ? { comment } : {}),
      ...selfReviewPayload
    });
    paymentReviewBusyOwnerId = context.operationId;
    actionBusy.value = "approval";
    actionMessage.value = "";
    sensitiveAction.error = "";
    return context;
  } catch (error) {
    sensitiveAction.error = formatUnknownApiError(
      error,
      "付款审批信息不完整，请修正后重试"
    );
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

async function completePaymentReview(
  context: PaymentApprovalReviewActionContext
) {
  if (!paymentReviewContextIsCurrent(context)) return;
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.error = "";
  paymentActionForm.selfReviewReason = "";
  actionMessageTone.value = "success";
  actionMessage.value =
    context.decision === "approve"
      ? parallelPaymentReview.value ? "当前岗位审批已提交。" : "付款审批已通过，当前仅进入已批待付。"
      : context.decision === "return_to_applicant" ? "付款申请已退回修改。" : "付款审批已驳回。";
  await reloadPaymentDetail();
}

function failPaymentReview(
  context: PaymentApprovalReviewActionContext,
  error: unknown
) {
  if (!paymentReviewContextIsCurrent(context)) return;
  const reason =
    formatUnknownApiError(error, "付款审批操作失败");
  actionMessageTone.value = "danger";
  actionMessage.value =
    `操作未完成：${reason}。已保留当前输入，请核对后重试。`;
  sensitiveAction.error = reason;
}

function finishPaymentReview(
  context: PaymentApprovalReviewActionContext
) {
  if (paymentReviewBusyOwnerId !== context.operationId) return;
  paymentReviewBusyOwnerId = 0;
  if (actionBusy.value === "approval") actionBusy.value = "";
}

function confirmPaymentApprovalApprove(values: {
  reason: string;
  password: string;
}) {
  return executePaymentApprovalReviewAction({
    decision: "approve",
    capture: () =>
      capturePaymentReviewContext("approve", values.password),
    preflight: (context) =>
      preparePaymentApprovalReviewAction({
        ...context,
        decision: "approve",
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmPaymentApprovalReject(values: {
  reason: string;
  password: string;
}) {
  return executePaymentApprovalReviewAction({
    decision: "reject",
    capture: () =>
      capturePaymentReviewContext("reject", values.password),
    preflight: (context) =>
      preparePaymentApprovalReviewAction({
        ...context,
        decision: "reject",
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

function confirmPaymentApprovalReturn(values: {
  reason: string;
  password: string;
}) {
  return executePaymentApprovalReviewAction({
    decision: "return_to_applicant",
    capture: () =>
      capturePaymentReviewContext("return_to_applicant", values.password),
    preflight: (context) =>
      preparePaymentApprovalReviewAction({
        ...context,
        decision: "return_to_applicant",
        isCurrent: paymentReviewContextIsCurrent
      }),
    current: preparedPaymentReviewIsCurrent,
    complete: completePaymentReview,
    fail: failPaymentReview,
    finish: finishPaymentReview
  });
}

async function cancelPaymentApprovalReview() {
  if (paymentReviewBusyOwnerId !== 0) {
    sensitiveAction.visible = true;
    sensitiveAction.error =
      "当前审批正在提交，请等待本次操作完成";
    return;
  }
  const trigger = paymentReviewTrigger;
  invalidatePaymentReviewDialog(true);
  await nextTick();
  if (trigger?.isConnected) trigger.focus();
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
    const paidAt = toIsoDatetime(
      paymentActionForm.paidAt,
      "付款时间"
    );
    paymentExecutionDialogGeneration += 1;
    paymentExecutionSelection = Object.freeze({
      bankReceiptReference:paymentActionForm.bankReceiptReference,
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
    confirmText: "确认登记实付",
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
  const request = recordPaymentExecutionWithUpload(
    selection.paymentId,
    {
      bankReceiptReference:selection.bankReceiptReference,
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
      sensitiveAction.visible = false;
      sensitiveAction.kind = null;
      sensitiveAction.error = "";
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
          `操作未完成：${reason}。已保留当前凭证与幂等请求，可直接重试。`;
        sensitiveAction.error = reason;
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

function requestFinance() {
  try {
    currentPaymentId();
    parseYuanAmount(paymentActionForm.financeAmountYuan, "入账金额");
    toIsoDatetime(paymentActionForm.occurredAt, "入账时间");
  } catch (error) {
    setActionError(error, "入账信息不完整，请修正后重试。");
    return;
  }
  openSensitiveAction("finance", {
    title: "确认财务入账？",
    description: "提交后将记录入账金额、发生时间、经办人和审计日志，用于财务台账核对。",
    confirmText: "确认入账",
    requirePassword: true
  });
}

function requestPdfArchive() {
  if (!selectedPaymentPdfArchiveFile.value) {
    setActionError(new Error("财务归档 PDF 不能为空"), "归档文件不完整，请重试。");
    return;
  }
  openSensitiveAction("pdfArchive", {
    title: "确认登记财务归档？",
    description: "系统将上传所选 PDF 并把文件关联到当前付款记录。",
    confirmText: "确认登记归档"
  });
}

function requestGeneratedPdfArchive() {
  openSensitiveAction("pdfGenerate", {
    title: "确认生成付款归档文件？",
    description: "系统将基于当前付款事实生成归档文件，不修改付款业务状态。",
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

function requestPaymentFileDownload(fileId = paymentActionForm.downloadFileId) {
  if (!isPaymentActionEnabled("download_file")) return;
  try {
    paymentActionForm.downloadFileId = requiredText(fileId, "付款文件");
  } catch (error) {
    setActionError(error, "请选择付款文件后重试。");
    return;
  }
  openSensitiveAction("fileDownload", {
    title: "确认下载敏感付款文件？",
    description: "系统将校验当前单据可见权限，签发短时效下载票据，并记录文件、单据和访问审计。",
    confirmText: "确认下载"
  });
}

async function executeSensitiveAction(values: { reason: string; password: string }) {
  sensitiveAction.error = "";
  let succeeded = false;
  try {
    switch (sensitiveAction.kind) {
      case "approvalFormDownload":
        succeeded = await performApprovalFormDownload(values);
        break;
      case "finance":
        succeeded = await performFinance(values.password);
        break;
      case "pdfArchive":
        succeeded = await performPdfArchive();
        break;
      case "pdfGenerate":
        succeeded = await runPaymentAction("pdfGenerate", () =>
          generatePaymentPdfArchiveWithCapability(currentPaymentId())
        );
        break;
      case "withdrawal":
        succeeded = await performPaymentWithdrawal();
        break;
      case "transfer":
      case "delegate":
        succeeded = await performPaymentAssignment(sensitiveAction.kind);
        break;
      case "fileDownload":
        succeeded = await performPaymentFileDownload(values);
        break;
      default:
        throw new Error("未识别的付款操作，请关闭对话框后重试");
    }
  } catch (error) {
    setActionError(error, "操作未完成，请刷新后重试。");
  }

  if (succeeded) {
    sensitiveAction.visible = false;
    sensitiveAction.kind = null;
    return;
  }
  sensitiveAction.error = actionMessage.value || "操作未完成，请核对信息后重试。";
}

async function runPaymentAction(key: string, action: () => Promise<unknown>) {
  actionBusy.value = key;
  actionMessage.value = "";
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
    return false;
  } finally {
    actionBusy.value = "";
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

async function generatePaymentPdfArchiveWithCapability(paymentId: string) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("archive_pdf");
  if (!operationAllowed) throw new Error("当前用户不能生成该付款 PDF 归档");
  return generatePaymentPdfArchive(paymentId);
}

async function recordPaymentFinanceWithCapability(
  paymentId: string,
  body: Parameters<typeof recordPaymentFinance>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("record_finance");
  if (!operationAllowed) throw new Error("当前用户不能登记该付款财务入账");
  return recordPaymentFinance(paymentId, body);
}

async function recordPaymentPdfArchiveWithCapability(
  paymentId: string,
  file: File
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新详情后重试");
  const operationAllowed = capability.availableActions.includes("archive_pdf");
  if (!operationAllowed) throw new Error("当前用户不能登记该付款财务归档");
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
  body: { confirmationPassword: string; downloadReason: string }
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

function performFinance(password: string) {
  return runPaymentAction("finance", () =>
    recordPaymentFinanceWithCapability(currentPaymentId(), {
      amountCents: parseYuanAmount(paymentActionForm.financeAmountYuan, "入账金额"),
      occurredAt: toIsoDatetime(paymentActionForm.occurredAt, "入账时间"),
      confirmationPassword: password
    })
  );
}

function performPdfArchive() {
  const file = selectedPaymentPdfArchiveFile.value;
  if (!file) throw new Error("财务归档 PDF 不能为空");
  return runPaymentAction("pdfArchive", async () => {
    const result = await recordPaymentPdfArchiveWithCapability(currentPaymentId(), file);
    paymentPdfArchiveFiles.value = [];
    return result;
  });
}

function performPaymentAssignment(kind: "transfer" | "delegate") {
  if (kind === "delegate") {
    const confirmation = sensitiveAction.delegation;
    if (!confirmation || confirmation.paymentId !== currentPaymentId()) throw new Error("委托确认已失效，请重新打开");
    return runPaymentAction("delegateApproval", () => delegatePaymentApprovalWithCapability(currentPaymentId(), confirmation.body));
  }
  const toUserId = requiredText(paymentActionForm.assignmentUserId, "目标处理人");
  return runPaymentAction("transferApproval", () => transferPaymentApprovalWithCapability(currentPaymentId(), toUserId));
}

function performPaymentWithdrawal() {
  const confirmation = sensitiveAction.withdrawal;
  if (!confirmation || confirmation.paymentId !== currentPaymentId()) {
    throw new Error("付款申请已变化，请刷新详情后重试");
  }
  return runPaymentAction("withdrawApproval", () =>
    withdrawPaymentApprovalWithCapability(currentPaymentId(), confirmation.expectedApprovalInstanceId));
}

function performPaymentFileDownload(values: { reason: string; password: string }) {
  const fileId = requiredText(paymentActionForm.downloadFileId, "付款文件");
  return runPaymentAction("download", async () => {
    const ticket = await downloadPaymentPrivateFileWithCapability(fileId, {
      confirmationPassword: values.password,
      downloadReason: values.reason
    });
    window.open(apiDownloadUrl(ticket.downloadUrl), "_blank", "noopener");
  });
}

function tagTheme(tone: PaymentDetailTone | CoreFlowTone) {
  return tone;
}

onMounted(async () => {
  const [, users] = await Promise.all([
    reloadPaymentDetail(),
    fetchApprovalDelegationUserOptions().catch(() => [])
  ]);
  assignmentUsers.value = users;
});
onBeforeUnmount(() => {
  paymentReviewComponentActive = false;
  paymentExecutionComponentActive = false;
  clearPaymentDetailTransientState();
});
function frozenSnapshotDraft(snapshot: BusinessEntryFrozenSnapshot): BusinessEntryDraftPayload {
  return {
    sceneKey: snapshot.sceneKey,
    definitionVersion: snapshot.definitionVersion,
    target: snapshot.target,
    expectedRevision: snapshot.revision,
    values: snapshot.values
  };
}
</script>

<style scoped>
.payment-detail-page,
.tab-content {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.payment-detail-page {
  width: 100%;
  max-width: 1320px;
  color: var(--jg-text-strong);
}

.payment-detail-page--review {
  gap: var(--jg-space-md);
}

.payment-detail-page--review :deep(.business-detail-header__facts:empty),
.payment-detail-page--review :deep(.business-detail-header__actions:empty) {
  display: none;
}

.payment-review-facts,
.payment-confirmation-facts {
  display: grid;
  gap: var(--jg-space-md) var(--jg-space-lg);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.payment-review-facts {
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1fr) minmax(0, 1.65fr) minmax(0, 1fr);
}

.payment-confirmation-facts {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
}

.payment-review-fixed-amount {
  margin: 0;
}

.payment-review-amount {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.payment-review-amount :deep(.money-input) {
  flex: 1 1 160px;
  min-width: 0;
}

.payment-review-facts dt,
.payment-review-fixed-amount dt,
.payment-confirmation-facts dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.payment-review-facts dd,
.payment-review-fixed-amount dd,
.payment-confirmation-facts dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.payment-review-facts__amount {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.payment-review-fixed-amount dd,
.payment-confirmation-facts dd {
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

@container jg-page (max-width: 840px) {
  .payment-review-facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .payment-review-facts__matter,
  .payment-review-facts__node {
    grid-column: 1 / -1;
  }

  .payment-detail-page--review .detail-navigation {
    padding-inline: 0;
  }
}

.content-panel {
  min-width: 0;
  padding: 20px 24px;
  overflow: hidden;
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-bg-panel);
}

.detail-navigation {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  padding: 0 16px;
  background: var(--jg-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  overflow-x: auto;
}

.detail-navigation :deep(.t-tabs__nav-container::after) {
  display: none;
}

.detail-navigation :deep(.t-tabs__content) {
  display: none;
}

.content-panel--plain {
  padding: 20px 24px;
  overflow: hidden;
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
.section-heading p {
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
  min-width: 0;
}

.meta-grid dt,
.info-list dt {
  color: var(--jg-text-muted);
  font-size: 12px;
  font-weight: 400;
}

.meta-grid dd {
  margin: 0;
  color: var(--jg-text-strong);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
}

.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(280px, 1fr);
  gap: 0;
  padding: 0;
}

.overview-section {
  min-width: 0;
  padding: 20px 24px;
}

.overview-section + .overview-section {
  border-left: var(--jg-border-width-base) solid var(--jg-border);
  background: var(--jg-bg-muted);
}

.execution-boundary {
  display: grid;
  grid-template-columns: var(--jg-layout-dot-sm) auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-warning-soft);
  color: var(--jg-text-main);
  font-size: 13px;
}

.execution-boundary > span {
  width: var(--jg-layout-dot-sm);
  height: var(--jg-layout-dot-sm);
  margin-top: var(--jg-space-xs);
  border-radius: 50%;
  background: var(--jg-color-warning);
}

.execution-boundary strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.execution-boundary p {
  margin: 0;
  line-height: var(--jg-line-height-body);
}

.detail-loading-skeleton {
  display: grid;
  gap: var(--jg-space-lg);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.detail-loading-skeleton p {
  margin: 0;
}

.detail-loading-skeleton__tabs {
  display: flex;
  gap: var(--jg-space-xl);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.detail-loading-skeleton__tabs span {
  width: 56px;
  height: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
}

.detail-loading-skeleton__panel {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.detail-loading-skeleton__title {
  width: 128px;
  height: var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
}

.detail-loading-skeleton__text {
  width: min(420px, 70%);
  height: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
}

.detail-loading-skeleton__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-left: var(--jg-border-width-base) solid var(--jg-color-border);
}

.detail-loading-skeleton__grid span {
  min-height: 68px;
  border-right: var(--jg-border-width-base) solid var(--jg-color-border);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}

.info-list {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: 12px 20px;
  margin: 0;
  align-items: baseline;
}

.info-list dd {
  margin: 0;
  color: var(--jg-text-strong);
  font-size: 14px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.payment-agreement-text {
  white-space: pre-wrap;
}

.rule-list {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding-left: var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.action-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: var(--jg-space-md);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin-top: var(--jg-space-lg);
}

.action-group {
  box-sizing: border-box;
  display: grid;
  align-content: start;
  gap: var(--jg-space-md);
  max-width: 100%;
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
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
.action-field small {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.action-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.action-field,
.self-review-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.action-field--wide,
.self-review-field {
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

.action-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.action-buttons--end {
  justify-content: flex-end;
}

.table-panel {
  padding: 0;
}

.table-panel .section-heading {
  padding: var(--jg-space-lg);
  margin: 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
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

.chain-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  align-items: center;
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select:focus-within),
:deep(.t-date-picker:focus-within) {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}

@media (max-width: 1100px) {
  .meta-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .overview-grid {
    grid-template-columns: 1fr;
  }

  .overview-section + .overview-section {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
    border-left: 0;
  }
}

@media (max-width: 760px) {
  .action-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .meta-grid,
  .action-fields {
    grid-template-columns: 1fr;
  }

  .action-field--wide,
  .self-review-field {
    grid-column: auto;
  }

}
</style>
