<template>
  <section
    class="financing-quota-panel"
    aria-labelledby="project-financing-quota-title"
  >
    <t-card
      :bordered="true"
      class="financing-quota-card"
    >
      <div class="panel-heading">
        <div>
          <h2 id="project-financing-quota-title">
            项目垫资额度
            <JgBusinessHelp
              title="固定资金分配顺序"
              text="自有资金优先，不足部分再由垫资额度补足；使用人不能手工调整或重排两类资金。"
            />
          </h2>
          <p>额度使用记录与实际付款分配均以系统台账为准。</p>
        </div>
        <div class="panel-heading-actions">
          <t-tag
            theme="primary"
            variant="light"
          >
            正式台账
          </t-tag>
        </div>
      </div>

      <t-alert
        v-if="reviewNotice"
        theme="success"
        :message="reviewNotice"
        class="request-alert"
      />
      <t-alert
        v-if="reviewLaunchError"
        theme="error"
        title="审批资格校验失败"
        :message="reviewLaunchError"
        class="request-alert"
      />
      <t-alert
        v-if="terminationNotice"
        theme="success"
        :message="terminationNotice"
        class="request-alert"
      />
      <t-alert
        v-if="terminationLaunchError"
        theme="error"
        title="终止资格校验失败"
        :message="terminationLaunchError"
        class="request-alert"
      />
      <t-alert
        v-if="draftActionNotice"
        theme="success"
        :message="draftActionNotice"
        class="request-alert"
      />
      <t-alert
        v-if="draftActionError"
        theme="error"
        :message="draftActionError"
        class="request-alert"
      />

      <div class="summary-grid">
        <div class="summary-item">
          <span>累计额度金额</span>
          <strong>{{ formatMoney(workbench.summary.quotaAmountCents) }}</strong>
        </div>
        <div class="summary-item">
          <span>额度已使用净额</span>
          <strong>{{ formatMoney(workbench.summary.netUsedAmountCents) }}</strong>
        </div>
        <div class="summary-item">
          <span>当前可用额度</span>
          <strong>{{ formatMoney(workbench.summary.currentlyAvailableAmountCents) }}</strong>
        </div>
        <div class="summary-item">
          <span>生命周期记录</span>
          <strong>{{ workbench.rows.length }} 条</strong>
        </div>
      </div>
    </t-card>

    <t-card
      title="额度使用记录"
      :bordered="true"
      class="financing-quota-card"
    >
      <div
        v-if="!isCompact"
        class="jg-table-region jg-table-region--standard"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="quotaTablePrefs"
          :data="sortedQuotaRows"
          empty="暂无项目垫资额度记录"
          @sort-change="handleQuotaSortChange"
          @reset-preferences="handleResetQuotaPreferences"
        >
        <template #reason="{ row }">
          <div class="reason-cell">
            <JgLedgerSummaryCell :text="row.reason" />
            <span>{{ row.requestedByName || "未记录申请人" }} · {{ formatDateTime(row.createdAt) }}</span>
          </div>
        </template>
        <template #amountCents="{ row }">
          <span class="jg-money">{{ formatMoney(row.amountCents) }}</span>
        </template>
        <template #netUsedAmountCents="{ row }">
          <span class="jg-money">{{ formatMoney(row.netUsedAmountCents) }}</span>
        </template>
        <template #availableAmountCents="{ row }">
          <span class="jg-money">{{ formatMoney(row.availableAmountCents) }}</span>
        </template>
        <template #status="{ row }">
          <div class="status-cell">
            <t-tag
              :theme="statusTheme(row.status, row.isExpired)"
              variant="light"
            >
              {{ row.statusLabel }}
            </t-tag>
            <template v-if="row.status === 'terminated'">
              <span>终止人：{{ row.terminatedByName || "未记录" }}</span>
              <span>
                终止时间：{{ row.terminatedAt ? formatDateTime(row.terminatedAt) : "未记录" }}
              </span>
              <span class="termination-reason">
                终止原因：{{ row.terminationReason || "未记录" }}
              </span>
            </template>
            <JgPendingHandlerCell
              v-else-if="row.currentHandlerNames?.length || row.currentApproval?.currentHandlerNames?.length || row.currentApproval?.currentNodeName || hasUpcomingApprovalTurn(row) || hasUpcomingApprovalTurn(row.currentApproval)"
              :names="row.currentHandlerNames ?? row.currentApproval?.currentHandlerNames"
              :mode="row.currentHandlerMode ?? row.currentApproval?.currentHandlerMode"
              :subtitle="row.currentHandlerSubtitle ?? row.currentApproval?.currentHandlerSubtitle"
              :fallback="row.currentApproval?.currentNodeName"
              :my-approval-turn-state="row.myApprovalTurnState ?? row.currentApproval?.myApprovalTurnState"
              :nodes-ahead-count="row.nodesAheadCount ?? row.currentApproval?.nodesAheadCount"
              :my-upcoming-node-name="row.myUpcomingNodeName ?? row.currentApproval?.myUpcomingNodeName"
            />
            <span v-else-if="row.approvedByName">
              批准人：{{ row.approvedByName }}
            </span>
          </div>
        </template>
        <template #validUntil="{ row }">
          {{ row.validUntil ? formatDate(row.validUntil) : "长期有效" }}
        </template>
        <template #createdAt="{ row }">
          <span class="jg-mono-code">{{ formatDateTime(row.createdAt) }}</span>
        </template>
        <template #operation="{ row }">
          <div class="quota-actions">
            <ApprovalDocumentDownload
              business-type="project_financing_quota"
              :business-id="row.id"
              :refresh-key="row.status"
            />
            <t-button
              size="small"
              variant="text"
              @click="openApprovalProgress(row)"
            >
              审批流程图
            </t-button>
            <div
              v-if="reviewActionEnabled(row.reviewAction)"
              class="review-actions"
            >
              <t-button
                size="small"
                theme="primary"
                variant="text"
                :loading="reviewOpeningQuotaId === row.id"
                :disabled="reviewBusy || terminationBusy"
                @click="openReview(row, 'approve')"
              >
                通过
              </t-button>
              <t-button
                v-if="canReturnToPreviousQuota(row)"
                size="small"
                theme="warning"
                variant="text"
                :loading="reviewOpeningQuotaId === row.id"
                :disabled="reviewBusy || terminationBusy"
                @click="openReview(row, 'return_to_previous')"
              >
                退回上一节点
              </t-button>
              <t-button
                size="small"
                theme="danger"
                variant="text"
                :loading="reviewOpeningQuotaId === row.id"
                :disabled="reviewBusy || terminationBusy"
                @click="openReview(row, 'reject')"
              >
                驳回
              </t-button>
            </div>
            <t-button
              v-if="terminateActionEnabled(row.terminateAction)"
              size="small"
              theme="danger"
              variant="text"
              :loading="terminationOpeningQuotaId === row.id"
              :disabled="reviewBusy || terminationBusy"
              @click="openTermination(row)"
            >
              终止额度
            </t-button>
            <t-button
              v-if="row.canWithdrawApproval"
              size="small"
              theme="warning"
              variant="text"
              :disabled="reviewBusy || terminationBusy || draftActionBusy"
              @click="openWithdrawDialog(row)"
            >
              撤回审批
            </t-button>
            <t-button
              v-if="row.canEditDraft"
              size="small"
              theme="primary"
              variant="text"
              :disabled="reviewBusy || terminationBusy || draftActionBusy"
              @click="openDraftEditDialog(row)"
            >
              编辑草稿
            </t-button>
            <t-button
              v-if="row.canAbandonDraft"
              size="small"
              theme="danger"
              variant="text"
              :disabled="reviewBusy || terminationBusy || draftActionBusy"
              @click="openAbandonDialog(row)"
            >
              放弃申请
            </t-button>
          </div>
        </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="quota-mobile-list"
      >
        <p
          v-if="sortedQuotaRows.length === 0"
          class="quota-mobile-empty"
        >
          暂无项目垫资额度记录
        </p>
        <article
          v-for="row in sortedQuotaRows"
          :key="row.id"
          class="quota-mobile-card"
        >
          <div class="quota-mobile-card__head">
            <strong>{{ row.reason }}</strong>
            <t-tag
              :theme="statusTheme(row.status, row.isExpired)"
              variant="light"
              size="small"
            >
              {{ row.statusLabel }}
            </t-tag>
          </div>
          <p class="quota-mobile-card__meta">
            {{ row.requestedByName || "未记录申请人" }} · {{ formatDateTime(row.createdAt) }} · 有效期：{{ row.validUntil ? formatDate(row.validUntil) : "长期有效" }}
          </p>
          <div class="quota-mobile-card__metrics">
            <div>
              <span>申请额度</span>
              <strong class="jg-money">{{ formatMoney(row.amountCents) }}</strong>
            </div>
            <div>
              <span>净占用</span>
              <strong class="jg-money">{{ formatMoney(row.netUsedAmountCents) }}</strong>
            </div>
            <div>
              <span>可用余额</span>
              <strong class="jg-money">{{ formatMoney(row.availableAmountCents) }}</strong>
            </div>
          </div>
          <p
            v-if="row.status === 'terminated'"
            class="quota-mobile-card__meta"
          >
            终止人：{{ row.terminatedByName || "未记录" }} · 原因：{{ row.terminationReason || "未记录" }}
          </p>
          <JgPendingHandlerCell
            v-else-if="row.currentHandlerNames?.length || row.currentApproval?.currentHandlerNames?.length || row.currentApproval?.currentNodeName || hasUpcomingApprovalTurn(row) || hasUpcomingApprovalTurn(row.currentApproval)"
            :names="row.currentHandlerNames ?? row.currentApproval?.currentHandlerNames"
            :mode="row.currentHandlerMode ?? row.currentApproval?.currentHandlerMode"
            :subtitle="row.currentHandlerSubtitle ?? row.currentApproval?.currentHandlerSubtitle"
            :fallback="row.currentApproval?.currentNodeName"
            :my-approval-turn-state="row.myApprovalTurnState ?? row.currentApproval?.myApprovalTurnState"
            :nodes-ahead-count="row.nodesAheadCount ?? row.currentApproval?.nodesAheadCount"
            :my-upcoming-node-name="row.myUpcomingNodeName ?? row.currentApproval?.myUpcomingNodeName"
          />
          <div class="quota-actions">
            <ApprovalDocumentDownload
              business-type="project_financing_quota"
              :business-id="row.id"
              :refresh-key="row.status"
            />
            <t-button
              size="small"
              variant="outline"
              @click="openApprovalProgress(row)"
            >
              审批流程图
            </t-button>
            <template v-if="reviewActionEnabled(row.reviewAction)">
              <t-button
                size="small"
                theme="primary"
                :loading="reviewOpeningQuotaId === row.id"
                :disabled="reviewBusy || terminationBusy"
                @click="openReview(row, 'approve')"
              >
                通过
              </t-button>
              <t-button
                v-if="canReturnToPreviousQuota(row)"
                size="small"
                theme="warning"
                variant="outline"
                :loading="reviewOpeningQuotaId === row.id"
                :disabled="reviewBusy || terminationBusy"
                @click="openReview(row, 'return_to_previous')"
              >
                退回上一节点
              </t-button>
              <t-button
                size="small"
                theme="danger"
                variant="outline"
                :loading="reviewOpeningQuotaId === row.id"
                :disabled="reviewBusy || terminationBusy"
                @click="openReview(row, 'reject')"
              >
                驳回
              </t-button>
            </template>
            <t-button
              v-if="terminateActionEnabled(row.terminateAction)"
              size="small"
              theme="danger"
              variant="outline"
              :loading="terminationOpeningQuotaId === row.id"
              :disabled="reviewBusy || terminationBusy"
              @click="openTermination(row)"
            >
              终止额度
            </t-button>
            <t-button
              v-if="row.canWithdrawApproval"
              size="small"
              theme="warning"
              variant="outline"
              :disabled="reviewBusy || terminationBusy || draftActionBusy"
              @click="openWithdrawDialog(row)"
            >
              撤回审批
            </t-button>
            <t-button
              v-if="row.canEditDraft"
              size="small"
              theme="primary"
              variant="outline"
              :disabled="reviewBusy || terminationBusy || draftActionBusy"
              @click="openDraftEditDialog(row)"
            >
              编辑草稿
            </t-button>
            <t-button
              v-if="row.canAbandonDraft"
              size="small"
              theme="danger"
              variant="outline"
              :disabled="reviewBusy || terminationBusy || draftActionBusy"
              @click="openAbandonDialog(row)"
            >
              放弃申请
            </t-button>
          </div>
        </article>
      </div>
    </t-card>

    <ApprovalProgressPanel
      v-if="activePendingQuota"
      business-type="project_financing_quota"
      :business-id="activePendingQuota.id"
      :refresh-key="`${activePendingQuota.id}:${activePendingQuota.status}:${activePendingQuota.lifecycleToken}:${activePendingQuota.updatedAt}`"
      @loaded="onApprovalProgressLoaded(activePendingQuota.id, $event)"
    />

    <t-card
      title="不可变资金使用记录"
      :bordered="true"
      class="financing-quota-card"
    >
      <p class="usage-description">
        每笔实际付款保留自有资金、全部垫资额度与当前额度的借贷发生额，冲正也作为独立历史保留。
      </p>
      <div
        v-if="!isCompact"
        class="jg-table-region jg-table-region--standard"
      >
        <JgLedgerTable
          row-key="key"
          size="small"
          :preferences="usageTablePrefs"
          :data="sortedUsageRows"
          empty="暂无垫资额度实际使用记录"
          @sort-change="handleUsageSortChange"
          @reset-preferences="handleResetUsagePreferences"
        >
        <template #quota="{ row }">
          <div class="reason-cell">
            <strong>{{ row.quotaReason }}</strong>
            <span v-if="row.quotaRequestedByName">{{ row.quotaRequestedByName }}</span>
          </div>
        </template>
        <template #business="{ row }">
          <div class="reason-cell">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.resolvedTarget"
              :label="row.businessDisplayCode || businessTypeLabel(row.businessType)"
              :mono="Boolean(row.businessDisplayCode)"
            />
            <span v-if="row.businessDisplayCode">{{ businessTypeLabel(row.businessType) }}</span>
          </div>
        </template>
        <template #summary="{ row }">
          <JgLedgerSummaryCell :text="row.summary" />
        </template>
        <template #projectCashNetAmountCents="{ row }">
          <span class="jg-money">{{ formatMoney(row.projectCashNetAmountCents) }}</span>
        </template>
        <template #financingQuotaNetAmountCents="{ row }">
          <span class="jg-money">{{ formatMoney(row.financingQuotaNetAmountCents) }}</span>
        </template>
        <template #currentQuotaNetAmountCents="{ row }">
          <div class="amount-breakdown jg-money">
            <strong>{{ formatMoney(row.currentQuotaNetAmountCents) }}</strong>
            <span>借 {{ formatMoney(row.currentQuotaDebitAmountCents) }}</span>
            <span>贷 {{ formatMoney(row.currentQuotaCreditAmountCents) }}</span>
          </div>
        </template>
        <template #occurredAt="{ row }">
          <span class="jg-mono-code">{{ formatDateTime(row.occurredAt) }}</span>
        </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="quota-mobile-list"
      >
        <p
          v-if="sortedUsageRows.length === 0"
          class="quota-mobile-empty"
        >
          暂无垫资额度实际使用记录
        </p>
        <article
          v-for="row in sortedUsageRows"
          :key="row.key"
          class="quota-mobile-card"
        >
          <div class="quota-mobile-card__head">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.resolvedTarget"
              :label="row.businessDisplayCode || businessTypeLabel(row.businessType)"
              :mono="Boolean(row.businessDisplayCode)"
            />
            <span class="jg-mono-code quota-mobile-card__time">{{ formatDateTime(row.occurredAt) }}</span>
          </div>
          <p class="quota-mobile-card__meta">
            额度：{{ row.quotaReason }}{{ row.quotaRequestedByName ? `（${row.quotaRequestedByName}）` : "" }}
          </p>
          <p
            v-if="row.summary"
            class="quota-mobile-card__meta"
          >
            {{ row.summary }}
          </p>
          <div class="quota-mobile-card__metrics">
            <div>
              <span>自有资金</span>
              <strong class="jg-money">{{ formatMoney(row.projectCashNetAmountCents) }}</strong>
            </div>
            <div>
              <span>全部垫资</span>
              <strong class="jg-money">{{ formatMoney(row.financingQuotaNetAmountCents) }}</strong>
            </div>
            <div>
              <span>当前额度净额</span>
              <strong class="jg-money">{{ formatMoney(row.currentQuotaNetAmountCents) }}</strong>
            </div>
          </div>
        </article>
      </div>
    </t-card>

    <t-dialog
      v-if="reviewArmed && selectedFinancingQuotaReviewAction && selectedFinancingQuotaReviewAction.enabled"
      attach="body"
      :visible="reviewVisible"
      :header="
        reviewContext.decision === 'approve'
          ? '确认通过垫资额度审批？'
          : reviewContext.decision === 'return_to_previous'
            ? '确认退回上一审批节点重审？'
            : '确认驳回垫资额度审批？'
      "
      width="min(560px, calc(100vw - 32px))"
      :close-btn="!reviewBusy"
      :close-on-esc-keydown="!reviewBusy"
      :close-on-overlay-click="false"
      @close="cancelReview"
      @update:visible="handleReviewVisibleChange"
    >
      <div class="review-form">
        <t-alert
          theme="warning"
          title="请确认审批影响"
          :message="reviewContext.decision === 'approve'
            ? (reviewContext.isParallel
              ? '通过后将记录本岗位审批意见；财务主管与董事长/总经理全部通过后额度才生效，本操作不会占用额度。'
              : '通过后将推进当前审批流程；只有董事长或总经理终审通过后额度才生效，本操作不会占用额度。')
            : reviewContext.decision === 'return_to_previous'
              ? '退回后将交由上一审批节点重新核对审批，不退回草稿，请填写退回原因。'
              : '驳回后本轮额度审批结束，审批意见和签名将保留在审计历史中。'"
        />
        <div
          v-if="reviewContext.pendingDuties.length > 1"
          class="review-duty-field"
        >
          <span>选择本次办理的审批岗位 <b aria-hidden="true">*</b></span>
          <t-radio-group
            :value="reviewContext.expectedNodeIndex"
            variant="default-filled"
            :disabled="reviewAttempted"
            @change="handleReviewDutyChange"
          >
            <t-radio-button
              v-for="duty in reviewContext.pendingDuties"
              :key="duty.nodeIndex"
              :value="duty.nodeIndex"
            >
              {{ duty.name }}
            </t-radio-button>
          </t-radio-group>
        </div>
        <div
          v-else-if="reviewContext.pendingDuties.length === 1"
          class="review-duty-field"
        >
          <span>当前审批岗位</span>
          <t-space
            align="center"
            size="small"
          >
            <t-tag
              theme="primary"
              variant="light"
            >
              {{ reviewContext.pendingDuties[0].name }}
            </t-tag>
            <t-tag
              v-if="reviewContext.isParallel"
              variant="outline"
            >
              多人审批
            </t-tag>
          </t-space>
        </div>
        <label>
          <span>{{ reviewContext.decision === 'return_to_previous' ? '退回上一节点原因' : '审批意见（选填）' }} <b v-if="reviewContext.decision === 'return_to_previous'" aria-hidden="true">*</b></span>
          <t-textarea
            v-model="reviewForm.comment"
            :disabled="reviewAttempted"
            :autosize="{ minRows: 2, maxRows: 5 }"
            :placeholder="reviewContext.decision === 'return_to_previous' ? '请填写退回上一节点的原因（必填）' : '填写审批意见'"
          />
        </label>
        <label v-if="reviewContext.requiresSelfReviewConfirmation">
          <span>本人独立复核说明 <b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="reviewForm.selfReviewReason"
            :disabled="reviewAttempted"
            :autosize="{ minRows: 3, maxRows: 5 }"
            placeholder="说明本人发起后如何完成独立复核"
          />
        </label>
        <label>
          <span>当前登录密码 <b aria-hidden="true">*</b></span>
          <t-input
            v-model="reviewForm.confirmationPassword"
            type="password"
            autocomplete="current-password"
            :disabled="reviewAttempted"
            placeholder="用于确认当前操作者身份"
          />
        </label>
        <t-alert
          v-if="reviewError"
          theme="error"
          title="暂时无法提交"
          :message="reviewError"
        />
      </div>
      <template #footer>
        <t-space>
          <t-button
            variant="outline"
            :disabled="reviewBusy"
            @click="cancelReview"
          >
            取消
          </t-button>
          <t-button
            v-if="reviewContext.decision === 'approve' && selectedFinancingQuotaReviewAction && selectedFinancingQuotaReviewAction.enabled"
            theme="primary"
            :loading="reviewBusy"
            :disabled="reviewBusy"
            @click="submitApproveReview"
          >
            确认通过
          </t-button>
          <t-button
            v-if="reviewContext.decision === 'return_to_previous' && selectedFinancingQuotaReviewAction && selectedFinancingQuotaReviewAction.enabled"
            theme="warning"
            :loading="reviewBusy"
            :disabled="reviewBusy"
            @click="submitReturnToPreviousReview"
          >
            确认退回上一节点
          </t-button>
          <t-button
            v-if="reviewContext.decision === 'reject' && selectedFinancingQuotaReviewAction && selectedFinancingQuotaReviewAction.enabled"
            theme="danger"
            :loading="reviewBusy"
            :disabled="reviewBusy"
            @click="submitRejectReview"
          >
            确认驳回
          </t-button>
        </t-space>
      </template>
    </t-dialog>

    <t-dialog
      v-if="terminationArmed && selectedFinancingQuotaTerminationAction && selectedFinancingQuotaTerminationAction.enabled"
      attach="body"
      :visible="terminationVisible"
      header="确认终止垫资额度？"
      width="min(560px, calc(100vw - 32px))"
      :close-btn="!terminationBusy"
      :close-on-esc-keydown="!terminationBusy"
      :close-on-overlay-click="false"
      @close="cancelTermination"
      @update:visible="handleTerminationVisibleChange"
    >
      <div class="termination-form">
        <t-alert
          theme="error"
          title="终止后立即阻止新占用"
          message="本操作不删除、不释放、不重排既有资金使用和冲正历史；后续合法退款或冲正仍以系统正式台账为准。"
        />
        <div class="termination-impact">
          <span>当前已占用</span>
          <strong>{{ formatMoney(terminationContext.netUsedAmountCents) }}</strong>
          <span>当前剩余额度</span>
          <strong>{{ formatMoney(terminationContext.availableAmountCents) }}</strong>
        </div>
        <label>
          <span>终止原因 <b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="terminationForm.reason"
            :disabled="terminationAttempted"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="说明终止额度的业务原因"
          />
        </label>
        <label>
          <span>当前登录密码 <b aria-hidden="true">*</b></span>
          <t-input
            v-model="terminationForm.confirmationPassword"
            type="password"
            autocomplete="current-password"
            :disabled="terminationAttempted"
            placeholder="用于确认当前操作者身份"
          />
        </label>
        <t-alert
          v-if="terminationError"
          theme="error"
          title="暂时无法提交"
          :message="terminationError"
        />
      </div>
      <template #footer>
        <t-space>
          <t-button
            variant="outline"
            :disabled="terminationBusy"
            @click="cancelTermination"
          >
            取消
          </t-button>
          <t-button
            v-if="selectedFinancingQuotaTerminationAction && selectedFinancingQuotaTerminationAction.enabled"
            theme="danger"
            :loading="terminationBusy"
            :disabled="terminationBusy"
            @click="submitTermination"
          >
            确认终止
          </t-button>
        </t-space>
      </template>
    </t-dialog>

    <t-dialog
      :visible="approvalProgressVisible"
      attach="body"
      header="垫资额度审批流程图"
      width="min(920px, calc(100vw - 32px))"
      :footer="false"
      @close="closeApprovalProgress"
      @update:visible="handleApprovalProgressVisibleChange"
    >
      <div
        v-if="approvalProgressQuota"
        class="approval-progress-dialog"
      >
        <div class="approval-progress-dialog__summary">
          <strong>{{ approvalProgressQuota.reason }}</strong>
          <span>
            额度 {{ formatMoney(approvalProgressQuota.amountCents) }} · {{ approvalProgressQuota.statusLabel }}
          </span>
        </div>
        <ApprovalProgressPanel
          business-type="project_financing_quota"
          :business-id="approvalProgressQuota.id"
          :refresh-key="`${approvalProgressQuota.id}:${approvalProgressQuota.status}:${approvalProgressQuota.lifecycleToken}:${approvalProgressQuota.updatedAt}`"
          @loaded="onApprovalProgressLoaded(approvalProgressQuota.id, $event)"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="withdrawDialogVisible"
      attach="body"
      header="撤回垫资额度审批"
      width="min(520px, calc(100vw - 32px))"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: draftActionBusy }"
      cancel-btn="取消"
      :close-btn="!draftActionBusy"
      :close-on-esc-keydown="!draftActionBusy"
      :close-on-overlay-click="false"
      @confirm="confirmWithdrawQuota"
      @close="closeWithdrawDialog"
      @cancel="closeWithdrawDialog"
    >
      <div class="review-form">
        <p>撤回后该垫资额度申请将退回草稿状态，您可修改金额、事由或有效期后重新提交，或选择放弃申请。</p>
        <label>
          <span>撤回原因（选填）</span>
          <t-textarea
            v-model="withdrawReason"
            :disabled="draftActionBusy"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可留空"
          />
        </label>
        <t-alert
          v-if="draftDialogError"
          theme="error"
          :message="draftDialogError"
        />
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="draftEditDialogVisible"
      attach="body"
      header="编辑垫资额度草稿"
      width="min(560px, calc(100vw - 32px))"
      :footer="false"
      :close-btn="!draftActionBusy"
      :close-on-esc-keydown="!draftActionBusy"
      :close-on-overlay-click="false"
      @close="closeDraftEditDialog"
    >
      <div class="review-form">
        <label>
          <span>申请额度金额（元） <b aria-hidden="true">*</b></span>
          <JgMoneyInput
            v-model="draftEditForm.amountYuan"
            unit="yuan"
            required
            :disabled="draftActionBusy"
            placeholder="例如：50000.00"
          />
        </label>
        <label>
          <span>申请事由 <b aria-hidden="true">*</b></span>
          <t-textarea
            v-model="draftEditForm.reason"
            :disabled="draftActionBusy"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 5 }"
            placeholder="请填写申请垫资额度的原因"
          />
        </label>
        <label>
          <span>有效期（选填，YYYY-MM-DD，留空为长期有效）</span>
          <t-input
            v-model="draftEditForm.validUntil"
            :disabled="draftActionBusy"
            placeholder="例如：2027-12-31"
          />
        </label>
        <t-alert
          v-if="draftDialogError"
          theme="error"
          :message="draftDialogError"
        />
        <div class="quota-actions">
          <t-button
            variant="outline"
            :loading="draftActionBusy"
            @click="submitDraftEdit(false)"
          >
            保存草稿
          </t-button>
          <t-button
            theme="primary"
            :loading="draftActionBusy"
            @click="submitDraftEdit(true)"
          >
            保存并重新提交
          </t-button>
          <t-button
            variant="text"
            :disabled="draftActionBusy"
            @click="closeDraftEditDialog"
          >
            取消
          </t-button>
        </div>
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="abandonDialogVisible"
      attach="body"
      header="放弃垫资额度草稿"
      width="min(520px, calc(100vw - 32px))"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: draftActionBusy }"
      cancel-btn="取消"
      :close-btn="!draftActionBusy"
      :close-on-esc-keydown="!draftActionBusy"
      :close-on-overlay-click="false"
      @confirm="confirmAbandonQuota"
      @close="closeAbandonDialog"
      @cancel="closeAbandonDialog"
    >
      <div class="review-form">
        <p>放弃后该草稿将转为「已放弃」终态，不可再编辑或重新提交，确认放弃？</p>
        <label>
          <span>放弃原因（选填）</span>
          <t-textarea
            v-model="abandonReason"
            :disabled="draftActionBusy"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="可留空"
          />
        </label>
        <t-alert
          v-if="draftDialogError"
          theme="error"
          :message="draftDialogError"
        />
      </div>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import type { TableSort } from "tdesign-vue-next";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import type { RouteLocationRaw } from "vue-router";
import { useAuthStore } from "../../../auth/auth.store";
import { formatUnknownApiError } from "../../../api/error-message";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import ApprovalDocumentDownload from "../../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../../api/approval-progress.api";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import JgPendingHandlerCell from "../../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../../components/jg-pending-handler.helpers";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE } from "../../../lib/ledger-plain-text";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveFinancingQuotaUsageTarget,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";
import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch
} from "vue";
import { centsTextToInputYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../../lib/money";
import {
  abandonProjectFinancingQuota,
  createProjectFinancingQuotaTerminationExecutionState,
  createProjectFinancingQuotaTerminationAttemptState,
  createProjectFinancingQuotaReviewExecutionState,
  createProjectFinancingQuotaReviewAttemptState,
  executeProjectFinancingQuotaReviewAction,
  executeProjectFinancingQuotaTerminationAction,
  fetchProjectFinancingQuotaTerminationCapability,
  fetchProjectFinancingQuotaReviewCapability,
  fetchProjectFinancingQuotaWorkbench,
  resubmitProjectFinancingQuota,
  reviewActionEnabled,
  terminateActionEnabled,
  updateProjectFinancingQuotaDraft,
  withdrawProjectFinancingQuota,
  type ProjectFinancingQuotaActionReadModel,
  type ProjectFinancingQuotaPendingDuty,
  type ProjectFinancingQuotaReviewAttemptState,
  type ProjectFinancingQuotaReviewDecision,
  type ProjectFinancingQuotaReviewExecutionState,
  type ProjectFinancingQuotaReviewExecutionSubmission,
  type ProjectFinancingQuotaRowReadModel,
  type ProjectFinancingQuotaStatus,
  type ProjectFinancingQuotaTerminationAttemptState,
  type ProjectFinancingQuotaTerminationExecutionState,
  type ProjectFinancingQuotaTerminationExecutionSubmission,
  type ProjectFinancingQuotaWorkbenchReadModel
} from "../../../api/project-financing-quota.api";

const props = defineProps<{
  projectId: string;
  workbench: ProjectFinancingQuotaWorkbenchReadModel;
}>();
const emit = defineEmits<{
  updated: [workbench: ProjectFinancingQuotaWorkbenchReadModel];
}>();

const isCompact = useCompactViewport();

type ReviewContext = {
  projectId: string;
  quotaId: string;
  projectGeneration: number;
  actionId: string;
  lifecycleToken: string;
  decision: ProjectFinancingQuotaReviewDecision;
  requiresSelfReviewConfirmation: boolean;
  isParallel: boolean;
  pendingDuties: ProjectFinancingQuotaPendingDuty[];
  expectedNodeIndex?: number;
};

type ReviewOperationContext = ReviewContext & {
  operationId: number;
};

type TerminationContext = {
  projectId: string;
  quotaId: string;
  projectGeneration: number;
  actionId: string;
  lifecycleToken: string;
  netUsedAmountCents: string;
  availableAmountCents: string;
};

type TerminationOperationContext = TerminationContext & {
  operationId: number;
};

const EMPTY_REVIEW_CONTEXT: ReviewContext = {
  projectId: "",
  quotaId: "",
  projectGeneration: -1,
  actionId: "",
  lifecycleToken: "",
  decision: "approve",
  requiresSelfReviewConfirmation: false,
  isParallel: false,
  pendingDuties: [],
  expectedNodeIndex: undefined
};

const EMPTY_TERMINATION_CONTEXT: TerminationContext = {
  projectId: "",
  quotaId: "",
  projectGeneration: -1,
  actionId: "",
  lifecycleToken: "",
  netUsedAmountCents: "0",
  availableAmountCents: "0"
};

const reviewVisible = ref(false);
const reviewBusy = ref(false);
const reviewAttempted = ref(false);
const reviewError = ref("");
const reviewLaunchError = ref("");
const reviewNotice = ref("");
const reviewOpeningQuotaId = ref("");
const reviewForm = ref(createReviewForm());
const reviewContext = ref<ReviewContext>({ ...EMPTY_REVIEW_CONTEXT });
const selectedFinancingQuotaReviewAction = shallowRef<
  ProjectFinancingQuotaActionReadModel | null
>(null);
const reviewArmed = ref(false);
const terminationVisible = ref(false);
const terminationBusy = ref(false);
const terminationAttempted = ref(false);
const terminationError = ref("");
const terminationLaunchError = ref("");
const terminationNotice = ref("");
const terminationOpeningQuotaId = ref("");
const terminationForm = ref(createTerminationForm());
const terminationContext = ref<TerminationContext>({
  ...EMPTY_TERMINATION_CONTEXT
});
const selectedFinancingQuotaTerminationAction = shallowRef<
  ProjectFinancingQuotaActionReadModel | null
>(null);
const terminationArmed = ref(false);
const approvalProgressQuotaId = ref("");
const canReturnToPreviousByQuotaId = ref<Record<string, boolean>>({});
function canReturnToPreviousQuota(row: ProjectFinancingQuotaRowReadModel): boolean {
  if (row.id in canReturnToPreviousByQuotaId.value) {
    return Boolean(canReturnToPreviousByQuotaId.value[row.id]);
  }
  const approval = row.currentApproval;
  return Boolean(
    approval &&
      approval.isParallel !== true &&
      approval.currentNodeIndex >= 1
  );
}
function onApprovalProgressLoaded(quotaId: string, progress: ApprovalProgress | null) {
  canReturnToPreviousByQuotaId.value = {
    ...canReturnToPreviousByQuotaId.value,
    [quotaId]: Boolean(progress?.canReturnToPrevious)
  };
}
const draftActionBusy = ref(false);
const draftActionNotice = ref("");
const draftActionError = ref("");
const draftDialogError = ref("");
const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<ProjectFinancingQuotaRowReadModel | null>(null);
const withdrawReason = ref("");
const draftEditDialogVisible = ref(false);
const draftEditTarget = ref<ProjectFinancingQuotaRowReadModel | null>(null);
const draftEditForm = ref({ amountYuan: "", reason: "", validUntil: "" });
const abandonDialogVisible = ref(false);
const abandonTarget = ref<ProjectFinancingQuotaRowReadModel | null>(null);
const abandonReason = ref("");
const activePendingQuota = computed(
  () => props.workbench.rows.find((row) => row.status === "approval_pending") ?? null
);
const approvalProgressQuota = computed(
  () => props.workbench.rows.find((row) => row.id === approvalProgressQuotaId.value) ?? null
);
const approvalProgressVisible = computed(() => Boolean(approvalProgressQuota.value));
let componentAlive = true;
let projectGeneration = 0;
let reviewOpenSequence = 0;
let reviewOperationSequence = 0;
let activeReviewOperationId = 0;
let terminationOpenSequence = 0;
let terminationOperationSequence = 0;
let activeTerminationOperationId = 0;
let reviewAttemptState: ProjectFinancingQuotaReviewAttemptState =
  createProjectFinancingQuotaReviewAttemptState();
let reviewExecutionState: ProjectFinancingQuotaReviewExecutionState<ReviewOperationContext> =
  createProjectFinancingQuotaReviewExecutionState<ReviewOperationContext>();
let terminationAttemptState: ProjectFinancingQuotaTerminationAttemptState =
  createProjectFinancingQuotaTerminationAttemptState();
let terminationExecutionState: ProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext> =
  createProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext>();

onBeforeUnmount(() => {
  componentAlive = false;
  projectGeneration += 1;
  reviewOpenSequence += 1;
  activeReviewOperationId = 0;
  reviewExecutionState =
    createProjectFinancingQuotaReviewExecutionState<ReviewOperationContext>();
  terminationOpenSequence += 1;
  activeTerminationOperationId = 0;
  terminationExecutionState =
    createProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext>();
});

watch(
  () => props.projectId,
  () => {
    projectGeneration += 1;
    reviewOpenSequence += 1;
    activeReviewOperationId = 0;
    reviewExecutionState =
      createProjectFinancingQuotaReviewExecutionState<ReviewOperationContext>();
    reviewOpeningQuotaId.value = "";
    reviewBusy.value = false;
    clearReviewSelection();
    reviewLaunchError.value = "";
    reviewNotice.value = "";
    terminationOpenSequence += 1;
    activeTerminationOperationId = 0;
    terminationExecutionState =
      createProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext>();
    terminationOpeningQuotaId.value = "";
    terminationBusy.value = false;
    clearTerminationSelection();
    terminationLaunchError.value = "";
    terminationNotice.value = "";
    draftActionNotice.value = "";
    draftActionError.value = "";
    draftDialogError.value = "";
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    draftEditDialogVisible.value = false;
    draftEditTarget.value = null;
    abandonDialogVisible.value = false;
    abandonTarget.value = null;
    approvalProgressQuotaId.value = "";
  }
);

type UsageTableRow = ProjectFinancingQuotaRowReadModel["usageGroups"][number] & {
  key: string;
  quotaId: string;
  quotaReason: string;
  quotaRequestedByName: string | null;
  businessDisplayCode: string;
  resolvedTarget: RouteLocationRaw | null;
  summary: string;
};

const DEFAULT_QUOTA_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};
const DEFAULT_USAGE_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};

const quotaColumns: readonly JgLedgerColumnDefinition<ProjectFinancingQuotaRowReadModel>[] = [
  { key: "reason", label: "申请事由 / 申请人", required: true, fixed: "left", defaultWidth: 260, minWidth: 200, cellRole: "summary" },
  { key: "amountCents", label: "额度金额", defaultWidth: 136, minWidth: 120, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "netUsedAmountCents", label: "已使用净额", defaultWidth: 136, minWidth: 120, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "availableAmountCents", label: "当前可用", defaultWidth: 136, minWidth: 120, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "status", label: `状态 / ${LEDGER_PENDING_HANDLER_COLUMN_TITLE}`, defaultWidth: 210, minWidth: 170, cellRole: "full-name" },
  { key: "validUntil", label: "有效期", defaultWidth: 128, minWidth: 110, cellRole: "time" },
  { key: "createdAt", label: "提交时间", defaultVisible: false, defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true },
  { key: "operation", label: "审批 / 终止", required: true, fixed: "right", defaultWidth: 248, minWidth: 140, cellRole: "actions", resizable: false }
];

const usageColumns: readonly JgLedgerColumnDefinition<UsageTableRow>[] = [
  { key: "quota", label: "所属额度", required: true, fixed: "left", defaultWidth: 210, minWidth: 160, cellRole: "full-name" },
  { key: "business", label: "业务对象", required: true, defaultWidth: 200, minWidth: 160, cellRole: "code" },
  { key: "summary", label: "业务事由", defaultWidth: 240, minWidth: 160, cellRole: "summary" },
  { key: "projectCashNetAmountCents", label: "自有资金净额", defaultWidth: 148, minWidth: 124, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "financingQuotaNetAmountCents", label: "全部垫资净额", defaultWidth: 148, minWidth: 124, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "currentQuotaNetAmountCents", label: "本额度借 / 贷 / 净额", defaultWidth: 184, minWidth: 150, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "occurredAt", label: "发生时间", defaultWidth: 168, minWidth: 140, cellRole: "time", sortable: true }
];

const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const quotaTablePrefs = useTablePreferences<ProjectFinancingQuotaRowReadModel>({
  pageId: "project-financing-quota-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: quotaColumns,
  defaultSort: DEFAULT_QUOTA_SORT
});
const usageTablePrefs = useTablePreferences<UsageTableRow>({
  pageId: "project-financing-quota-usage-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: usageColumns,
  defaultSort: DEFAULT_USAGE_SORT
});
const lastQuotaSort = ref(quotaTablePrefs.sort.value ?? { ...DEFAULT_QUOTA_SORT });
const lastUsageSort = ref(usageTablePrefs.sort.value ?? { ...DEFAULT_USAGE_SORT });

function handleQuotaSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastQuotaSort.value, DEFAULT_QUOTA_SORT);
  lastQuotaSort.value = resolved;
  quotaTablePrefs.setSort(resolved);
}
function handleResetQuotaPreferences() {
  lastQuotaSort.value = { ...DEFAULT_QUOTA_SORT };
}
function handleUsageSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastUsageSort.value, DEFAULT_USAGE_SORT);
  lastUsageSort.value = resolved;
  usageTablePrefs.setSort(resolved);
}
function handleResetUsagePreferences() {
  lastUsageSort.value = { ...DEFAULT_USAGE_SORT };
}

const sortedQuotaRows = computed(() => {
  const effective = quotaTablePrefs.sort.value ?? DEFAULT_QUOTA_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...props.workbench.rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "netUsedAmountCents") {
      const left = parseSortableBigInt(a.netUsedAmountCents);
      const right = parseSortableBigInt(b.netUsedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "availableAmountCents") {
      const left = parseSortableBigInt(a.availableAmountCents);
      const right = parseSortableBigInt(b.availableAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.createdAt) - parseSortableTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.createdAt) - parseSortableTimestamp(a.createdAt);
    if (fallback !== 0) return fallback;
    return b.id.localeCompare(a.id);
  });
});

const usageRows = computed<UsageTableRow[]>(() =>
  props.workbench.rows.flatMap((quota) =>
    quota.usageGroups.map((usageGroup) => ({
      ...usageGroup,
      key: `${quota.id}:${usageGroup.executionType}:${usageGroup.executionId}`,
      quotaId: quota.id,
      quotaReason: quota.reason,
      quotaRequestedByName: quota.requestedByName,
      businessDisplayCode: typeof usageGroup.businessCode === "string" ? usageGroup.businessCode.trim() : "",
      resolvedTarget: resolveFinancingQuotaUsageTarget(usageGroup, props.projectId),
      summary: typeof usageGroup.summary === "string" ? usageGroup.summary.trim() : ""
    }))
  )
);

const sortedUsageRows = computed(() => {
  const effective = usageTablePrefs.sort.value ?? DEFAULT_USAGE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...usageRows.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "projectCashNetAmountCents") {
      const left = parseSortableBigInt(a.projectCashNetAmountCents);
      const right = parseSortableBigInt(b.projectCashNetAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "financingQuotaNetAmountCents") {
      const left = parseSortableBigInt(a.financingQuotaNetAmountCents);
      const right = parseSortableBigInt(b.financingQuotaNetAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "currentQuotaNetAmountCents") {
      const left = parseSortableBigInt(a.currentQuotaNetAmountCents);
      const right = parseSortableBigInt(b.currentQuotaNetAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.occurredAt) - parseSortableTimestamp(b.occurredAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.occurredAt) - parseSortableTimestamp(a.occurredAt);
    if (fallback !== 0) return fallback;
    return b.key.localeCompare(a.key);
  });
});

function openApprovalProgress(row: ProjectFinancingQuotaRowReadModel) {
  approvalProgressQuotaId.value = row.id;
}

function closeApprovalProgress() {
  approvalProgressQuotaId.value = "";
}

function handleApprovalProgressVisibleChange(visible: boolean) {
  if (!visible) closeApprovalProgress();
}

async function openReview(
  row: ProjectFinancingQuotaRowReadModel,
  decision: ProjectFinancingQuotaReviewDecision
) {
  if (
    reviewOpeningQuotaId.value ||
    reviewBusy.value ||
    reviewVisible.value ||
    terminationOpeningQuotaId.value ||
    terminationBusy.value ||
    terminationVisible.value ||
    props.workbench.project.id !== props.projectId ||
    !reviewActionEnabled(row.reviewAction)
  ) {
    return;
  }

  clearReviewSelection();
  const isParallel = row.currentApproval?.isParallel === true;
  const pendingDuties = [...(row.currentApproval?.pendingDuties ?? [])];
  const initialDuty = pendingDuties[0] ?? null;
  const context: ReviewContext = {
    projectId: props.projectId,
    quotaId: row.id,
    projectGeneration,
    actionId: crypto.randomUUID(),
    lifecycleToken: row.lifecycleToken,
    decision,
    requiresSelfReviewConfirmation: initialDuty
      ? initialDuty.requiresSelfReviewConfirmation === true
      : row.reviewAction.requiresSelfReviewConfirmation === true,
    isParallel,
    pendingDuties,
    expectedNodeIndex: initialDuty?.nodeIndex
  };
  const openReviewId = ++reviewOpenSequence;
  reviewContext.value = context;
  reviewOpeningQuotaId.value = row.id;
  reviewLaunchError.value = "";
  reviewNotice.value = "";
  try {
    const freshCapability = await fetchProjectFinancingQuotaReviewCapability(
      context.projectId,
      context.quotaId
    );
    if (!reviewOpenContextIsCurrent(context, openReviewId)) return;
    const requiresSelfReviewConfirmation = initialDuty
      ? initialDuty.requiresSelfReviewConfirmation === true
      : freshCapability.reviewAction.requiresSelfReviewConfirmation === true;
    if (
      freshCapability.projectId !== context.projectId ||
      freshCapability.quotaId !== context.quotaId ||
      freshCapability.status !== "approval_pending" ||
      freshCapability.reviewAction.key !== "review_financing_quota" ||
      freshCapability.reviewAction.enabled !== true ||
      freshCapability.reviewAction.requiredAction !==
        "project.financing_quota.approve" ||
      freshCapability.reviewAction.requiresPassword !== true
    ) {
      throw new Error("项目垫资额度审批资格已变化，请刷新台账后重试");
    }
    reviewContext.value = {
      ...context,
      lifecycleToken: freshCapability.lifecycleToken,
      requiresSelfReviewConfirmation
    };
    selectedFinancingQuotaReviewAction.value =
      freshCapability.reviewAction;
    reviewAttemptState = createProjectFinancingQuotaReviewAttemptState();
    reviewArmed.value = true;
    reviewVisible.value = true;
  } catch (error) {
    if (reviewOpenOperationIsCurrent(context, openReviewId)) {
      reviewContext.value = { ...EMPTY_REVIEW_CONTEXT };
      reviewLaunchError.value = errorMessage(
        error,
        "项目垫资额度审批资格校验失败"
      );
    }
  } finally {
    if (reviewOpenOperationIsCurrent(context, openReviewId)) {
      reviewOpeningQuotaId.value = "";
    }
  }
}

function handleReviewDutyChange(value: string | number | boolean) {
  if (reviewAttempted.value || reviewBusy.value) return;
  const nodeIndex = Number(value);
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0) return;
  const duty = reviewContext.value.pendingDuties.find(
    (item) => item.nodeIndex === nodeIndex
  );
  if (!duty) return;
  reviewContext.value = {
    ...reviewContext.value,
    expectedNodeIndex: duty.nodeIndex,
    requiresSelfReviewConfirmation: duty.requiresSelfReviewConfirmation === true
  };
  if (!duty.requiresSelfReviewConfirmation) {
    reviewForm.value.selfReviewReason = "";
  }
}

function submitApproveReview(): Promise<unknown> {
  return executeProjectFinancingQuotaReviewAction(
    {
      decision: "approve",
      attemptState: reviewAttemptState,
      capture: captureReviewSubmission,
      current: reviewContextIsCurrent,
      complete: (context, result) =>
        completeReview(result.workbench, context),
      fail: (context, error) => failReview(error, context),
      finish: finishReview
    },
    reviewExecutionState
  );
}

function submitReturnToPreviousReview(): Promise<unknown> {
  return executeProjectFinancingQuotaReviewAction(
    {
      decision: "return_to_previous",
      attemptState: reviewAttemptState,
      capture: captureReviewSubmission,
      current: reviewContextIsCurrent,
      complete: (context, result) =>
        completeReview(result.workbench, context),
      fail: (context, error) => failReview(error, context),
      finish: finishReview
    },
    reviewExecutionState
  );
}

function submitRejectReview(): Promise<unknown> {
  return executeProjectFinancingQuotaReviewAction(
    {
      decision: "reject",
      attemptState: reviewAttemptState,
      capture: captureReviewSubmission,
      current: reviewContextIsCurrent,
      complete: (context, result) =>
        completeReview(result.workbench, context),
      fail: (context, error) => failReview(error, context),
      finish: finishReview
    },
    reviewExecutionState
  );
}

function captureReviewSubmission(
  decision: ProjectFinancingQuotaReviewDecision
): ProjectFinancingQuotaReviewExecutionSubmission<ReviewOperationContext> | null {
  const selected = reviewContext.value;
  const confirmationPassword = reviewForm.value.confirmationPassword;
  const comment = reviewForm.value.comment.trim();
  const selfReviewReason = reviewForm.value.selfReviewReason.trim();
  if (
    selected.decision !== decision ||
    !reviewContextIsCurrent(selected)
  ) {
    reviewError.value = "审批上下文已失效，请重新打开确认窗口。";
    return null;
  }
  if (!confirmationPassword.trim()) {
    reviewError.value = "请输入当前登录密码";
    return null;
  }
  if (decision === "return_to_previous" && !comment) {
    reviewError.value = "退回上一节点时必须填写原因";
    return null;
  }
  if (Array.from(comment).length > 500) {
    reviewError.value = "审批意见不能超过 500 个字符";
    return null;
  }
  if (Array.from(selfReviewReason).length > 500) {
    reviewError.value = "本人独立复核说明不能超过 500 个字符";
    return null;
  }
  if (selected.requiresSelfReviewConfirmation && !selfReviewReason) {
    reviewError.value = "请填写财务主管本人独立复核说明";
    return null;
  }

  const context: ReviewOperationContext = {
    ...selected,
    operationId: ++reviewOperationSequence
  };
  activeReviewOperationId = context.operationId;
  reviewBusy.value = true;
  reviewAttempted.value = true;
  reviewError.value = "";
  return {
    projectId: context.projectId,
    quotaId: context.quotaId,
    confirmationPassword,
    ...(comment ? { comment } : {}),
    ...(context.requiresSelfReviewConfirmation
      ? { selfReviewReason }
      : {}),
    requiresSelfReviewConfirmation:
      context.requiresSelfReviewConfirmation,
    ...(context.expectedNodeIndex !== undefined
      ? { expectedNodeIndex: context.expectedNodeIndex }
      : {}),
    actionId: context.actionId,
    lifecycleToken: context.lifecycleToken,
    context
  };
}

function reviewOpenContextIsCurrent(
  context: ReviewContext,
  openReviewId: number
) {
  const selected = reviewContext.value;
  return Boolean(
    componentAlive &&
      props.projectId === context.projectId &&
      projectGeneration === context.projectGeneration &&
      reviewOpenSequence === openReviewId &&
      selected.projectId === context.projectId &&
      selected.quotaId === context.quotaId &&
      selected.projectGeneration === context.projectGeneration &&
      selected.actionId === context.actionId
  );
}

function reviewOpenOperationIsCurrent(
  context: ReviewContext,
  openReviewId: number
) {
  return (
    componentAlive &&
    props.projectId === context.projectId &&
    projectGeneration === context.projectGeneration &&
    reviewOpenSequence === openReviewId
  );
}

function reviewContextIsCurrent(context: ReviewContext) {
  const selected = reviewContext.value;
  return Boolean(
    componentAlive &&
      reviewArmed.value &&
      reviewVisible.value &&
      selected.projectId === context.projectId &&
      selected.quotaId === context.quotaId &&
      selected.projectGeneration === context.projectGeneration &&
      selected.actionId === context.actionId &&
      selected.lifecycleToken === context.lifecycleToken &&
      selected.decision === context.decision &&
      selected.requiresSelfReviewConfirmation ===
        context.requiresSelfReviewConfirmation &&
      selected.expectedNodeIndex === context.expectedNodeIndex &&
      props.projectId === context.projectId &&
      projectGeneration === context.projectGeneration
  );
}

function reviewOperationIsCurrent(context: ReviewOperationContext) {
  return (
    reviewContextIsCurrent(context) &&
    activeReviewOperationId === context.operationId
  );
}

function completeReview(
  nextWorkbench: ProjectFinancingQuotaWorkbenchReadModel,
  context: ReviewOperationContext
) {
  if (!reviewOperationIsCurrent(context)) return;
  const decision = context.decision;
  clearReviewSelection();
  reviewNotice.value = decision === "approve"
    ? "垫资额度审批已通过当前环节，权威台账已刷新。"
    : decision === "return_to_previous"
      ? "垫资额度审批已退回上一审批节点重审，权威台账已刷新。"
      : "垫资额度审批已驳回，权威台账已刷新。";
  emit("updated", nextWorkbench);
}

function failReview(error: unknown, context: ReviewOperationContext) {
  if (!reviewOperationIsCurrent(context)) return;
  reviewAttempted.value = reviewAttemptState.submission !== null;
  reviewError.value = errorMessage(error, "项目垫资额度审批失败");
}

function finishReview(context: ReviewOperationContext) {
  if (
    componentAlive &&
    props.projectId === context.projectId &&
    projectGeneration === context.projectGeneration &&
    activeReviewOperationId === context.operationId
  ) {
    reviewBusy.value = false;
    activeReviewOperationId = 0;
  }
}

function cancelReview() {
  if (reviewBusy.value) return;
  reviewOpenSequence += 1;
  activeReviewOperationId = 0;
  reviewExecutionState =
    createProjectFinancingQuotaReviewExecutionState<ReviewOperationContext>();
  clearReviewSelection();
}

function handleReviewVisibleChange(visible: boolean) {
  if (visible || reviewBusy.value) return;
  cancelReview();
}

function clearReviewSelection() {
  reviewVisible.value = false;
  reviewArmed.value = false;
  reviewContext.value = { ...EMPTY_REVIEW_CONTEXT };
  selectedFinancingQuotaReviewAction.value = null;
  reviewAttemptState = createProjectFinancingQuotaReviewAttemptState();
  reviewExecutionState =
    createProjectFinancingQuotaReviewExecutionState<ReviewOperationContext>();
  reviewAttempted.value = false;
  reviewBusy.value = false;
  activeReviewOperationId = 0;
  reviewForm.value = createReviewForm();
  reviewError.value = "";
}

async function openTermination(row: ProjectFinancingQuotaRowReadModel) {
  if (
    terminationOpeningQuotaId.value ||
    terminationBusy.value ||
    terminationVisible.value ||
    reviewOpeningQuotaId.value ||
    reviewBusy.value ||
    reviewVisible.value ||
    props.workbench.project.id !== props.projectId ||
    !terminateActionEnabled(row.terminateAction)
  ) {
    return;
  }

  clearTerminationSelection();
  const context: TerminationContext = {
    projectId: props.projectId,
    quotaId: row.id,
    projectGeneration,
    actionId: crypto.randomUUID(),
    lifecycleToken: row.lifecycleToken,
    netUsedAmountCents: row.netUsedAmountCents,
    availableAmountCents: row.availableAmountCents
  };
  const openTerminationId = ++terminationOpenSequence;
  terminationContext.value = context;
  terminationOpeningQuotaId.value = row.id;
  terminationLaunchError.value = "";
  terminationNotice.value = "";
  try {
    const freshCapability =
      await fetchProjectFinancingQuotaTerminationCapability(
        context.projectId,
        context.quotaId
      );
    if (!terminationOpenContextIsCurrent(context, openTerminationId)) return;
    if (
      freshCapability.projectId !== context.projectId ||
      freshCapability.quotaId !== context.quotaId ||
      freshCapability.status !== "approved" ||
      freshCapability.lifecycleToken !== context.lifecycleToken ||
      freshCapability.terminateAction.key !== "terminate_financing_quota" ||
      freshCapability.terminateAction.kind !== "danger" ||
      freshCapability.terminateAction.enabled !== true ||
      freshCapability.terminateAction.disabledReason !== null ||
      freshCapability.terminateAction.requiredAction !==
        "project.financing_quota.terminate" ||
      freshCapability.terminateAction.requiresPassword !== true
    ) {
      throw new Error("项目垫资额度终止资格已变化，请刷新台账后重试");
    }
    selectedFinancingQuotaTerminationAction.value =
      freshCapability.terminateAction;
    terminationAttemptState =
      createProjectFinancingQuotaTerminationAttemptState();
    terminationArmed.value = true;
    terminationVisible.value = true;
  } catch (error) {
    if (terminationOpenOperationIsCurrent(context, openTerminationId)) {
      terminationContext.value = { ...EMPTY_TERMINATION_CONTEXT };
      terminationLaunchError.value = errorMessage(
        error,
        "项目垫资额度终止资格校验失败"
      );
    }
  } finally {
    if (terminationOpenOperationIsCurrent(context, openTerminationId)) {
      terminationOpeningQuotaId.value = "";
    }
  }
}

function submitTermination(): Promise<unknown> {
  return executeProjectFinancingQuotaTerminationAction(
    {
      attemptState: terminationAttemptState,
      capture: captureTerminationSubmission,
      current: terminationContextIsCurrent,
      complete: (context, result) =>
        completeTermination(result.workbench, context),
      fail: (context, error) => failTermination(error, context),
      finish: finishTermination
    },
    terminationExecutionState
  );
}

function captureTerminationSubmission(): ProjectFinancingQuotaTerminationExecutionSubmission<TerminationOperationContext> | null {
  const selected = terminationContext.value;
  const reason = terminationForm.value.reason.trim();
  const confirmationPassword = terminationForm.value.confirmationPassword;
  if (!terminationContextIsCurrent(selected)) {
    terminationError.value = "终止上下文已失效，请重新打开确认窗口。";
    return null;
  }
  if (!reason) {
    terminationError.value = "请填写终止原因";
    return null;
  }
  if (Array.from(reason).length > 500) {
    terminationError.value = "终止原因不能超过 500 个字符";
    return null;
  }
  if (!confirmationPassword.trim()) {
    terminationError.value = "请输入当前登录密码";
    return null;
  }

  const context: TerminationOperationContext = {
    ...selected,
    operationId: ++terminationOperationSequence
  };
  activeTerminationOperationId = context.operationId;
  terminationBusy.value = true;
  terminationAttempted.value = true;
  terminationError.value = "";
  return {
    projectId: context.projectId,
    quotaId: context.quotaId,
    reason,
    confirmationPassword,
    actionId: context.actionId,
    lifecycleToken: context.lifecycleToken,
    context
  };
}

function terminationOpenContextIsCurrent(
  context: TerminationContext,
  openTerminationId: number
) {
  const selected = terminationContext.value;
  return Boolean(
    componentAlive &&
      props.projectId === context.projectId &&
      projectGeneration === context.projectGeneration &&
      terminationOpenSequence === openTerminationId &&
      selected.projectId === context.projectId &&
      selected.quotaId === context.quotaId &&
      selected.projectGeneration === context.projectGeneration &&
      selected.actionId === context.actionId
  );
}

function terminationOpenOperationIsCurrent(
  context: TerminationContext,
  openTerminationId: number
) {
  return (
    componentAlive &&
    props.projectId === context.projectId &&
    projectGeneration === context.projectGeneration &&
    terminationOpenSequence === openTerminationId
  );
}

function terminationContextIsCurrent(context: TerminationContext) {
  const selected = terminationContext.value;
  return Boolean(
    componentAlive &&
      terminationArmed.value &&
      terminationVisible.value &&
      selected.projectId === context.projectId &&
      selected.quotaId === context.quotaId &&
      selected.projectGeneration === context.projectGeneration &&
      selected.actionId === context.actionId &&
      selected.lifecycleToken === context.lifecycleToken &&
      props.projectId === context.projectId &&
      projectGeneration === context.projectGeneration
  );
}

function terminationOperationIsCurrent(
  context: TerminationOperationContext
) {
  return (
    terminationContextIsCurrent(context) &&
    activeTerminationOperationId === context.operationId
  );
}

function completeTermination(
  nextWorkbench: ProjectFinancingQuotaWorkbenchReadModel,
  context: TerminationOperationContext
) {
  if (!terminationOperationIsCurrent(context)) return;
  clearTerminationSelection();
  terminationNotice.value =
    "垫资额度已终止新占用，既有使用与冲正历史已保留，权威台账已刷新。";
  emit("updated", nextWorkbench);
}

function failTermination(
  error: unknown,
  context: TerminationOperationContext
) {
  if (!terminationOperationIsCurrent(context)) return;
  terminationAttempted.value = terminationAttemptState.submission !== null;
  terminationError.value = errorMessage(
    error,
    "项目垫资额度终止失败"
  );
}

function finishTermination(context: TerminationOperationContext) {
  if (
    componentAlive &&
    props.projectId === context.projectId &&
    projectGeneration === context.projectGeneration &&
    activeTerminationOperationId === context.operationId
  ) {
    terminationBusy.value = false;
    activeTerminationOperationId = 0;
  }
}

function cancelTermination() {
  if (terminationBusy.value) return;
  terminationOpenSequence += 1;
  activeTerminationOperationId = 0;
  terminationExecutionState =
    createProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext>();
  clearTerminationSelection();
}

function handleTerminationVisibleChange(visible: boolean) {
  if (visible || terminationBusy.value) return;
  cancelTermination();
}

function clearTerminationSelection() {
  terminationVisible.value = false;
  terminationArmed.value = false;
  terminationContext.value = { ...EMPTY_TERMINATION_CONTEXT };
  selectedFinancingQuotaTerminationAction.value = null;
  terminationAttemptState = createProjectFinancingQuotaTerminationAttemptState();
  terminationExecutionState =
    createProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext>();
  terminationAttempted.value = false;
  terminationBusy.value = false;
  activeTerminationOperationId = 0;
  terminationForm.value = createTerminationForm();
  terminationError.value = "";
}

function createReviewForm() {
  return {
    comment: "",
    confirmationPassword: "",
    selfReviewReason: ""
  };
}

function createTerminationForm() {
  return {
    reason: "",
    confirmationPassword: ""
  };
}

function errorMessage(error: unknown, fallback: string) {
  return formatUnknownApiError(error, fallback);
}

function formatMoney(value: string): string {
  return formatCentsDisplay(value);
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(date);
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).format(date);
}

function businessTypeLabel(value: string): string {
  const labels: Record<string, string> = {
    payment_request: "合同付款",
    project_expense_request: "项目支出",
    spot_procurement_payment: "零星采购付款",
    expense_claim: "费用报销 / 借款",
    incidental_expense: "零星费用",
    project_expense: "项目支出",
    spot_procurement: "零星采购"
  };
  return labels[value] ?? "资金使用记录";
}

function statusTheme(status: ProjectFinancingQuotaStatus, isExpired: boolean) {
  if (
    (status === "approved" && isExpired) ||
    status === "terminated" ||
    status === "rejected"
  ) {
    return "danger" as const;
  }
  if (status === "approved") return "success" as const;
  if (status === "approval_pending" || status === "draft") return "warning" as const;
  return "default" as const;
}

function openWithdrawDialog(row: ProjectFinancingQuotaRowReadModel) {
  if (draftActionBusy.value || !row.canWithdrawApproval) return;
  withdrawTarget.value = row;
  withdrawReason.value = "";
  draftDialogError.value = "";
  draftActionError.value = "";
  draftActionNotice.value = "";
  withdrawDialogVisible.value = true;
}

function closeWithdrawDialog() {
  if (draftActionBusy.value) return;
  withdrawDialogVisible.value = false;
  withdrawTarget.value = null;
  withdrawReason.value = "";
  draftDialogError.value = "";
}

async function withdrawProjectFinancingQuotaWithCapability(
  projectId: string,
  quotaId: string,
  payload: Parameters<typeof withdrawProjectFinancingQuota>[2]
) {
  const capability = await fetchProjectFinancingQuotaWorkbench(projectId);
  const operationAllowed = capability.canWithdrawAny;
  if (!operationAllowed) throw new Error("当前账号无权撤回垫资额度审批");
  return withdrawProjectFinancingQuota(projectId, quotaId, payload);
}

async function updateProjectFinancingQuotaDraftWithCapability(
  projectId: string,
  quotaId: string,
  payload: Parameters<typeof updateProjectFinancingQuotaDraft>[2]
) {
  const capability = await fetchProjectFinancingQuotaWorkbench(projectId);
  const operationAllowed = capability.canEditAnyDraft;
  if (!operationAllowed) throw new Error("当前账号无权编辑垫资额度草稿");
  return updateProjectFinancingQuotaDraft(projectId, quotaId, payload);
}

async function resubmitProjectFinancingQuotaWithCapability(
  projectId: string,
  quotaId: string,
  payload: Parameters<typeof resubmitProjectFinancingQuota>[2]
) {
  const capability = await fetchProjectFinancingQuotaWorkbench(projectId);
  const operationAllowed = capability.canResubmitAnyDraft;
  if (!operationAllowed) throw new Error("当前账号无权重新提交垫资额度草稿");
  return resubmitProjectFinancingQuota(projectId, quotaId, payload);
}

async function abandonProjectFinancingQuotaWithCapability(
  projectId: string,
  quotaId: string,
  payload: Parameters<typeof abandonProjectFinancingQuota>[2]
) {
  const capability = await fetchProjectFinancingQuotaWorkbench(projectId);
  const operationAllowed = capability.canAbandonAnyDraft;
  if (!operationAllowed) throw new Error("当前账号无权放弃垫资额度草稿");
  return abandonProjectFinancingQuota(projectId, quotaId, payload);
}

async function confirmWithdrawQuota() {
  const target = withdrawTarget.value;
  if (!target || draftActionBusy.value) return;
  draftActionBusy.value = true;
  draftDialogError.value = "";
  try {
    if (!target.canWithdrawApproval) {
      throw new Error("当前账号无权撤回该条垫资额度审批");
    }
    const reason = withdrawReason.value.trim();
    const payload = reason ? { reason } : {};
    await withdrawProjectFinancingQuotaWithCapability(
      props.projectId,
      target.id,
      payload
    );
    const nextWorkbench = await fetchProjectFinancingQuotaWorkbench(props.projectId);
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    withdrawReason.value = "";
    draftActionNotice.value = "已撤回垫资额度审批并退回草稿，可编辑后重新提交或放弃申请。";
    emit("updated", nextWorkbench);
  } catch (error) {
    draftDialogError.value = errorMessage(error, "撤回垫资额度审批失败");
  } finally {
    draftActionBusy.value = false;
  }
}

function openDraftEditDialog(row: ProjectFinancingQuotaRowReadModel) {
  if (draftActionBusy.value || !row.canEditDraft) return;
  draftEditTarget.value = row;
  draftEditForm.value = {
    amountYuan: centsTextToInputYuanText(row.amountCents),
    reason: row.reason,
    validUntil: row.validUntil ? row.validUntil.slice(0, 10) : ""
  };
  draftDialogError.value = "";
  draftActionError.value = "";
  draftActionNotice.value = "";
  draftEditDialogVisible.value = true;
}

function closeDraftEditDialog() {
  if (draftActionBusy.value) return;
  draftEditDialogVisible.value = false;
  draftEditTarget.value = null;
  draftDialogError.value = "";
}

async function submitDraftEdit(resubmit: boolean) {
  const target = draftEditTarget.value;
  if (!target || draftActionBusy.value) return;
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(draftEditForm.value.amountYuan.trim());
  } catch {
    draftDialogError.value = "请输入有效的申请额度金额";
    return;
  }
  if (BigInt(amountCents) <= 0n) {
    draftDialogError.value = "申请额度金额必须大于 0";
    return;
  }
  const reason = draftEditForm.value.reason.trim();
  if (!reason) {
    draftDialogError.value = "请填写申请事由";
    return;
  }
  const validUntil = draftEditForm.value.validUntil.trim() || null;
  draftActionBusy.value = true;
  draftDialogError.value = "";
  try {
    const draftPayload = {
      amountCents,
      reason,
      validUntil
    };
    if (resubmit) {
      if (!target.canResubmit) {
        throw new Error("当前账号无权重新提交该条垫资额度草稿");
      }
      await resubmitProjectFinancingQuotaWithCapability(
        props.projectId,
        target.id,
        draftPayload
      );
    } else {
      if (!target.canEditDraft) {
        throw new Error("当前账号无权编辑该条垫资额度草稿");
      }
      await updateProjectFinancingQuotaDraftWithCapability(
        props.projectId,
        target.id,
        draftPayload
      );
    }
    const nextWorkbench = await fetchProjectFinancingQuotaWorkbench(props.projectId);
    draftEditDialogVisible.value = false;
    draftEditTarget.value = null;
    draftActionNotice.value = resubmit
      ? "垫资额度草稿已重新提交审批，权威台账已刷新。"
      : "垫资额度草稿已保存，权威台账已刷新。";
    emit("updated", nextWorkbench);
  } catch (error) {
    draftDialogError.value = errorMessage(
      error,
      resubmit ? "重新提交垫资额度失败" : "保存垫资额度草稿失败"
    );
  } finally {
    draftActionBusy.value = false;
  }
}

function openAbandonDialog(row: ProjectFinancingQuotaRowReadModel) {
  if (draftActionBusy.value || !row.canAbandonDraft) return;
  abandonTarget.value = row;
  abandonReason.value = "";
  draftDialogError.value = "";
  draftActionError.value = "";
  draftActionNotice.value = "";
  abandonDialogVisible.value = true;
}

function closeAbandonDialog() {
  if (draftActionBusy.value) return;
  abandonDialogVisible.value = false;
  abandonTarget.value = null;
  abandonReason.value = "";
  draftDialogError.value = "";
}

async function confirmAbandonQuota() {
  const target = abandonTarget.value;
  if (!target || draftActionBusy.value) return;
  draftActionBusy.value = true;
  draftDialogError.value = "";
  try {
    if (!target.canAbandonDraft) {
      throw new Error("当前账号无权放弃该条垫资额度草稿");
    }
    const reason = abandonReason.value.trim();
    const abandonPayload = reason ? { reason } : {};
    await abandonProjectFinancingQuotaWithCapability(
      props.projectId,
      target.id,
      abandonPayload
    );
    const nextWorkbench = await fetchProjectFinancingQuotaWorkbench(props.projectId);
    abandonDialogVisible.value = false;
    abandonTarget.value = null;
    abandonReason.value = "";
    draftActionNotice.value = "垫资额度草稿已放弃，权威台账已刷新。";
    emit("updated", nextWorkbench);
  } catch (error) {
    draftDialogError.value = errorMessage(error, "放弃垫资额度草稿失败");
  } finally {
    draftActionBusy.value = false;
  }
}
</script>

<style scoped>
.financing-quota-panel {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-md-plus);
  margin-bottom: var(--jg-space-md-plus);
}

.financing-quota-card {
  min-width: 0;
}

.panel-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md-plus);
  margin-bottom: var(--jg-space-md-plus);
}

.panel-heading h2,
.panel-heading p,
.usage-description {
  margin: 0;
}

.panel-heading h2 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.panel-heading p,
.usage-description,
.reason-cell span,
.status-cell span,
.amount-breakdown span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.panel-heading p {
  margin-top: var(--jg-space-xs);
}

.panel-heading-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.request-alert {
  margin-bottom: var(--jg-space-md-plus);
}

.review-form,
.review-form label,
.review-duty-field,
.termination-form,
.termination-form label {
  display: grid;
  gap: var(--jg-space-sm);
}

.review-form,
.termination-form {
  gap: var(--jg-space-md-plus);
}

.review-form label > span,
.review-duty-field > span,
.termination-form label > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.review-form b,
.termination-form b {
  color: var(--jg-color-danger);
}

.quota-actions,
.review-actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.quota-actions {
  flex-wrap: wrap;
}

.quota-mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.quota-mobile-empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.quota-mobile-card {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}

.quota-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.quota-mobile-card__head strong {
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.quota-mobile-card__meta,
.quota-mobile-card__time {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.quota-mobile-card__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.quota-mobile-card__metrics > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.quota-mobile-card__metrics span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.quota-mobile-card__metrics strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.termination-impact {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md-plus);
  background: var(--jg-color-bg-muted);
}

.termination-impact span {
  color: var(--jg-color-text-secondary);
}

.termination-impact strong {
  color: var(--jg-color-text-primary);
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm-plus);
  margin-top: var(--jg-space-md-plus);
}

.summary-item {
  display: grid;
  gap: var(--jg-space-xs);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md-plus);
  background: var(--jg-color-bg-muted);
}

.summary-item span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.summary-item strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.reason-cell,
.status-cell,
.amount-breakdown {
  display: grid;
  gap: var(--jg-space-xs);
}

.termination-reason {
  overflow-wrap: anywhere;
}

.usage-description {
  margin-bottom: var(--jg-space-md-plus);
}

.approval-progress-dialog {
  display: grid;
  gap: var(--jg-space-md);
}

.approval-progress-dialog__summary {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.approval-progress-dialog__summary strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-subtitle);
}

.approval-progress-dialog__summary span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (max-width: 840px) {
  .summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .panel-heading {
    display: grid;
  }

  .panel-heading-actions {
    justify-content: flex-start;
  }

  .summary-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 767px) {
  .panel-heading {
    display: grid;
  }

  .panel-heading-actions {
    justify-content: flex-start;
  }

  .summary-grid {
    grid-template-columns: 1fr;
  }

  .review-duty-field :deep(.t-radio-group--filled) {
    display: flex;
    flex-wrap: wrap;
    width: 100%;
    gap: var(--jg-space-xs);
  }

  .review-duty-field :deep(.t-radio-group--filled .t-radio-group__bg-block) {
    display: none;
  }

  .review-duty-field :deep(.t-radio-group--filled .t-radio-button) {
    flex: 1 1 auto;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    white-space: normal;
    text-align: center;
  }

  .review-duty-field :deep(.t-radio-group--filled .t-radio-button::before) {
    display: none;
  }

  .review-duty-field :deep(.t-radio-group--filled .t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-surface);
    border-radius: var(--jg-radius-control);
    color: var(--jg-color-text-primary);
  }
}
</style>
