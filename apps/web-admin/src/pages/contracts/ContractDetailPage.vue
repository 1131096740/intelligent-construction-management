<template>
  <section class="contract-detail-page jg-responsive-detail">
    <JgPageHeader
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
        <ApprovalDocumentDownload
          v-if="contractDetail?.sealTask && !contractDetail.v2Lifecycle"
          business-type="contract_seal"
          :business-id="contractDetail.sealTask.id"
          :refresh-key="contractDetail.sealTask"
        />
        <t-button
          v-if="showApprovalPdf"
          :theme="contractDetail?.canEditInSimpleWorkbench ? 'default' : 'primary'"
          variant="outline"
          :loading="archiveActionBusy === 'approvalForm'"
          @click="requestContractApprovalFormDownload"
        >
          下载合同审批单 PDF
        </t-button>
        <t-button
          v-if="isEffectiveContract"
          theme="primary"
          :loading="archiveBundleBusy"
          @click="archiveBundleDialog = true"
        >
          一键打包电子归档 (ZIP)
        </t-button>
        <t-button
          v-if="contractDetail?.richBodyLifecycle?.status === 'effective'"
          variant="outline"
          @click="router.push('/合同台账')"
        >
          前往合同台账查看
        </t-button>
        <t-button
          variant="text"
          size="small"
          :disabled="detailLoading || !contractDetail"
          @click="openAuditTab"
        >
          审计记录
        </t-button>
      </template>
    </JgPageHeader>

    <div
      v-if="contractDetail"
      class="contract-heading-facts"
      aria-label="项目与合同分类"
    >
      <span v-if="contractProject">{{ contractProject }}</span>
      <t-tag
        v-if="contractType"
        variant="light"
      >
        {{ contractType }}
      </t-tag>
      <t-tag
        v-if="contractRelationship"
        theme="primary"
        variant="light"
      >
        {{ contractRelationship }}
      </t-tag>
    </div>

    <t-dialog
      v-model:visible="archiveBundleDialog"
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

    <section
      v-if="detailLoading && !contractDetail"
      class="detail-loading-skeleton"
      aria-label="正在读取合同详情"
      aria-busy="true"
    >
      <div class="detail-loading-skeleton__tabs">
        <span
          v-for="tab in contractDetailTabs.length"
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
      <p>正在读取合同、审批、归档、结算与付款关联信息，请稍候。</p>
    </section>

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
      <ContractSignedArchiveSection
        v-if="contractDetail.v2Lifecycle"
        :detail="contractDetail"
        :actor-user-id="auth.user?.id"
        :route-contract-id="routeContractId()"
        :external-busy="Boolean(archiveActionBusy)"
        @completed="onV2SigningCompleted"
        @lock="v2LifecycleLocked = $event"
      />
      <t-alert
        v-if="contractDetail.historyReadOnly"
        theme="info"
        title="已结束申请的只读历史"
        message="此申请保留审批、文件和审计历史；不能修改、提交、重新生成文件或重新办理。"
      />

      <JgDetailTabs
        v-model="activeTab"
        :tabs="contractDetailTabs"
      />

      <section
        v-if="activeTab === 'overview'"
        class="tab-content"
        aria-label="合同概览"
      >
        <div class="contract-overview-split">
          <div class="contract-overview-main">
            <section class="content-panel overview-section">
              <header class="section-heading">
                <h2>基础信息</h2>
                <t-button
                  v-if="!contractDetail.v2Lifecycle && contractFormalPreviewDocuments.some(document => document.available)"
                  size="small"
                  theme="primary"
                  variant="text"
                  @click="openEvidenceTab"
                >
                  查看原件与凭证
                </t-button>
              </header>
              <template v-if="contractSummary">
                <div class="contract-parties">
                  <section
                    v-for="party in contractSummary.parties"
                    :key="party.label"
                  >
                    <h3>{{ party.label }}</h3>
                    <dl class="meta-grid">
                      <div
                        v-for="item in party.facts"
                        :key="item.label"
                      >
                        <dt>{{ item.label }}</dt>
                        <dd>{{ item.value }}</dd>
                      </div>
                    </dl>
                  </section>
                </div>
                <dl class="meta-grid contract-terms">
                  <div
                    v-for="item in contractSummary.terms"
                    :key="item.label"
                    :class="{ 'contract-terms__long': ['质量要求', '结算方式', '付款条款'].includes(item.label) }"
                  >
                    <dt>{{ item.label }}</dt>
                    <dd>{{ item.value }}</dd>
                  </div>
                </dl>
              </template>
              <dl
                v-else
                class="meta-grid"
              >
                <div
                  v-for="item in contractOverviewBaseInfoView"
                  :key="item.label"
                >
                  <dt>{{ item.label }}</dt>
                  <dd>{{ item.value }}</dd>
                </div>
              </dl>
            </section>

            <section
              v-if="contractDetail.notionBill?.rows.length"
              class="content-panel"
            >
              <header class="section-heading">
                <h2>合同清单</h2>
              </header>
              <div class="jg-table-region jg-table-region--wide">
                <t-table
                  row-key="id"
                  size="small"
                  :columns="billColumns"
                  :data="contractDetail.notionBill.rows"
                  horizontal-scroll-affixed-bottom
                >
                  <template
                    v-for="column in billColumns"
                    :key="column.colKey"
                    #[column.colKey]="{ row }"
                  >
                    <t-space
                      v-if="column.source.type === 'multi_select'"
                      size="small"
                      break-line
                    >
                      <t-tag
                        v-for="option in row.cells[column.source.id]"
                        :key="option"
                        size="small"
                        shape="round"
                        variant="light"
                        :theme="billOptionTheme(column.source.options, option)"
                      >
                        {{ option }}
                      </t-tag>
                    </t-space>
                    <span v-else>{{ formatNotionBillCell(column.source, row.cells[column.source.id]) || '—' }}</span>
                  </template>
                  <template #footerSummary>
                    <t-space
                      size="small"
                      break-line
                    >
                      <strong
                        v-for="total in billTotals"
                        :key="total.label"
                      >{{ total.label }} {{ total.value }}</strong>
                    </t-space>
                  </template>
                </t-table>
              </div>
            </section>

            <section
              v-if="contractOverviewMetaView.length"
              class="content-panel"
            >
              <header class="section-heading">
                <h2>合同补充与变更</h2>
                <t-button
                  size="small"
                  theme="primary"
                  variant="text"
                  @click="openVersionsTab"
                >
                  查看变更记录
                </t-button>
              </header>
              <dl class="meta-grid">
                <div
                  v-for="item in contractOverviewMetaView"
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
          </div>

          <section class="content-panel contract-overview-aside">
            <header class="section-heading">
              <h2>生效进度</h2>
            </header>
            <div class="flow-list">
              <div
                v-for="step in contractEffectivenessStepsView"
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
          </section>
        </div>

        <section
          v-if="contractDetail.simpleForm?.extraClausesText.trim()"
          class="content-panel content-panel--plain"
        >
          <header class="section-heading">
            <h2>补充条款</h2>
          </header>
          <p class="contract-clauses">
            {{ contractDetail.simpleForm.extraClausesText }}
          </p>
        </section>

        <section
          class="content-panel content-panel--plain"
          aria-label="合同文件与附件"
        >
          <header class="section-heading">
            <h2>合同文件与附件</h2>
          </header>
          <section
            v-for="group in documentGroups"
            :key="group.label"
            class="contract-document-group"
          >
            <h3>{{ group.label }}</h3>
            <ul
              v-if="group.files.length"
              class="contract-document-list"
            >
              <li
                v-for="file in group.files"
                :key="file.id"
              >
                <span>{{ file.name }}</span>
                <t-space size="small">
                  <t-button
                    v-if="file.previewType"
                    size="small"
                    variant="text"
                    :aria-label="`预览 ${file.name}`"
                    :disabled="Boolean(documentBusy || archiveActionBusy)"
                    @click="openContractDocument(file, false)"
                  >
                    预览
                  </t-button>
                  <t-button
                    v-if="file.canDownload"
                    size="small"
                    variant="text"
                    :aria-label="`下载 ${file.name}`"
                    :disabled="Boolean(documentBusy || archiveActionBusy)"
                    @click="openContractDocument(file, true)"
                  >
                    下载
                  </t-button>
                </t-space>
              </li>
            </ul>
            <p
              v-else
              class="contract-document-empty"
            >
              暂无文件
            </p>
          </section>
          <section
            v-if="documentPreview"
            class="contract-document-preview"
            aria-label="合同文件预览"
          >
            <header class="section-heading">
              <h3>{{ documentPreview.name }}</h3>
              <t-button
                size="small"
                variant="text"
                @click="closeDocumentPreview"
              >
                关闭预览
              </t-button>
            </header>
            <img
              v-if="documentPreview.type === 'image'"
              :src="documentPreview.url"
              :alt="documentPreview.name"
            >
            <iframe
              v-else
              :src="documentPreview.url"
              :title="documentPreview.name"
              referrerpolicy="no-referrer"
              class="contract-pdf-preview"
            />
          </section>
        </section>

        <section
          v-if="isEffectiveContract && !contractDetail.historyReadOnly"
          class="content-panel content-panel--plain"
        >
          <header class="section-heading">
            <h2>合同变更与完工</h2>
          </header>
          <JgActionBar
            v-if="canDraftSupplement"
            label="合同变更与补充协议"
          >
            <t-button
              variant="outline"
              :loading="supplementBusy"
              @click="openSupplementWorkbench"
            >
              起草变更或补充协议
            </t-button>
            <SignedContractChanges
              :version-id="contractDetail.contractVersionId"
              :disabled="detailLoading"
              :open-requested="route.query.signedChange === '1'"
            />
            <EffectiveContractTaxFacts :version-id="contractDetail.contractVersionId" />
          </JgActionBar>
          <ContractWorkCompletionSection
            :key="contractDetail.contractVersionId"
            :version-id="contractDetail.contractVersionId"
          />
        </section>
        <section
          v-if="contractDetail.businessEntrySubmissions?.length"
          class="content-panel"
          aria-label="合同提交记录"
        >
          <header class="section-heading">
            <div>
              <h2>提交记录</h2>
              <p>按合同提交时冻结的字段定义和值展示。</p>
            </div>
          </header>
          <BusinessEntryGrid
            v-for="entry in contractDetail.businessEntrySubmissions"
            :key="`${entry.approvalInstanceId}:${entry.snapshot.sceneKey}:${entry.snapshot.target.entityType}:${entry.snapshot.target.entityId}:${entry.snapshot.revision}`"
            :definition="entry.snapshot.definition"
            :model-value="[frozenSnapshotDraft(entry.snapshot)]"
            :readonly="true"
          />
        </section>

        <div class="business-boundary">
          <span aria-hidden="true" />
          <strong>结算前置说明</strong>
          <p>{{ contractSettlementBlockMessageView }}</p>
        </div>
      </section>

      <section
        v-else-if="activeTab === 'process'"
        class="tab-content"
        aria-label="合同流程办理"
      >
        <section class="content-panel">
          <header class="section-heading">
            <h2>当前办理动作</h2>
          </header>

          <JgTaskCard :actions="contractTaskCardActions" />

          <t-alert
            v-if="contractDetail.disabledReasons.length"
            theme="info"
            title="当前不可办理原因"
            :message="contractDetail.disabledReasons.join('；')"
          />

          <div class="action-grid">
            <div
              v-if="showContractApprovalActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>合同审批</strong>
                <span>审批意见和结果写入完整流程记录</span>
              </div>
              <t-alert
                v-if="ownerContractRisk && ownerContractRisk.status !== 'clear'"
                theme="warning"
                title="业主主合同风险"
                :message="ownerContractRisk.message"
              />
              <div
                v-if="contractReviewActionEnabled()"
                class="action-fields"
              >
                <label
                  v-if="ownerContractRisk?.requiresExplicitConfirmation"
                  class="action-field action-field--wide"
                >
                  <t-checkbox v-model="contractArchiveForm.ownerContractRiskConfirmed">
                    我已核对业主主合同缺失或超额风险，并确认继续通过本次合同终审
                  </t-checkbox>
                </label>
                <label
                  v-if="contractReviewActionEnabled()"
                  class="action-field action-field--wide"
                >
                  <span>审批意见</span>
                  <t-textarea
                    v-model="contractArchiveForm.approvalComment"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                    placeholder="驳回时必须填写原因"
                  />
                </label>
                <label
                  v-if="requiresContractSelfReviewConfirmation"
                  class="action-field action-field--wide"
                >
                  <span>自审原因 <b aria-hidden="true">*</b></span>
                  <t-textarea
                    v-model="contractArchiveForm.selfReviewReason"
                    :autosize="{ minRows: 2, maxRows: 4 }"
                    placeholder="说明同一人员发起并审批的业务原因"
                  />
                </label>
              </div>
              <JgActionBar label="合同审批操作">
                <t-button
                  v-if="isContractActionEnabled('submit_approval') && !contractDetail.canEditInSimpleWorkbench"
                  theme="primary"
                  @click="goToContractWorkbenchSubmission"
                >
                  前往合同工作台提交
                </t-button>
                <t-button
                  v-if="contractReviewActionEnabled()"
                  :theme="buttonTheme('review_approval')"
                  :variant="buttonVariant('review_approval')"
                  :loading="archiveActionBusy === 'reviewApproval'"
                  @click="requestContractReview('approve')"
                >
                  通过
                </t-button>
                <t-button
                  v-if="contractReviewActionEnabled()"
                  theme="danger"
                  variant="outline"
                  :loading="archiveActionBusy === 'reviewApproval'"
                  @click="requestContractReview('reject')"
                >
                  驳回
                </t-button>
              </JgActionBar>
            </div>

            <div
              v-if="showContractAssistanceActions"
              class="action-group"
            >
              <div class="action-title">
                <strong>审批辅助</strong>
                <span>撤回、催办、转审和委托分别保留记录</span>
              </div>
              <label
                v-if="isContractActionEnabled('transfer_approval') || isContractActionEnabled('delegate_approval')"
                class="action-field action-field--wide"
              >
                <span>目标处理人 <b aria-hidden="true">*</b></span>
                <t-select
                  v-model="contractArchiveForm.assignmentUserId"
                  :options="assignmentUserOptions"
                  placeholder="选择目标处理人"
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
                <span>只执行后端已授权的当前动作</span>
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
        <section class="content-panel">
          <header class="section-heading">
            <h2>审批进度</h2>
          </header>
          <JgApprovalTimeline :items="contractApprovalTimelineView" />
          <EmptyBusinessState
            v-if="!contractApprovalTimelineView.length"
            title="暂无审批记录"
            description="审批流程开始后，将在此显示节点处理记录。"
          />
        </section>
        <MultiDutySmsStatusPanel
          v-if="auth.user?.id && !contractDetail.historyReadOnly"
          :key="`${auth.user.id}:${contractDetail.contractVersionId}:${contractDetail.richBodyLifecycle?.status ?? ''}`"
          :show-empty="Boolean(contractDetail.simpleForm || contractDetail.richBodyLifecycle)"
          domain="contracts"
          :business-id="contractDetail.contractVersionId"
        />
      </section>

      <section
        v-else-if="activeTab === 'versions'"
        class="tab-content"
        aria-label="合同版本与条款"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>合同补充与变更记录</h2>
              <p>补充协议归档生效后替代旧协议，历史结算和付款仍保留当时的合同依据。</p>
            </div>
          </header>
          <div
            v-if="contractChangeVersions.length"
            class="version-history"
          >
            <div
              v-for="version in contractChangeVersions"
              :key="version.versionNo"
              class="version-history-row"
            >
              <div>
                <strong>{{ formatContractVersionLabel(version.versionNo) }}</strong>
                <span>{{ version.changeReason || changeTypeLabel(version.changeType) }}</span>
              </div>
              <t-tag
                :theme="version.status === 'effective' ? 'success' : version.status === 'superseded' ? 'default' : 'warning'"
              >
                {{ contractVersionStatusLabel(version.status) }}
              </t-tag>
              <span>审批：{{ version.approvalRouteLabel || approvalRouteLabel(version.approvalRoute) }}</span>
              <span>{{ archiveEffectText(version) }}</span>
            </div>
          </div>
          <EmptyBusinessState
            v-else
            title="暂无版本历史"
            description="合同产生新变更版本后，将在此显示版本替代关系。"
          />
        </section>

        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>合同付款约定</h2>
              <p>付款阶段、比例、账期和触发事件随对应合同版本确定，不在本页重算。</p>
            </div>
          </header>
          <t-table
            v-if="contractPaymentTermStagesView.length"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="contractPaymentTermColumns"
            :data="contractPaymentTermStagesView"
          >
            <template #operation="{ row }">
              <t-link
                theme="primary"
                @click="showContractNotice(`对应付款约定（${row.contractVersion || row.version}）已在当前表格展示。`)"
              >
                查看
              </t-link>
            </template>
          </t-table>
          <EmptyBusinessState
            v-else
            title="暂无付款约定"
            description="合同录入并保存付款阶段后，将在此展示对应的付款约定。"
          />
        </section>

        <BusinessFeedback
          v-if="contractNotice"
          state="info"
          title="条款位置"
          :description="contractNotice"
        />
      </section>

      <section
        v-else-if="activeTab === 'evidence'"
        class="tab-content"
        aria-label="合同凭证资料"
      >
        <section
          v-if="showContractEvidenceActions"
          class="content-panel"
        >
          <header class="section-heading">
            <div>
              <h2>归档办理</h2>
              <p>上传、确认和下载沿用现有权限、文件规则、接口与审计逻辑。</p>
            </div>
          </header>
          <div class="action-grid">
            <div
              v-if="isContractActionEnabled('upload_final_contract')"
              class="action-group"
            >
              <div class="action-title">
                <strong>{{ displayContractActionLabel('upload_final_contract') }}</strong>
                <span>上传线下签署盖章后的最终原件（PDF、DOCX 或图片扫描件）</span>
              </div>
              <label class="action-field action-field--wide">
                <span>双方最终版原件 <b aria-hidden="true">*</b></span>
                <t-upload
                  v-model="contractFinalUploadFiles"
                  theme="file-input"
                  :auto-upload="false"
                  :max="1"
                  :accept="FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :size-limit="finalContractArchiveUploadSizeLimit"
                  :disabled="archiveActionBusy === 'finalUpload'"
                  placeholder="选择双方最终版原件"
                />
                <small>{{ contractFinalFileSummary }}</small>
              </label>
              <t-checkbox-group
                v-model="finalUploadConfirmations"
                class="confirmation-list"
              >
                <t-checkbox
                  v-for="item in finalConfirmationOptions"
                  :key="item.value"
                  :value="item.value"
                >
                  {{ item.label }}
                </t-checkbox>
              </t-checkbox-group>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('upload_final_contract')"
                  :variant="buttonVariant('upload_final_contract')"
                  :loading="archiveActionBusy === 'finalUpload'"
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
              <t-checkbox-group
                v-if="isContractActionEnabled('confirm_final_contract')"
                v-model="finalArchiveConfirmations"
                class="confirmation-list"
              >
                <t-checkbox
                  v-for="item in finalConfirmationOptions"
                  :key="item.value"
                  :value="item.value"
                >
                  {{ item.label }}
                </t-checkbox>
              </t-checkbox-group>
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
                <span>由具备权限的合同部成员提交</span>
              </div>
              <label class="action-field action-field--wide">
                <span>盖章合同文件 <b aria-hidden="true">*</b></span>
                <t-upload
                  v-model="contractArchiveUploadFiles"
                  theme="file-input"
                  :auto-upload="false"
                  :max="1"
                  :accept="CORE_ARCHIVE_UPLOAD_POLICY.acceptAttribute"
                  :size-limit="coreArchiveUploadSizeLimit"
                  :disabled="archiveActionBusy === 'upload'"
                  placeholder="选择盖章合同文件"
                />
                <small>{{ contractArchiveFileSummary }}</small>
              </label>
              <div class="action-buttons action-buttons--end">
                <t-button
                  :theme="buttonTheme('upload_archive')"
                  :variant="buttonVariant('upload_archive')"
                  :loading="archiveActionBusy === 'upload'"
                  @click="submitContractArchiveUpload"
                >
                  提交归档件
                </t-button>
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
              <label class="action-field action-field--wide">
                <span>待确认归档件 <b aria-hidden="true">*</b></span>
                <t-select
                  v-model="contractArchiveForm.archiveFileId"
                  :options="contractArchiveRecordOptions"
                  placeholder="选择待确认归档件"
                />
              </label>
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

            <div
              v-if="isContractActionEnabled('download_archive')"
              class="action-group"
            >
              <div class="action-title">
                <strong>敏感文件下载</strong>
                <span>校验文件访问权限并记录审计</span>
              </div>
              <label class="action-field action-field--wide">
                <span>合同归档文件</span>
                <t-select
                  v-model="contractArchiveForm.downloadFileId"
                  :options="contractArchiveFileOptions"
                  placeholder="选择合同归档文件"
                />
              </label>
              <div class="action-buttons action-buttons--end">
                <t-button
                  variant="outline"
                  :loading="archiveActionBusy === 'download'"
                  @click="requestContractFileDownload"
                >
                  下载文件
                </t-button>
              </div>
            </div>
          </div>
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>归档资料</h2>
              <p>下载前校验文件访问权限，签发短时效链接并记录审计。</p>
            </div>
          </header>
          <JgAttachmentPanel :files="contractEvidenceFilesView" />
          <EmptyBusinessState
            v-if="!contractEvidenceFilesView.length"
            title="暂无归档资料"
            description="盖章合同上传并关联后，将在此显示文件状态和下载能力。"
          />
        </section>
      </section>

      <section
        v-else-if="activeTab === 'funds'"
        class="tab-content"
        aria-label="合同结算与付款"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>合同资金事实</h2>
              <p>展示系统已核定的结算与付款事实，不在本页推导可付额度或改写历史版本。</p>
            </div>
          </header>
          <div
            v-if="contractSettlementPaymentView.summary.length"
            class="money-summary"
          >
            <div
              v-for="item in contractSettlementPaymentView.summary"
              :key="item.label"
              class="money-summary-item"
            >
              <span>{{ item.label }}</span>
              <strong :class="item.tone ? `tone-${item.tone}` : undefined">
                {{ item.value }}
              </strong>
            </div>
          </div>
          <p class="calculation-note">
            {{ contractSettlementPaymentView.calculationNote }}
          </p>
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>资金链时间轴</h2>
              <p>按日期汇总已经存在的结算与实付记录。</p>
            </div>
          </header>
          <div
            v-if="contractFundTimelineView.length"
            class="fund-timeline-list"
          >
            <div
              v-for="item in contractFundTimelineView"
              :key="item.id"
              class="fund-timeline-item"
            >
              <span :class="['fund-dot', `flow-dot--${item.tone}`]" />
              <div>
                <strong>{{ item.title }}</strong>
                <small>{{ item.date }} · {{ item.description }}</small>
              </div>
              <b>{{ item.amount }}</b>
            </div>
          </div>
          <EmptyBusinessState
            v-else
            title="暂无资金记录"
            description="结算生效或发生实付后，将在此按时间展示资金链记录。"
          />
        </section>

        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>结算台账</h2>
              <p>保留结算期次、累计金额、审批和归档状态。</p>
            </div>
          </header>
          <t-table
            v-if="contractSettlementPaymentView.settlementRows.length"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="contractSettlementLedgerColumns"
            :data="contractSettlementPaymentView.settlementRows"
          >
            <template #operation="{ row }">
              <t-link
                theme="primary"
                @click="openChainLink(`/结算管理/${row.settlementNo}`)"
              >
                查看
              </t-link>
            </template>
          </t-table>
          <EmptyBusinessState
            v-else
            title="暂无结算记录"
            description="基于当前合同版本创建结算后，将在此显示关联记录。"
          />
        </section>

        <section class="content-panel table-panel">
          <header class="section-heading">
            <div>
              <h2>付款台账</h2>
              <p>审批金额、已实付金额和凭证状态均使用后端事实值。</p>
            </div>
          </header>
          <t-table
            v-if="contractSettlementPaymentView.paymentRows.length"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="contractPaymentLedgerColumns"
            :data="contractSettlementPaymentView.paymentRows"
          >
            <template #operation="{ row }">
              <t-link
                theme="primary"
                @click="openChainLink(`/付款管理/${row.paymentNo}`)"
              >
                查看
              </t-link>
            </template>
          </t-table>
          <EmptyBusinessState
            v-else
            title="暂无付款记录"
            description="基于生效结算创建付款申请后，将在此显示关联记录。"
          />
        </section>
      </section>

      <section
        v-else
        class="tab-content"
        aria-label="合同关联与审计"
      >
        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>关联记录</h2>
              <p>从当前合同进入结算、付款、归档和审计台账。</p>
            </div>
          </header>
          <div class="chain-links">
            <t-link
              v-for="link in contractDetailChainLinksView"
              :key="link.to"
              theme="primary"
              @click="openChainLink(link.to)"
            >
              {{ link.label }}
            </t-link>
          </div>
        </section>

        <section class="content-panel">
          <header class="section-heading">
            <div>
              <h2>审批与审计记录</h2>
              <p>按发生顺序保留审批节点、处理人和意见。</p>
            </div>
          </header>
          <JgApprovalTimeline :items="contractApprovalTimelineView" />
          <EmptyBusinessState
            v-if="!contractApprovalTimelineView.length"
            title="暂无审批记录"
            description="审批流程开始后，将在此显示节点处理记录。"
          />
        </section>
      </section>
    </template>

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'approvalApprove' && contractReviewActionEnabled()"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-password="sensitiveAction.requirePassword"
      :loading="archiveActionBusy === 'reviewApproval'"
      :error="sensitiveAction.error"
      @confirm="confirmContractReviewApprove"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'approvalReject' && contractReviewActionEnabled()"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :require-password="sensitiveAction.requirePassword"
      :loading="archiveActionBusy === 'reviewApproval'"
      :error="sensitiveAction.error"
      @confirm="confirmContractReviewReject"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'withdrawal' && contractWithdrawalActionEnabled()"
      v-model="sensitiveAction.visible"
      :title="sensitiveAction.title"
      :description="sensitiveAction.description"
      :confirm-text="sensitiveAction.confirmText"
      :confirm-theme="sensitiveAction.confirmTheme"
      :loading="archiveActionBusy === 'withdrawApproval'"
      :error="sensitiveAction.error"
      @confirm="confirmContractWithdrawal"
    />

    <SensitiveActionDialog
      v-if="sensitiveAction.kind === 'approvalFormDownload' && isContractActionEnabled('download_approval_form')"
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
      @confirm="confirmContractApprovalFormDownload"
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
      @confirm="confirmContractDelegate"
    />

    <SensitiveActionDialog
      v-if="contractFileDownloadAction && contractFileDownloadAction.key === 'create_private_file_download_ticket' && contractFileDownloadAction.enabled && ['fileDownload', 'formalFileDownload', 'formalFilePreview'].includes(sensitiveAction.kind ?? '')"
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
      @confirm="confirmContractFileAccess"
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

    <ApprovalProgressPanel
      business-type="contract_version"
      :business-id="contractDetail?.contractVersionId"
      :refresh-key="JSON.stringify(contractDetail)"
    />
  </section>
</template>

<script setup lang="ts">
import { formatNotionBillCell } from "@jiangkong/shared-domain";
import type { ContractSigningCompletion } from "./use-contract-signed-archive";
import EffectiveContractTaxFacts from "./EffectiveContractTaxFacts.vue";
import SignedContractChanges from "./SignedContractChanges.vue";
import ContractWorkCompletionSection from "./ContractWorkCompletionSection.vue";
import ContractSignedArchiveSection from "./ContractSignedArchiveSection.vue";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import type { BusinessEntryDraftPayload, BusinessEntryFrozenSnapshot, ContractDetailReadModel } from "@jiangkong/shared-domain";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { UploadFile } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { downloadContractArchiveBundle, getArchiveBundleCapability } from "../../api/archive-bundle.api";
import { fetchSimpleContractFile, type ContractDetailResponse } from "../../api/contract-detail.api";
import { formatUnknownApiError } from "../../api/error-message";
import { fetchContractCounterpartyScan, fetchContractRichBodyPdfBlob } from "../../api/contract-workbench.api";
import {
  confirmContractArchive,
  confirmMutuallySignedContract,
  createPrivateFileDownloadTicket,
  downloadPrivateFileByTicket,
  delegateContractApproval,
  downloadApprovalForm as requestApprovalFormDownload,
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
import BusinessEntryGrid from "../../components/BusinessEntryGrid.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgApprovalTimeline from "../../components/JgApprovalTimeline.vue";
import JgAttachmentPanel from "../../components/JgAttachmentPanel.vue";
import JgActionBar from "../../components/JgActionBar.vue";
import JgDetailTabs from "../../components/JgDetailTabs.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgTaskCard from "../../components/JgTaskCard.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { buildApprovalSelfReviewPayload } from "../../components/approval-self-review.config";
import {
  CORE_ARCHIVE_UPLOAD_POLICY,
  FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY
} from "../../components/file-upload-policy.config";
import { buildFileUploadSummary } from "../../components/file-upload-summary.config";
import { centsTextToYuanText } from "../../lib/money";
import { contractDetailChainLinks } from "../business-chain-links.config";
import {
  buildContractDetailHeader,
  buildContractFundTimeline,
  canRequestContractChangeEligibility,
  contractActionLabel,
  contractBaseInfo,
  contractDetailMeta,
  contractDetailTabs,
  contractOverviewBaseInfo,
  contractPaymentLedgerColumns,
  contractPaymentTermColumns,
  contractPaymentTermStages,
  contractSettlementBlockMessage,
  contractSettlementLedgerColumns,
  formatContractDetailYuan,
  richContractTypeLabels,
  simpleContractRelationshipLabel,
  simpleContractSummary
} from "./contract-detail.config";
import {
  contractApprovalRouteText,
  contractChangeTypeLabel,
  normalizeContractChangeVersions,
  type NormalizedContractChangeVersion
} from "./contract-change.state";
import { contractVersionStatusLabel, formatContractVersionLabel, isOriginalContractVersion } from "./contract-labels";

function frozenSnapshotDraft(snapshot: BusinessEntryFrozenSnapshot): BusinessEntryDraftPayload {
  return {
    sceneKey: snapshot.sceneKey,
    definitionVersion: snapshot.definitionVersion,
    target: snapshot.target,
    expectedRevision: snapshot.revision,
    values: snapshot.values
  };
}

async function downloadContractApprovalFormWithCapability(
  routeId: string,
  displayedContractId: string | undefined,
  contractVersionId: string,
  body: Parameters<typeof requestApprovalFormDownload>[2]
) {
  const capability = await fetchContractDetail(routeId, { versionId: contractVersionId });
  const matchesRequestedContract = capability.id === displayedContractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
  const matchesRequestedVersion = capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) throw new Error("合同版本已变化，请刷新后重试");
  const operationAllowed = capability.availableActionKeys.includes("download_approval_form");
  if (!operationAllowed) throw new Error("当前用户不能下载合同审批单");
  return requestApprovalFormDownload("contract_version", contractVersionId, body);
}

async function transferContractApprovalWithCapability(
  contractId: string,
  contractVersionId: string,
  body: Parameters<typeof transferContractApproval>[1]
) {
  const capability = await fetchContractDetail(contractId);
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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
  const matchesRequestedContract = capability.id === contractId;
  if (!matchesRequestedContract) throw new Error("合同编号已变化，请刷新后重试");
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

async function createContractFileDownloadTicketWithCapability(
  fileId: string,
  body: Parameters<typeof createPrivateFileDownloadTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前用户不能访问该合同文件");
  return createPrivateFileDownloadTicket(fileId, body);
}

async function downloadContractPrivateFileByTicket(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前用户不能访问该合同文件");
  await downloadPrivateFileByTicket(fileId, body);
}

type SensitiveActionKind =
  | "approvalApprove"
  | "approvalReject"
  | "approvalFormDownload"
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
const activeTab = ref("overview");
const normalizedChangeVersions = ref<NonNullable<ReturnType<typeof normalizeContractChangeVersions>>>([]);
let detailRequestId = 0;
let signingMaterialChangeSubmissionToken = 0;
let contractReviewSubmissionToken = 0;
let contractReviewDialogGeneration = 0;
let contractReviewOperationId = 0;
let contractReviewDialogContext: ContractReviewDialogContext | null = null;
let contractReviewInFlight: Promise<boolean> | null = null;
let contractReviewResultUnknown = false;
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
const archiveActionBusy = ref("");
type ContractDocument = {
  id: string;
  name: string;
  source: "body" | "simple" | "scan" | "formal";
  canDownload: boolean;
  previewType?: "pdf" | "image";
};

const documentBusy = ref(false);
const documentPreview = ref<{ name: string; url: string; type: "pdf" | "image"; objectUrl: boolean } | null>(null);
const archiveBundleDialog = ref(false);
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
    if (download) saveBlob(blob, name);
    else {
      closeDocumentPreview();
      documentPreview.value = {
        name, url: URL.createObjectURL(blob), type: blob.type.startsWith("image/") ? "image" : "pdf", objectUrl: true
      };
    }
  } catch (error) {
    if (current()) setActionError(error, "读取合同文件失败，请重试");
  } finally {
    documentBusy.value = false;
  }
}

const v2LifecycleLocked = ref(false);
const v2ConfirmedReceipt = ref<(ContractSigningCompletion & { routeContractId: string }) | null>(null);
const v2ConfirmedRefreshWarning = computed(() => {
  const receipt = v2ConfirmedReceipt.value;
  if (!receipt || !contractDetailError.value || receipt.actor !== auth.user?.id || receipt.routeContractId !== routeContractId()) return "";
  return receipt.kind === "archive" ? "归档结果已核对成功，合同详情暂未刷新，请重试读取。"
    : receipt.kind === "seal" ? "盖章完成结果已核对，合同详情暂未刷新，请重试读取。"
      : "已核对原盖章任务由其他人员完成，合同详情暂未刷新，请重试读取。";
});
function onV2SigningCompleted(completion: ContractSigningCompletion) {
  if (completion.actor !== auth.user?.id || completion.versionId !== contractDetail.value?.contractVersionId) return;
  v2ConfirmedReceipt.value = { ...completion, routeContractId: routeContractId() };
  void reloadContractDetail();
}
watch(() => [auth.user?.id, route.params.contractId, route.query.versionId], () => { v2ConfirmedReceipt.value = null; });
watch(() => contractDetail.value?.contractVersionId, versionId => {
  if (versionId && v2ConfirmedReceipt.value && versionId !== v2ConfirmedReceipt.value.versionId) v2ConfirmedReceipt.value = null;
});
const retiredContractSealActions = new Set(["approve_seal", "complete_seal"]);
const legacySigningActions = new Set(["upload_archive", "upload_final_contract", "confirm_archive", "confirm_final_contract", "return_final_contract", "report_signing_material_change", "generate_pdf_archive"]);
const v2SigningActions = new Set(["confirm_seal_v2", "archive_signed_v2"]);
const contractTaskCardActions = computed(() => (contractDetail.value?.availableActions ?? []).filter(action =>
  !retiredContractSealActions.has(action.key) &&
  (!contractDetail.value?.v2Lifecycle || !legacySigningActions.has(action.key) && !v2SigningActions.has(action.key))
).map(action => v2LifecycleLocked.value && !action.key.startsWith("download_") ? { ...action, enabled: false, disabledReason: "本次办理结果待核对，请先查询原结果" } : action));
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
const contractFinalUploadFiles = ref<UploadFile[]>([]);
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
  error: ""
});
const contractArchiveForm = reactive({
  archiveFileId: "",
  assignmentUserId: "",
  downloadFileId: "",
  approvalComment: "",
  selfReviewReason: "",
  ownerContractRiskConfirmed: false,
});

const contractDetailMetaView = computed(() => contractDetail.value?.meta ?? contractDetailMeta);
const contractBaseInfoView = computed(() => contractDetail.value?.baseInfo ?? contractBaseInfo);
const contractOverviewMetaView = computed(() => contractDetailMetaView.value
  .filter((item) =>
    !["当前状态", "当前处理人", "责任部门", "下一步动作", "付款条款", "付款条款版本"].includes(item.label) &&
    !(item.label === "当前版本" && isOriginalContractVersion(item.value))
  )
  .map((item) => item.label === "当前版本"
    ? { ...item, label: "当前生效", value: formatContractVersionLabel(item.value) }
    : item
  )
);
const contractOverviewBaseInfoView = computed(() => contractOverviewBaseInfo(contractBaseInfoView.value));
const contractDetailHeaderView = computed(() => {
  const routeCode = routeContractId() || "-";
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
  const status = header.status === "合同状态未读取" && contractDetailVersionStatus.value
    ? contractVersionStatusLabel(contractDetailVersionStatus.value)
    : header.status;
  return {
    ...header,
    businessCode: form?.contractNo || header.businessCode,
    title: form?.contractName || header.title,
    status,
    amount: form ? "" : header.amount
  };
});
const contractProject = computed(() => contractBaseInfoView.value.find(item => item.label === "项目")?.value);
const contractType = computed(() => {
  const form = contractDetail.value?.simpleForm;
  return form ? richContractTypeLabels[form.contractTypeKey] : contractBaseInfoView.value.find(item => item.label === "合同类型")?.value;
});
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
  const summary = simpleContractSummary(contractDetail.value.simpleForm);
  return { ...summary, terms: [...summary.terms, ...billTotals.value] };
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
const showApprovalPdf = computed(() => isContractActionEnabled("download_approval_form"));
const billColumns = computed(() => (contractDetail.value?.notionBill?.columns ?? []).map((source, index) => ({
  colKey: `bill_${index}`, title: source.name, width: source.width || 140, source
})));
const billTagThemes = ["primary", "success", "warning", "danger"] as const;

function billOptionTheme(options: string[] | undefined, option: string) {
  const index = options?.indexOf(option) ?? -1;
  return billTagThemes[index < 0
    ? [...option].reduce((sum, character) => sum + (character.codePointAt(0) ?? 0), 0) % billTagThemes.length
    : index % billTagThemes.length];
}
const contractPaymentTermStagesView = computed(
  () => contractDetail.value?.paymentTermStages ?? contractPaymentTermStages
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
const contractFundTimelineView = computed(() => buildContractFundTimeline(
  contractSettlementPaymentView.value.settlementRows,
  contractSettlementPaymentView.value.paymentRows
));
const contractDetailChainLinksView = computed(
  () => contractDetail.value?.chainLinks ?? contractDetailChainLinks
);
const contractChangeVersions = computed(() => normalizedChangeVersions.value);
const pendingArchiveEffect = computed(() => {
  const version = normalizedChangeVersions.value[0];
  const canConfirm = contractDetail.value?.availableActions.some(
    (action) => action.key === "confirm_archive" && action.enabled
  );
  return canConfirm && version?.archiveEffect?.status === "pending"
    ? { versionNo: version.versionNo, effect: version.archiveEffect }
    : null;
});
const contractArchiveFileOptions = computed(() =>
  (contractDetail.value?.archiveFiles ?? [])
    .filter((file) => file.canDownload)
    .map((file) => ({
      label: `${file.fileName}（${file.statusLabel}）`,
      value: file.fileId
    }))
);
const contractArchiveRecordOptions = computed(() =>
  [...new Map((contractDetail.value?.archiveFiles ?? []).filter(file => file.archiveProtocolVersion !== 2).map(file => [file.archiveRecordId, file])).values()].map((file) => ({
    label: `${file.fileName}（${file.statusLabel}）`, value: file.archiveRecordId
  }))
);
const contractEvidenceFilesView = computed(() =>
  (contractDetail.value?.archiveFiles ?? []).map((file) => ({
    recordId: file.archiveProtocolVersion === 2 ? file.evidenceId ?? file.fileId : file.archiveRecordId,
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
const contractApprovalTimelineView = computed(() => contractDetail.value?.approvalTimeline ?? []);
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
const showContractApprovalActions = computed(
  () => (isContractActionEnabled("submit_approval") && !contractDetail.value?.canEditInSimpleWorkbench) ||
    contractReviewActionEnabled()
);
const showContractAssistanceActions = computed(
  () => contractWithdrawalActionEnabled() ||
    isContractActionEnabled("remind_approval") ||
    isContractActionEnabled("transfer_approval") ||
    isContractActionEnabled("delegate_approval")
);
const showContractSealActions = computed(
  () => signingMaterialChangeActionEnabled() ||
    isContractActionEnabled("generate_pdf_archive")
);
const showContractEvidenceActions = computed(
  () => isContractActionEnabled("upload_final_contract") ||
    isContractActionEnabled("return_final_contract") ||
    isContractActionEnabled("confirm_final_contract") ||
    isContractActionEnabled("upload_archive") ||
    isContractActionEnabled("confirm_archive") ||
    isContractActionEnabled("download_archive")
);
const assignmentUserOptions = computed(() =>
  assignmentUsers.value.map((user) => ({ label: user.name, value: user.id }))
);
const selectedContractArchiveFile = computed(() => selectedUploadFile(contractArchiveUploadFiles.value));
const selectedContractFinalFile = computed(() => selectedUploadFile(contractFinalUploadFiles.value));
const coreArchiveUploadSizeLimit = {
  size: CORE_ARCHIVE_UPLOAD_POLICY.limitBytes,
  unit: "B" as const,
  message: `文件大小不能超过 ${CORE_ARCHIVE_UPLOAD_POLICY.limitText.replace("不超过 ", "")}`
};
const contractArchiveFileSummary = computed(() => buildFileUploadSummary(
  selectedContractArchiveFile.value,
  archiveActionBusy.value === "upload",
  CORE_ARCHIVE_UPLOAD_POLICY.acceptText,
  CORE_ARCHIVE_UPLOAD_POLICY.limitText
));
const finalContractArchiveUploadSizeLimit = {
  size: FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.limitBytes,
  unit: "B" as const,
  message: `文件大小不能超过 ${FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.limitText.replace("不超过 ", "")}`
};
const contractFinalFileSummary = computed(() => buildFileUploadSummary(
  selectedContractFinalFile.value,
  archiveActionBusy.value === "finalUpload",
  FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.acceptText,
  FINAL_CONTRACT_ARCHIVE_UPLOAD_POLICY.limitText
));
function documentPreviewType(mimeType: string): ContractDocument["previewType"] {
  if (mimeType === "application/pdf") return "pdf";
  if (/^image\/(jpeg|png|webp)$/u.test(mimeType)) return "image";
}

function formalDocument(id: string, name: string, canDownload: boolean, mimeType?: string): ContractDocument {
  const inferredMimeType = /\.pdf$/iu.test(name) ? "application/pdf" : /\.(jpe?g|png|webp)$/iu.test(name) ? "image/jpeg" : "";
  return { id, name, source: "formal", canDownload, previewType: canDownload ? documentPreviewType(mimeType || inferredMimeType) : undefined };
}

const documentGroups = computed(() => {
  const detail = contractDetail.value;
  if (!detail) return [];
  const bodyName = detail.richBody?.pdfFileName ?? detail.richBodyDocument?.pdfFileName;
  const body: ContractDocument[] = bodyName
    ? [{ id: "contract-body", name: bodyName, source: "body", canDownload: true, previewType: "pdf" }]
    : [];
  const simpleDocument = (file: NonNullable<ContractDetailResponse["qualificationFiles"]>[number]): ContractDocument => ({
    id: file.id, name: file.originalName, source: "simple", canDownload: true, previewType: documentPreviewType(file.mimeType)
  });
  const scans = (detail.counterpartyScans ?? []).map(simpleDocument);
  for (const file of detail.richBodyLifecycle?.counterpartySignedFiles ?? []) {
    if (!scans.some(scan => scan.id === file.fileId)) {
      scans.push({
        id: file.fileId, name: file.originalName, source: "scan", canDownload: true,
        previewType: /\.(jpe?g|png|webp)$/iu.test(file.originalName) ? "image" : "pdf"
      });
    }
  }
  const original = activeApprovalOriginal.value;
  if (original && !scans.some(scan => scan.id === original.fileId)) {
    scans.push(formalDocument(original.fileId, original.fileName, true));
  }
  const archived = detail.archiveFiles.map(file => formalDocument(file.fileId, file.fileName, file.canDownload, file.mimeType));
  const finalFile = activeMutuallySignedFinal.value;
  if (finalFile && !archived.some(file => file.id === finalFile.fileId)) {
    archived.push(formalDocument(finalFile.fileId, finalFile.fileName, true));
  }
  return [
    { label: "合同正文 PDF", files: body },
    { label: "乙方盖章扫描件", files: scans },
    { label: "资质与参考附件", files: (detail.qualificationFiles ?? []).map(simpleDocument) },
    ...(archived.length || isEffectiveContract.value ? [{ label: "双方盖章最终归档件", files: archived }] : [])
  ];
});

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

function openChainLink(to: string) {
  void router.push(to);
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
  if (!effect) return "尚未产生归档替代效果";
  const action = effect.status === "pending" ? "归档确认后将替代" : "已完成替代";
  return `${action}合同 v${effect.replacesVersionNo}；金额由 ¥${centsTextToYuanText(effect.beforeAmountCents)} 调整为 ¥${centsTextToYuanText(effect.afterAmountCents)}；历史结算和付款仍引用原版本`;
}

function showContractNotice(message: string) {
  contractNotice.value = message;
}

async function reloadContractDetail() {
  const requestId = ++detailRequestId;
  contractArchiveForm.ownerContractRiskConfirmed = false;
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
    const archiveFileIds = detail.archiveFiles
      .filter((file) => file.canDownload)
      .map((file) => file.fileId);
    const archiveRecordIds = detail.archiveFiles.map((file) => file.archiveRecordId);
    if (!archiveRecordIds.includes(contractArchiveForm.archiveFileId)) {
      contractArchiveForm.archiveFileId = archiveRecordIds[0] ?? "";
    }
    if (!archiveFileIds.includes(contractArchiveForm.downloadFileId)) {
      contractArchiveForm.downloadFileId = archiveFileIds[0] ?? "";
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
    activeTab.value = "overview";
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
  if (!isEffectiveContract.value || archiveBundleBusy.value) return;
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
    archiveBundleDialog.value = false;
  } catch (error) {
    if (current()) archiveBundleError.value = formatUnknownApiError(error, "打包下载档案失败，请重试");
  } finally {
    archiveBundleBusy.value = false;
  }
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
    if (current()) await router.push({ path: "/合同工作台/新建", query: { originalContractId } });
  } catch (error) {
    if (current()) setActionError(error, "无法打开变更与补充协议工作台");
  } finally {
    supplementBusy.value = false;
  }
}

function clearContractActionTransientState() {
  signingMaterialChangeSubmissionToken += 1;
  contractReviewSubmissionToken += 1;
  contractReviewDialogGeneration += 1;
  contractReviewDialogContext = null;
  contractReviewInFlight = null;
  contractReviewResultUnknown = false;
  contractReviewCapability.value = null;
  contractLifecycleAvailableActions.value = null;
  contractLifecycleAvailableActionKeys.value = null;
  contractWithdrawalSubmissionToken += 1;
  contractWithdrawalDialogGeneration += 1;
  contractWithdrawalDialogContext = null;
  contractWithdrawalInFlight = null;
  contractWithdrawalResultUnknown = false;
  contractArchiveForm.ownerContractRiskConfirmed = false;
  signingMaterialChangeDialogContext.value = null;
  signingMaterialChangeDialogVisible.value = false;
  signingMaterialChangeDialogError.value = "";
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
  sensitiveAction.error = "";
  contractFileDownloadCapabilityRequestId += 1;
  contractFileDownloadAction.value = null;
  contractFileDownloadTargetId.value = "";
  archiveActionBusy.value = "";
  contractFinalUploadFiles.value = [];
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
    error: ""
  });
}

async function submitContractArchiveUpload() {
  const key = "upload";
  const contractId = routeContractId();
  const contractVersionId = currentContractVersionId();
  beginContractLifecycleAction(key);
  try {
    const file = selectedContractArchiveFile.value;
    if (!file) throw new Error("盖章合同文件不能为空");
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
  } catch (error) {
    failContractLifecycleAction(error);
  } finally {
    finishContractLifecycleAction(key);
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
    path: `/contracts/${routeContractId()}/workbench`,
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
    capability.id !== routeId ||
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

function requestContractReview(decision: ContractApprovalReviewActionDecision) {
  const reviewContext = currentContractReviewDialogContext(decision);
  if (!reviewContext) {
    setActionError(
      new Error("合同审批资格或审批坐标已变化"),
      "无法处理合同审批，请刷新详情后重试。"
    );
    return;
  }
  try {
    currentContractVersionId();
    if (decision === "reject") requiredText(contractArchiveForm.approvalComment, "驳回原因");
    if (
      decision === "approve" &&
      ownerContractRisk.value?.requiresExplicitConfirmation &&
      !contractArchiveForm.ownerContractRiskConfirmed
    ) {
      throw new Error("请先确认业主主合同缺失或超额风险");
    }
    if (requiresContractSelfReviewConfirmation.value) {
      buildApprovalSelfReviewPayload(true, {
        selfReviewReason: contractArchiveForm.selfReviewReason,
        confirmationPassword: "validation"
      });
    }
  } catch (error) {
    setActionError(error, "合同审批信息不完整，请修正后重试。");
    return;
  }
  contractReviewDialogGeneration += 1;
  contractReviewDialogContext = reviewContext;
  openSensitiveAction(decision === "approve" ? "approvalApprove" : "approvalReject", {
    title: decision === "approve" ? "确认通过合同审批？" : "确认驳回合同审批？",
    description: decision === "approve"
      ? ownerContractRisk.value?.requiresExplicitConfirmation
        ? `${ownerContractRisk.value.message} 确认后将推进到用章、归档环节；审批通过不代表合同已经生效。`
        : "通过后将推进到下一审批节点或用章、归档环节；审批通过不代表合同已经生效。"
      : "驳回后本轮合同审批终止，驳回原因会写入审批记录。",
    confirmText: decision === "approve" ? "确认通过" : "确认驳回",
    confirmTheme: decision === "approve" ? "primary" : "danger",
    requirePassword: requiresContractSelfReviewConfirmation.value
  });
}

function requestContractApprovalFormDownload() {
  try {
    currentContractVersionId();
  } catch (error) {
    setActionError(error, "无法下载审批单，请刷新后重试。");
    return;
  }
  openSensitiveAction("approvalFormDownload", {
    title: "确认下载合同审批单？",
    description: "系统将校验当前密码，并记录下载人、审批单、下载原因和下载时间。",
    confirmText: "确认下载",
    requireReason: true,
    requirePassword: true,
    reasonLabel: "下载原因"
  });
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
    const staged = stagedFinalAssociation.value;
    if (staged) {
      if (staged.contractVersionId !== currentContractVersionId() ||
        !sameDocumentContent(staged, currentContent)) {
        throw new Error("已暂存文件不属于当前合同内容，请重新选择双方最终版原件");
      }
    } else {
      if (!selectedContractFinalFile.value) throw new Error("双方最终版原件不能为空");
      finalDeclarationPayload(finalUploadConfirmations.value);
    }
  } catch (error) {
    setActionError(error, "请补全双方最终版资料后重试。");
    return;
  }
    openSensitiveAction("finalUpload", {
    title: "确认上传双方最终版？",
    description: "系统会先将原件上传至私有文件库，再关联到当前合同版本；关联失败时会保留已选文件供重试。",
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
    capability.id !== currentRouteContractId ||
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
  if (
    contractFileDownloadTargetId.value !== fileId ||
    contractFileDownloadAction.value?.key !==
      "create_private_file_download_ticket" ||
    contractFileDownloadAction.value.enabled !== true
  ) {
    throw new Error("合同文件下载权限已变化，请关闭对话框后重试");
  }
}

async function requestContractFileDownload() {
  let fileId = "";
  try {
    fileId = requiredText(contractArchiveForm.downloadFileId, "合同归档文件");
  } catch (error) {
    setActionError(error, "请选择合同归档文件后重试。");
    return;
  }
  if (!(await prepareContractFileDownloadCapability(fileId))) return;
  openSensitiveAction("fileDownload", {
    title: "确认下载敏感合同文件？",
    description: "系统将校验当前单据可见权限，签发短时效下载链接，并记录文件、合同和访问审计。",
    confirmText: "确认下载"
  });
}

async function requestFormalFileDownload(fileId: string) {
  try {
    requiredText(fileId, "合同正式文件");
  } catch (error) {
    setActionError(error, "无法下载合同正式文件，请刷新后重试。");
    return;
  }
  if (!(await prepareContractFileDownloadCapability(fileId))) return;
  openSensitiveAction("formalFileDownload", {
    title: "确认下载合同正式文件？",
    description: "系统将校验当前单据可见权限，签发短时效下载链接，并记录文件、合同和访问审计。",
    confirmText: "确认下载",
    targetFileId: fileId
  });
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
  openSensitiveAction("formalFilePreview", {
    title: "确认预览合同正式文件？",
    description: "系统将校验当前单据可见权限，签发短时效在线预览链接，并记录文件、合同和预览审计。",
    confirmText: "确认预览",
    targetFileId: document.id
  });
}

function beginContractLifecycleAction(key: string) {
  archiveActionBusy.value = key;
  archiveActionMessage.value = "";
  sensitiveAction.error = "";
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
  return true;
}

async function confirmContractApprovalFormDownload(values: { reason: string; password: string }) {
  const key = "approvalForm";
  beginContractLifecycleAction(key);
  try {
    await downloadContractApprovalFormWithCapability(
      routeContractId(),
      contractDetail.value?.id,
      sensitiveAction.targetContractVersionId,
      { confirmationPassword: values.password, downloadReason: values.reason }
    );
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmContractArchiveAction(values: { password: string }) {
  const key = "confirm";
  beginContractLifecycleAction(key);
  try {
    await confirmContractArchiveWithCapability(
      routeContractId(),
      sensitiveAction.targetContractVersionId,
      {
        archiveFileId: requiredText(contractArchiveForm.archiveFileId, "归档文件"),
        confirmationPassword: values.password
      }
    );
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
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
    const declaration = staged?.declaration ?? finalDeclarationPayload([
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
    if (!isCurrentSensitiveContractTarget(
      sensitiveAction.targetContractVersionId,
      sensitiveAction.targetRouteContractId
    )) {
      throw new Error("合同已切换，已停止退回补正");
    }
    await returnContractFinalFileWithCapability(
      routeContractId(),
      sensitiveAction.targetContractVersionId,
      {
        formalFileId: requiredText(sensitiveAction.targetFormalFileId, "双方最终版"),
        reason: requiredText(values.reason, "补正原因")
      }
    );
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmFinalContractConfirmation() {
  const key = "finalConfirm";
  beginContractLifecycleAction(key);
  try {
    if (!isCurrentSensitiveContractTarget(
      sensitiveAction.targetContractVersionId,
      sensitiveAction.targetRouteContractId
    )) {
      throw new Error("合同已切换，已停止归档确认");
    }
    await confirmContractFinalFileWithCapability(
      routeContractId(),
      sensitiveAction.targetContractVersionId,
      {
        formalFileId: requiredText(sensitiveAction.targetFormalFileId, "双方最终版"),
        ...finalDeclarationPayload(finalArchiveConfirmations.value)
      }
    );
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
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
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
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
    return finishSensitiveContractAction(await completeContractLifecycleAction());
  } catch (error) {
    return finishSensitiveContractAction(failContractLifecycleAction(error));
  } finally {
    finishContractLifecycleAction(key);
  }
}

async function confirmContractFileAccess(values: { reason: string; password: string }) {
  const actionKind = sensitiveAction.kind;
  const actorId = auth.user?.id;
  const key = actionKind === "formalFilePreview"
    ? "formalFilePreview"
    : actionKind === "formalFileDownload"
      ? "formalFileDownload"
      : "download";
  beginContractLifecycleAction(key);
  try {
    const fileId = actionKind === "fileDownload"
      ? requiredText(contractArchiveForm.downloadFileId, "合同归档文件")
      : requiredText(sensitiveAction.targetFileId, "合同正式文件");
    requirePreparedContractFileDownload(fileId);
    if (actionKind === "formalFilePreview") {
      const ticket = await createContractFileDownloadTicketWithCapability(fileId, {
        confirmationPassword: values.password,
        downloadReason: values.reason,
        accessMode: "preview"
      });
      const file = documentGroups.value.flatMap(group => group.files).find(item => item.id === fileId);
      if (file?.previewType && auth.user?.id === actorId &&
        isCurrentSensitiveContractTarget(sensitiveAction.targetContractVersionId, sensitiveAction.targetRouteContractId)) {
        closeDocumentPreview();
        documentPreview.value = { name: file.name, url: apiDownloadUrl(ticket.downloadUrl), type: file.previewType, objectUrl: false };
      }
    } else {
      await downloadContractPrivateFileByTicket(fileId, {
        confirmationPassword: values.password,
        downloadReason: values.reason
      });
    }
    return finishSensitiveContractAction(await completeContractLifecycleAction());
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
    capability.id !== owner.contractId ||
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
  password: string
): ContractApprovalReviewActionContext | null {
  const dialog = contractReviewDialogContext;
  const freshDialog = currentContractReviewDialogContext(decision);
  if (
    !dialog ||
    !freshDialog ||
    dialog.decision !== decision ||
    dialog.contractId !== freshDialog.contractId ||
    dialog.contractVersionId !== freshDialog.contractVersionId ||
    (dialog.expectedParallelApprovalEpoch === undefined
      ? dialog.expectedContractUpdatedAt !== freshDialog.expectedContractUpdatedAt ||
        dialog.expectedApprovalUpdatedAt !== freshDialog.expectedApprovalUpdatedAt
      : dialog.expectedParallelApprovalEpoch !== freshDialog.expectedParallelApprovalEpoch) ||
    dialog.expectedApprovalInstanceId !== freshDialog.expectedApprovalInstanceId ||
    dialog.expectedNodeIndex !== freshDialog.expectedNodeIndex ||
    !sameContractReviewOwnerRisk(
      dialog.ownerContractRisk,
      freshDialog.ownerContractRisk
    ) ||
    archiveActionBusy.value ||
    contractReviewResultUnknown
  ) {
    return null;
  }

  const comment = contractArchiveForm.approvalComment.trim() || undefined;
  if (decision === "reject" && !comment) {
    sensitiveAction.error = "驳回原因不能为空。";
    return null;
  }
  let selfReviewPayload: ReturnType<typeof buildApprovalSelfReviewPayload>;
  try {
    selfReviewPayload = buildApprovalSelfReviewPayload(
      requiresContractSelfReviewConfirmation.value,
      {
        selfReviewReason: contractArchiveForm.selfReviewReason,
        confirmationPassword: password
      }
    );
  } catch (error) {
    sensitiveAction.error = formatUnknownApiError(error, "合同自审确认信息不完整。");
    return null;
  }
  const risk = dialog.ownerContractRisk;
  if (
    decision === "approve" &&
    risk?.requiresExplicitConfirmation &&
    !contractArchiveForm.ownerContractRiskConfirmed
  ) {
    sensitiveAction.error = "请先确认业主主合同缺失或超额风险。";
    return null;
  }

  const operationId = ++contractReviewOperationId;
  contractReviewSubmissionToken = operationId;
  archiveActionBusy.value = "reviewApproval";
  archiveActionMessage.value = "";
  sensitiveAction.error = "";
  return {
    ownerScope: contractReviewOwnerScope(dialog),
    routeGeneration: detailRequestId,
    detailEpoch: detailRequestId,
    dialogGeneration: contractReviewDialogGeneration,
    operationId,
    routeContractId: dialog.routeContractId,
    contractId: dialog.contractId,
    contractVersionId: dialog.contractVersionId,
    expectedContractUpdatedAt: dialog.expectedContractUpdatedAt,
    expectedApprovalInstanceId: dialog.expectedApprovalInstanceId,
    expectedNodeIndex: dialog.expectedNodeIndex,
    expectedApprovalUpdatedAt: dialog.expectedApprovalUpdatedAt,
    expectedParallelApprovalEpoch: dialog.expectedParallelApprovalEpoch,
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
  const expectedKind = context.decision === "approve"
    ? "approvalApprove"
    : "approvalReject";
  return ownsContractReviewSubmission(context) &&
    context.routeGeneration === detailRequestId &&
    context.detailEpoch === detailRequestId &&
    context.dialogGeneration === contractReviewDialogGeneration &&
    sensitiveAction.visible &&
    sensitiveAction.kind === expectedKind;
}

async function completeContractReview(
  context: ContractApprovalReviewActionContext
) {
  if (!ownsContractReviewSubmission(context)) return;
  const refreshed = await reloadContractDetail();
  if (!ownsContractReviewSubmission(context)) return;
  archiveActionMessageTone.value = "success";
  archiveActionMessage.value = refreshed
    ? "合同审批已处理，权威合同详情已刷新。"
    : "合同审批已处理，但详情刷新失败；请手动刷新，不要重复提交。";
  contractArchiveForm.approvalComment = "";
  contractArchiveForm.selfReviewReason = "";
  contractArchiveForm.ownerContractRiskConfirmed = false;
  contractReviewDialogContext = null;
  sensitiveAction.visible = false;
  sensitiveAction.kind = null;
}

function staleContractReview(context: ContractApprovalReviewActionContext) {
  if (!ownsContractReviewSubmission(context)) return;
  archiveActionMessageTone.value = "danger";
  archiveActionMessage.value =
    "合同审批资格或审批坐标已变化，本次没有提交；请关闭对话框并刷新详情。";
  sensitiveAction.error = archiveActionMessage.value;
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
      ? "审批提交结果暂时无法确认，系统已续读权威详情；请人工核对当前节点，不要重复提交。"
      : "审批提交结果暂时无法确认，权威详情也未能刷新；请重新进入合同详情核对，不要重复提交。";
  } else {
    archiveActionMessageTone.value = "danger";
    const message = formatUnknownApiError(error, "未知错误");
    archiveActionMessage.value = `合同审批未完成：${message}`;
  }
  sensitiveAction.error = archiveActionMessage.value;
}

function finishContractReview(context: ContractApprovalReviewActionContext) {
  if (
    ownsContractReviewSubmission(context) &&
    archiveActionBusy.value === "reviewApproval"
  ) {
    archiveActionBusy.value = "";
  }
}

function confirmContractReviewApprove(values: { reason: string; password: string }) {
  if (contractReviewInFlight) return contractReviewInFlight;
  const execution = executeContractApprovalReviewAction({
    decision: "approve",
    capture: () => captureContractReviewContext("approve", values.password),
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

function confirmContractReviewReject(values: { reason: string; password: string }) {
  if (contractReviewInFlight) return contractReviewInFlight;
  const execution = executeContractApprovalReviewAction({
    decision: "reject",
    capture: () => captureContractReviewContext("reject", values.password),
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
  const [, users] = await Promise.all([
    reloadContractDetail(),
    fetchApprovalDelegationUserOptions().catch(() => [])
  ]);
  assignmentUsers.value = users;
});

onBeforeUnmount(() => {
  closeDocumentPreview();
  detailRequestId += 1;
  clearContractActionTransientState();
});
</script>

<style scoped>
.contract-heading-facts,
.contract-document-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.contract-parties {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--jg-layout-card-min-width)), 1fr));
  gap: var(--jg-space-md);
}

.contract-parties > section {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-secondary);
  border-radius: var(--jg-radius-md);
}

.contract-parties h3,
.contract-document-group h3,
.contract-document-preview h3 {
  margin: 0 0 var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
}

.meta-grid.contract-terms {
  margin-top: var(--jg-space-md);
}

.contract-terms__long {
  grid-column: 1 / -1;
}

.contract-terms__long dd,
.contract-clauses {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.contract-clauses,
.contract-document-empty {
  margin: 0;
}

.contract-document-group + .contract-document-group,
.contract-document-preview {
  margin-top: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.contract-document-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.contract-document-list li {
  justify-content: space-between;
  overflow-wrap: anywhere;
}

.contract-document-empty {
  color: var(--jg-color-text-secondary);
}

.contract-document-preview img {
  max-width: 100%;
  max-height: 65vh;
  object-fit: contain;
}

.contract-pdf-preview {
  width: 100%;
  min-height: 50vh;
  border: 0;
}

.contract-detail-page {
  display: grid;
  gap: 16px;
  min-width: 0;
  max-width: 1320px;
  color: var(--jg-text-strong);
}

.detail-navigation {
  border-bottom: var(--jg-border-width-base) solid var(--jg-border);
}

.detail-navigation :deep(.t-tabs__nav-wrap) {
  padding: 0;
}

.tab-content {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.contract-overview-split {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) minmax(280px, 0.85fr);
  gap: 16px;
  align-items: start;
  min-width: 0;
}

.contract-overview-main {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.contract-overview-aside {
  min-width: 0;
}

.content-panel {
  min-width: 0;
  padding: 20px 24px;
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-bg-panel);
}

.content-panel--plain {
  padding: 20px 24px;
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-bg-panel);
}

.section-heading {
  display: flex;
  align-items: center;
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
  color: var(--jg-text-secondary);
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
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 4px;
}

.meta-grid dt,
.money-summary-item span {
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

.flow-dot,
.fund-dot {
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
.business-boundary p {
  font-size: var(--jg-font-size-body);
}

.business-boundary p {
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
.action-field {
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
.action-field > small {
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
.chain-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.action-buttons--end {
  justify-content: flex-end;
}

.archive-effect-confirmation {
  display: grid;
  gap: var(--jg-space-xs);
}

.version-history {
  display: grid;
  gap: var(--jg-space-sm);
}

.version-history-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) minmax(0, 1.4fr);
  align-items: center;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.version-history-row:last-child {
  border-bottom: 0;
}

.version-history-row div {
  display: grid;
  gap: var(--jg-space-xs);
}

.version-history-row span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.money-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-summary-item-min-width), 1fr));
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.money-summary-item {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-lg);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border);
}

.money-summary-item:last-child {
  border-right: 0;
}

.money-summary-item strong {
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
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
  margin-top: var(--jg-space-md);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.fund-timeline-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.fund-timeline-item {
  display: grid;
  grid-template-columns: var(--jg-layout-detail-timeline-marker-width) minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.fund-timeline-item:last-child {
  border-bottom: 0;
}

.fund-timeline-item div {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
}

.fund-timeline-item small {
  color: var(--jg-color-text-tertiary);
}

.fund-timeline-item b {
  white-space: nowrap;
}

.fund-dot {
  margin-top: var(--jg-space-xs);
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
  height: 40px;
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.table-panel :deep(.t-table td) {
  height: 50px;
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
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

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select-input:focus-within),
:deep(.t-textarea:focus-within),
:deep(.t-upload__trigger:focus-visible) {
  outline: 2px solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

@container jg-page (max-width: 960px) {
  .contract-overview-split {
    grid-template-columns: minmax(0, 1fr);
  }

  .meta-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .money-summary,
  .detail-loading-skeleton__grid,
  .version-history-row {
    grid-template-columns: 1fr;
  }

  .money-summary-item {
    border-right: 0;
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  }

  .money-summary-item:last-child {
    border-bottom: 0;
  }

  .business-boundary {
    grid-template-columns: var(--jg-border-width-accent) 1fr;
  }

  .business-boundary p {
    grid-column: 2;
  }
}

@container jg-page (max-width: 640px) {
  .meta-grid {
    grid-template-columns: 1fr;
  }

  .content-panel,
  .content-panel--plain,
  .action-group {
    padding: 16px;
  }

  .action-title {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
