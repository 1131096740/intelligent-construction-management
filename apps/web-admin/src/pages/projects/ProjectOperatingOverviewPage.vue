<template>
  <section class="project-operating-page jg-responsive-detail">
    <header class="cockpit-header">
      <div class="cockpit-header__main">
        <div class="cockpit-header__identity">
          <h1>项目经营</h1>
          <label class="project-picker">
            <span class="sr-only">当前项目</span>
            <t-select
              v-model="selectedProjectId"
              filterable
              :disabled="loadingProjects || projectSwitching || projects.length === 0"
              :options="projectSelectOptions"
              :popup-props="projectSelectPopupProps"
              aria-label="选择当前项目"
              placeholder="选择项目"
              @change="handleProjectChange"
            />
          </label>
          <t-tag
            v-if="isSelfOperatedProject"
            size="small"
            variant="light"
            theme="primary"
          >
            我方自营总包 · {{ generalContractorCompany?.name || "总包公司" }}
          </t-tag>
          <t-tag
            v-if="integrityBadge"
            size="small"
            variant="light"
            :theme="integrityBadge.theme"
          >
            {{ integrityBadge.label }}
          </t-tag>
          <dl
            v-if="overview?.operatingProjection.asOf.businessDate"
            class="project-as-of"
          >
            <dt>基准日</dt>
            <dd>{{ overview.operatingProjection.asOf.businessDate }}</dd>
          </dl>
        </div>
        <div class="cockpit-header__actions">
          <t-button
            v-if="canManageProjects"
            theme="primary"
            size="medium"
            @click="openProjectCreateDialog"
          >
            新建项目
          </t-button>
          <JgBusinessRecordLink
            v-if="selectedProjectId && canOpenPaymentPlans"
            :to="paymentPlanEntryLocation"
            appearance="button-outline"
            size="medium"
            :label="canCreatePaymentPlan ? '发起资金计划' : '项目资金计划'"
          />
          <JgBusinessRecordLink
            v-if="selectedProjectId"
            :to="{ path: '/业主结算与收款', query: { projectId: selectedProjectId } }"
            appearance="button-outline"
            size="medium"
            label="业主结算与收款"
          />
          <t-dropdown
            v-if="headerMoreActionOptions.length"
            :options="headerMoreActionOptions"
            trigger="click"
            @click="handleHeaderMoreAction"
          >
            <t-button
              variant="outline"
              size="medium"
            >
              更多操作
            </t-button>
          </t-dropdown>
        </div>
      </div>
    </header>

    <section
      v-if="overview"
      class="cockpit-kpi-strip"
      aria-label="项目核心经营指标"
    >
      <RouterLink
        v-for="kpi in cockpitHeroKpis"
        :key="kpi.label"
        :to="kpi.to"
        class="cockpit-kpi-link"
        :aria-label="`${kpi.label} ${kpi.value}，${kpi.hint}`"
      >
        <article class="cockpit-kpi-card cockpit-kpi-card--interactive">
          <div class="cockpit-kpi-card__head">
            <span class="cockpit-kpi-card__label">{{ kpi.label }}</span>
          </div>
          <strong
            class="cockpit-kpi-card__value jg-money"
            :class="kpi.tone ? `is-${kpi.tone}` : ''"
          >{{ kpi.value }}</strong>
          <span class="cockpit-kpi-card__meta">{{ kpi.meta }}</span>
          <span
            class="cockpit-kpi-card__hint"
            :class="{ 'is-warning': Boolean(kpi.warningHint) }"
          >{{ kpi.hint }}</span>
        </article>
      </RouterLink>
    </section>

    <t-alert
      v-if="projectMessage"
      :theme="projectMessageTone === 'danger' ? 'error' : 'success'"
      :message="projectMessage"
    />

    <t-alert
      v-if="operatingProjectionExportMessage"
      theme="success"
      title="导出已完成"
      :message="operatingProjectionExportMessage"
    />

    <JgResultState
      v-if="message || (loadingOverview && !hasOverview)"
      :loading="loadingOverview && !hasOverview"
      :has-results="hasOverview"
      :error="message"
      empty-title="暂无项目经营数据"
      @retry="loadOverview"
    />

    <t-tabs
      v-if="overview || canViewExecutiveOverview || financingQuotaWorkbench || financingQuotaError || ((activeTab === 'affiliate-business' || activeTab === 'relationship-ledger') && Boolean(selectedProjectId)) || ((canReadProjectExpenseLedger || canCreateProjectExpense || canRecordUpstreamFunds || canReadCostAttribution || canRequestCostAttribution || canReviewCostAttribution) && selectedProjectId)"
      v-model="activeTab"
      scroll-position="center"
      class="project-operating-tabs"
      @change="handleOperatingTabChange"
    >
      <t-tab-panel
        value="overview"
        label="项目概览"
      >
        <div class="overview-tab-stack">
          <section
            v-if="overview && cashWaterfall.total > 0"
            class="cash-waterfall"
            aria-label="项目资金水位拆解"
          >
            <div class="cash-waterfall__head">
              <span class="cash-waterfall__title">项目资金水位拆解</span>
              <span class="cash-waterfall__meta jg-money">
                到账参考 {{ cashWaterfall.baseLabel }} · 按现金算最多可分 {{ cashWaterfall.freeLabel }}
              </span>
            </div>
            <div class="cash-waterfall__track">
              <div
                v-if="cashWaterfall.paidPctText !== '0%'"
                class="cash-waterfall__seg cash-waterfall__seg--paid cash-waterfall__seg--has-value"
                :style="{ width: `${cashWaterfall.paidPct}%` }"
              />
              <div
                v-if="cashWaterfall.lockedPctText !== '0%'"
                class="cash-waterfall__seg cash-waterfall__seg--locked cash-waterfall__seg--has-value"
                :style="{ width: `${cashWaterfall.lockedPct}%` }"
              />
              <div
                v-if="cashWaterfall.freePctText !== '0%'"
                class="cash-waterfall__seg cash-waterfall__seg--free cash-waterfall__seg--has-value"
                :style="{ width: `${cashWaterfall.freePct}%` }"
              />
            </div>
            <div class="cash-waterfall__legend">
              <span><i class="cash-waterfall__dot cash-waterfall__dot--paid" />已实付 <strong class="jg-money">{{ cashWaterfall.paidLabel }}</strong>（{{ cashWaterfall.paidPctText }}）</span>
              <span><i class="cash-waterfall__dot cash-waterfall__dot--locked" />预留与争议锁定 <strong class="jg-money">{{ cashWaterfall.lockedLabel }}</strong>（{{ cashWaterfall.lockedPctText }}）</span>
              <span><i class="cash-waterfall__dot cash-waterfall__dot--free" />按现金算最多可分 <strong class="jg-money">{{ cashWaterfall.freeLabel }}</strong>（{{ cashWaterfall.freePctText }}）</span>
            </div>
            <p
              v-if="!cashWaterfall.reconciled && cashWaterfall.reconcileWarning"
              class="cash-waterfall__warning"
              role="status"
            >
              {{ cashWaterfall.reconcileWarning }}
            </p>
          </section>

          <div
            v-if="overview && totalZeroDetailMetricCount > 0"
            class="operating-zero-toggle-bar"
          >
            <span class="operating-zero-toggle-bar__text">
              {{
                showZeroMetrics
                  ? `已展开全部细分经营明细（含 ${totalZeroDetailMetricCount} 项 0 元项）。`
                  : visibleNonZeroDetailMetricCount === 0
                    ? `当前全部细分经营明细均为 ¥0.00，已默认收起 ${totalZeroDetailMetricCount} 项以聚焦顶部核心指标。`
                    : `已默认收起 ${totalZeroDetailMetricCount} 项 0 元明细，方便聚焦有发生额的项目数据。`
              }}
            </span>
            <t-button
              variant="outline"
              size="small"
              data-testid="toggle-zero-operating-metrics"
              @click="showZeroMetrics = !showZeroMetrics"
            >
              {{ showZeroMetrics ? "收起 0 元明细" : `展开 0 元明细（${totalZeroDetailMetricCount} 项）` }}
            </t-button>
          </div>

          <div
            v-if="overview"
            class="overview-grid overview-metrics"
          >
            <section class="panel">
              <h2>现金口径 <JgBusinessHelp term="经营净现金流" /></h2>
              <dl v-if="filteredCashItems.visibleItems.length">
                <div
                  v-for="item in filteredCashItems.visibleItems"
                  :key="item.label"
                >
                  <dt>
                    {{ item.label }}
                    <JgBusinessHelp
                      v-if="glossaryTermForOperatingLabel(item.label)"
                      :term="glossaryTermForOperatingLabel(item.label)"
                    />
                  </dt>
                  <dd class="jg-money">
                    {{ item.value }}
                  </dd>
                </div>
              </dl>
              <p
                v-else-if="filteredCashItems.hiddenZeroCount > 0"
                class="overview-metrics__zero-note"
              >
                本区块 {{ filteredCashItems.hiddenZeroCount }} 项明细当前均为 ¥0.00
              </p>
            </section>

            <section class="panel">
              <h2>经营口径 <JgBusinessHelp term="含税合同额" /></h2>
              <dl v-if="filteredBusinessItems.visibleItems.length">
                <div
                  v-for="item in filteredBusinessItems.visibleItems"
                  :key="item.label"
                >
                  <dt>
                    {{ item.label }}
                    <JgBusinessHelp
                      v-if="glossaryTermForOperatingLabel(item.label)"
                      :term="glossaryTermForOperatingLabel(item.label)"
                    />
                  </dt>
                  <dd class="jg-money">
                    {{ item.value }}
                  </dd>
                </div>
              </dl>
              <p
                v-else-if="filteredBusinessItems.hiddenZeroCount > 0"
                class="overview-metrics__zero-note"
              >
                本区块 {{ filteredBusinessItems.hiddenZeroCount }} 项明细当前均为 ¥0.00
              </p>
              <t-button
                v-if="overview?.constructionEnterprisePaid && !isSelfOperatedProject"
                variant="text"
                theme="primary"
                size="medium"
                @click="constructionPaidVisible = true"
              >
                查看施工企业已付明细
              </t-button>
            </section>
          </div>

          <ProjectExecutiveSummaryPanel
            v-if="canViewExecutiveOverview"
            :executive-overview="executiveOverview"
            :summary-items="executiveSummaryItems"
            :loading="loadingExecutiveOverview"
            :error="executiveMessage"
            :project-switching="projectSwitching"
            :can-open-finance-reports="canOpenFinanceReports"
            @select-project="selectExecutiveProject"
          />

          <template v-if="overview">
            <div class="summary-strip">
              <div
                v-for="item in summaryItems"
                :key="item.label"
                class="summary-item"
              >
                <span>
                  {{ item.label }}
                  <JgBusinessHelp
                    v-if="glossaryTermForOperatingLabel(item.label)"
                    :term="glossaryTermForOperatingLabel(item.label)"
                  />
                </span>
                <strong class="jg-money">{{ item.value }}</strong>
              </div>
            </div>

            <section class="panel project-entry-panel">
              <div class="panel-head">
                <h2>项目业务入口</h2>
                <p>从当前项目进入合同、结算、付款、资料、审批和审计</p>
              </div>
              <div class="project-entry-grid">
                <t-button
                  v-if="canOpenOwnerSettlement && selectedProjectId"
                  variant="outline"
                  class="project-entry"
                  @click="openOwnerSettlement"
                >
                  <span class="project-entry__content">
                    <span class="project-entry__title">登记业主结算</span>
                    <small>按业主确认的实际资料登记，可冲减原结算</small>
                  </span>
                </t-button>
                <t-button
                  v-if="canWriteCurrentProjectUpstreamFunds && selectedProjectId"
                  variant="outline"
                  class="project-entry"
                  @click="openOwnerPayment"
                >
                  <span class="project-entry__content">
                    <span class="project-entry__title">{{ isSelfOperatedProject ? "登记业主直接收款" : "登记业主付款" }}</span>
                    <small>{{
                      isSelfOperatedProject
                        ? "业主直接付款到我方总包对公账户，核实到账后密码确认一步入账并联动资金账户"
                        : "按实际到账登记，未结算先收款可记为预付款"
                    }}</small>
                  </span>
                </t-button>
                <t-button
                  v-if="canRecordConstructionPayments && selectedProjectId && !isSelfOperatedProject"
                  variant="outline"
                  class="project-entry"
                  @click="constructionPaymentVisible = true"
                >
                  <span class="project-entry__content">
                    <span class="project-entry__title">登记施工企业付款</span>
                    <small>{{
                      canRecordUpwardRemittance
                        ? "按真实凭据登记付下游或转我方；转我方须核实到账并一步确认联动公司资金账户"
                        : "按真实凭据登记施工企业付下游；先有对应结算，真实超付如实提示"
                    }}</small>
                  </span>
                </t-button>
                <t-button
                  v-if="canRecordConstructionDeductions && selectedProjectId && !isSelfOperatedProject"
                  variant="outline"
                  class="project-entry"
                  @click="constructionDeductionVisible = true"
                >
                  <span class="project-entry__content">
                    <span class="project-entry__title">登记施工企业扣费</span>
                    <small>费用名称 + 实际金额简单登记，已有依据可附；确认后只减少施工企业持有资金</small>
                  </span>
                </t-button>
                <t-button
                  v-for="entry in projectBusinessEntries"
                  :key="entry.label"
                  variant="outline"
                  class="project-entry"
                  @click="go(entry.path)"
                >
                  <span class="project-entry__content">
                    <span class="project-entry__title">
                      {{ entry.label }}
                      <strong v-if="entry.count !== undefined">{{ entry.count }}</strong>
                    </span>
                    <small>{{ entry.description }}</small>
                  </span>
                </t-button>
              </div>
            </section>

            <div class="overview-grid projection-grid">
              <OperatingMetricPanel
                title="项目应收应付"
                :items="receivablePayableItems"
                :show-zero-items="showZeroMetrics"
              />

              <OperatingMetricPanel
                title="各主体项目资金"
                :items="subjectFundsItems"
                :show-zero-items="showZeroMetrics"
              />

              <OperatingMetricPanel
                title="四层盈亏与可分配上限"
                :items="profitAndLossItems"
                :show-zero-items="showZeroMetrics"
              />

              <OperatingMetricPanel
                title="历史接管与证据完整性"
                :items="evidenceItems"
                :show-zero-items="showZeroMetrics"
              />
            </div>

            <ProjectContractDrilldownTable
              :rows="overview.contractDrilldown ?? []"
              :project-id="selectedProjectId"
              :is-self-operated="isSelfOperatedProject"
            >
              <template #actions="{ row }">
                <div class="drilldown-actions">
                  <JgBusinessRecordLink
                    v-if="row.detailPath"
                    :to="row.detailPath"
                    label="合同详情"
                    :new-tab="true"
                  />
                  <JgBusinessRecordLink
                    :new-tab="true"
                    :to="{ path: '/结算台账', query: { projectId: selectedProjectId } }"
                    label="结算台账"
                  />
                </div>
              </template>
            </ProjectContractDrilldownTable>

            <section class="gap-panel overview-gap-panel">
              <h2>数据缺口</h2>
              <p v-if="overview.dataGaps.length === 0">
                当前项目暂未发现待补齐的数据。
              </p>
              <ul v-else>
                <li
                  v-for="gap in overview.dataGaps"
                  :key="gap"
                >
                  {{ gap }}
                </li>
              </ul>
            </section>
          </template>
        </div>
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId"
        value="contracts"
        label="合同与业主主合同"
      >
        <ProjectContractsTabPanel
          v-if="visitedTabs.has('contracts')"
          :project-id="selectedProjectId"
          :quick-action="routeContractsQuickAction"
          :is-self-operated="isSelfOperatedProject"
          @changed="loadOverview"
        />
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId"
        value="personnel"
        label="项目人员"
      >
        <ProjectPersonnelPanel
          v-if="visitedTabs.has('personnel')"
          :project-id="selectedProjectId"
        />
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId"
        value="close-profit"
        label="项目收口与盈亏"
      >
        <ProjectCloseProfitPanel
          v-if="visitedTabs.has('close-profit')"
          :project-id="selectedProjectId"
          :workbench="closeProfitWorkbench"
          :loading="closeProfitLoading"
          :error="closeProfitError"
          @updated="handleCloseProfitUpdated"
        />
      </t-tab-panel>

      <t-tab-panel
        v-if="canRecordUpstreamFunds || financingQuotaWorkbench || financingQuotaError || ((canReadProjectExpenseLedger || canCreateProjectExpense || canReadCostAttribution || canRequestCostAttribution || canReviewCostAttribution) && (overview || selectedProjectId))"
        value="operations"
        label="资金办理"
      >
        <ProjectUpstreamAndExpenseTab
          v-if="overview || selectedProjectId"
          ref="operationsTabRef"
          :project-id="selectedProjectId"
          :owner-id="auth.user?.id ?? 'guest'"
          :is-self-operated="isSelfOperatedProject"
          :general-contractor-company-name="generalContractorCompany?.name ?? ''"
          :can-record-upstream-funds="canRecordUpstreamFunds"
          :can-write-upstream-funds="canWriteCurrentProjectUpstreamFunds"
          :is-accountant-readonly="isAccountantReadonly"
          :can-read-project-expense-ledger="canReadProjectExpenseLedger"
          :can-create-project-expense="canCreateProjectExpense"
          :receipt-submitting="receiptSubmitting"
          :pending-receipt-attempt="Boolean(pendingReceiptAttempt)"
          :direct-upstream-receipt="directUpstreamReceipt"
          :receipt-entry-definition="effectiveReceiptEntryDefinition"
          :receipt-entry-definition-error="receiptEntryDefinitionError"
          :receipt-entry-payload="receiptEntryPayload"
          :receipt-entry-errors="receiptEntryErrors"
          :receipt-entry-options-by-field="receiptEntryOptionsByField"
          :receipt-form="receiptForm"
          :receipt-voucher-files="receiptVoucherFiles"
          :upward-remittance-loading="upwardRemittanceLinkage.loading.value"
          :upward-remittance-error="upwardRemittanceLinkage.loadError.value"
          :upward-remittance-context="upwardRemittanceLinkage.companyContext.value"
          :upward-remittance-opening-options="upwardRemittanceLinkage.openingPolicy.openingTreatmentOptions.value"
          :upward-remittance-post-opening-disabled-reason="upwardRemittanceLinkage.openingPolicy.postOpeningDisabledReason.value"
          :upward-remittance-included-disabled-reason="upwardRemittanceLinkage.openingPolicy.includedInOpeningDisabledReason.value"
          :upward-remittance-same-day-reminder="upwardRemittanceLinkage.openingPolicy.sameDayReminder.value"
          :upward-remittance-date-policy-error="upwardRemittanceLinkage.openingPolicy.datePolicyError.value"
          :upward-remittance-blocked="!upwardRemittanceLinkage.canSubmit.value && Boolean(receiptForm.companyEntityId)"
          :receipt-opening-required-error="receiptOpeningRequiredError"
          :participating-company-error="participatingCompanyError"
          :upstream-fund-reference-options-error="upstreamFundReferenceOptionsError"
          :upstream-fund-facts-error="upstreamFundFactsError"
          :receipt-message="receiptMessage"
          :receipt-message-tone="receiptMessageTone"
          :upstream-fund-rows="upstreamFundRows"
          :upstream-fund-facts-next-cursor="upstreamFundFactsNextCursor"
          :upstream-fund-facts-loading-more="upstreamFundFactsLoadingMore"
          :upstream-fund-confirmation-busy="upstreamFundConfirmationBusy"
          :can-confirm-upstream-fund-fact="canConfirmUpstreamFundFact"
          :expense-message="expenseMessage"
          :expense-message-tone="expenseMessageTone"
          :expense-ledger-view="expenseLedgerView"
          :expense-ledger-loading="expenseLedgerLoading"
          :formal-view-count="projectExpenseViewCount('formal_ledger')"
          :ended-view-count="projectExpenseViewCount('ended')"
          :project-expense-summary-items="projectExpenseSummaryItems"
          :project-expense-rows="projectExpenseRows"
          :project-expense-pagination="projectExpensePagination"
          :selected-expense-row="selectedExpenseRow"
          :expense-action-form="expenseActionForm"
          :expense-action-busy="expenseActionBusy"
          :expense-action-message="expenseActionMessage"
          :expense-action-message-tone="expenseActionMessageTone"
          :can-record-purchase-execution="canRecordPurchaseExecution"
          :expense-status-label="expenseStatusLabel"
          @submit-receipt="submitReceipt"
          @update:receipt-entry-payload="receiptEntryPayload = $event"
          @update:receipt-bank-observation-reference="receiptForm.bankObservationReference = $event"
          @update:receipt-evidence-reference="receiptForm.evidenceReference = $event"
          @update:receipt-fund-opening-treatment="receiptForm.fundOpeningTreatment = $event"
          @update:receipt-voucher-files="handleReceiptVoucherFilesChange"
          @open-upstream-fund-confirmation="openUpstreamFundConfirmation"
          @load-more-upstream-fund-facts="loadMoreUpstreamFundFacts"
          @update:expense-ledger-view="handleExpenseLedgerViewUpdate"
          @change-expense-ledger-page="changeExpenseLedgerPage"
          @select-expense-row="selectExpenseRow"
          @clear-selected-expense-row="clearSelectedExpenseRow"
          @update:purchase-executed-at="expenseActionForm.purchaseExecutedAt = $event"
          @update:purchase-execution-note="expenseActionForm.purchaseExecutionNote = $event"
          @open-expense-approval-detail="openExpenseApprovalDetail"
          @open-purchase-execution-confirm="openPurchaseExecutionConfirm"
          @download-expense-attachment="downloadExpenseAttachment"
          @download-expense-approval-pdf="downloadExpenseApprovalPdf"
        >
          <template #financing-quota>
            <ProjectFinancingQuotaPanel
              v-if="financingQuotaWorkbench"
              :project-id="selectedProjectId"
              :workbench="financingQuotaWorkbench"
              @updated="handleFinancingQuotaUpdated"
            />
            <t-alert
              v-else-if="financingQuotaError"
              theme="error"
              title="项目垫资额度读取失败"
              :message="financingQuotaError"
            />
          </template>

          <template #cost-attribution>
            <ProjectPublicCashCostAttributionPanel
              v-if="canReadCostAttribution || canRequestCostAttribution || canReviewCostAttribution"
              :project-id="selectedProjectId"
              :cost-attribution="costAttribution"
              :needs-review="Boolean(overview?.operatingProjection.costAttribution?.needsReview)"
              :error="costAttributionError"
            >
              <template #candidate-actions="{ candidate }">
                <t-button
                  v-if="!candidate.activeConfirmationId && canRequestCostAttribution"
                  variant="text"
                  theme="primary"
                  size="small"
                  @click="openCostAttributionDialog(candidate)"
                >
                  发起归属
                </t-button>
                <template v-else-if="candidate.activeStatus === 'pending_review' && canReviewCostAttribution">
                  <t-button
                    v-if="!candidate.cashEvidenceChanged"
                    variant="text"
                    theme="primary"
                    size="small"
                    @click="openCostAttributionReview(
                      (costAttribution?.confirmations ?? []).find((row) => row.id === candidate.activeConfirmationId)!,
                      'confirm'
                    )"
                  >
                    确认归属
                  </t-button>
                  <t-button
                    variant="text"
                    theme="danger"
                    size="small"
                    @click="openCostAttributionReview(
                      (costAttribution?.confirmations ?? []).find((row) => row.id === candidate.activeConfirmationId)!,
                      'return'
                    )"
                  >
                    退回
                  </t-button>
                </template>
                <span v-else>—</span>
              </template>

              <template #confirmation-status-actions="{ row }">
                <t-button
                  v-if="row.expenseCashCostLinkId && row.status === 'pending_review' && canReviewCostAttribution &&
                    !costAttribution?.candidates.some(candidate => candidate.activeConfirmationId === row.id)"
                  variant="text"
                  theme="danger"
                  size="small"
                  @click="openCostAttributionReview(row, 'return')"
                >
                  退回
                </t-button>
              </template>
            </ProjectPublicCashCostAttributionPanel>
          </template>

          <template #receipt-confirm>
            <div
              v-if="canWriteCurrentProjectUpstreamFunds && receiptEntryDefinition && (directUpstreamReceipt || pendingReceiptAttempt)"
              class="receipt-form__confirm"
            >
              <t-alert
                v-if="pendingReceiptAttempt"
                theme="warning"
                title="正在核对上次到账登记"
                message="重试会提交上次登记的原日期、金额及依据。"
              />
              <label class="receipt-form__password">
                <span>本人当前登录密码（绝不缓存在本地）</span>
                <t-input
                  v-model="upstreamReceiptPassword"
                  type="password"
                  aria-label="本人当前登录密码"
                  autocomplete="current-password"
                  :disabled="receiptSubmitting"
                />
              </label>
            </div>
          </template>

          <template #expense-header-actions>
            <t-button
              v-if="expenseFormDirty"
              variant="outline"
              theme="danger"
              size="medium"
              :disabled="expenseSubmitting"
              @click="discardExpenseFilling"
            >
              放弃填写
            </t-button>
            <t-button
              theme="primary"
              size="medium"
              :loading="expenseSubmitting"
              :disabled="expenseSubmitting"
              @click="openExpenseSubmitConfirm"
            >
              {{ expenseSubmitting ? "提交中" : "发起支出" }}
            </t-button>
          </template>

          <template #expense-create-form>
            <form
              v-if="canCreateProjectExpense"
              class="receipt-form expense-create-grid"
              @submit.prevent="openExpenseSubmitConfirm"
            >
              <div class="field-item">
                <span class="jg-field-label">支出单号</span>
                <t-input
                  v-model.trim="expenseForm.code"
                  placeholder="请输入支出单号"
                />
              </div>
              <div class="field-item">
                <span class="jg-field-label">一级类型</span>
                <t-select
                  v-model="expenseForm.expenseType"
                  :options="visibleExpenseTypeOptions"
                  @change="syncExpenseSubtype"
                />
              </div>
              <div class="field-item">
                <span class="jg-field-label">明细类型</span>
                <t-select
                  v-model="expenseForm.expenseSubtype"
                  :options="currentExpenseSubtypeOptions"
                />
              </div>
              <div class="field-item">
                <span class="jg-field-label">{{ expenseForm.expenseType === "spot_purchase" ? "采购事项" : "付款主体" }}</span>
                <t-input v-model.trim="expenseForm.paymentSubject" />
              </div>
              <div class="field-item">
                <span class="jg-field-label">{{ expenseForm.expenseType === "spot_purchase" ? "预算金额(元)" : "申请金额(元)" }}</span>
                <JgMoneyInput
                  v-model="expenseForm.amountYuan"
                  unit="yuan"
                  required
                  placeholder="0.00"
                />
              </div>
              <div class="field-item">
                <span class="jg-field-label">付款方式</span>
                <t-select
                  v-model="expenseForm.paymentMethod"
                  :options="expensePaymentMethodOptions"
                />
              </div>
              <div class="field-item">
                <span class="jg-field-label">{{ expenseForm.expenseType === "spot_purchase" ? "供应商" : "对方名称" }}</span>
                <t-input v-model.trim="expenseForm.counterpartyName" />
              </div>
              <div class="field-item">
                <span class="jg-field-label">对方户名</span>
                <t-input v-model.trim="expenseForm.counterpartyAccountName" />
              </div>
              <div class="field-item">
                <span class="jg-field-label">开户银行</span>
                <t-input v-model.trim="expenseForm.counterpartyBankName" />
              </div>
              <div class="field-item">
                <span class="jg-field-label">银行账号</span>
                <t-input v-model.trim="expenseForm.counterpartyBankAccount" />
              </div>
              <div class="field-item receipt-description">
                <span class="jg-field-label">附件/发票</span>
                <DurableFilePicker
                  ref="expenseAttachmentPickerRef"
                  :model-value="expenseAttachmentFiles"
                  :owner="auth.user?.id ?? 'guest'"
                  :scope="selectedProjectId ? `project-operating:${selectedProjectId}:expense-attachment` : ''"
                  accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                  :limit-bytes="PRIVATE_FILE_UPLOAD_MAX_BYTES"
                  :disabled="expenseSubmitting"
                  :run-mutation="runPickerMutation"
                  @update:model-value="handleExpenseAttachmentFilesChange"
                />
              </div>
              <div class="field-item receipt-description">
                <span class="jg-field-label">{{ expenseForm.expenseType === "spot_purchase" ? "采购用途" : "付款事由" }}</span>
                <t-input v-model.trim="expenseForm.reason" />
              </div>
            </form>
          </template>
        </ProjectUpstreamAndExpenseTab>
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId && !isSelfOperatedProject"
        value="affiliate-business"
        label="施工企业业务接管"
      >
        <template v-if="visitedTabs.has('affiliate-business')">
          <AffiliateCompanyContractPanel :project-id="selectedProjectId" />
          <AffiliateBusinessLedgerPanel
            :project-id="selectedProjectId"
            :initial-payment-request-id="routeAffiliatePaymentRequestId"
          />
        </template>
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId"
        value="relationship-ledger"
        label="签约关系对账"
      >
        <ContractRelationshipLedger
          v-if="visitedTabs.has('relationship-ledger')"
          :project-id="selectedProjectId"
          :is-self-operated="isSelfOperatedProject"
        />
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId"
        value="settings"
        label="项目设置"
      >
        <ProjectOperatingProfilePanel
          v-if="visitedTabs.has('settings')"
          :project-id="selectedProjectId"
        />
      </t-tab-panel>
    </t-tabs>

    <t-dialog
      attach="body"
      v-if="canManageProjects"
      v-model:visible="projectCreateDialogVisible"
      header="新建项目"
      width="min(640px, 94vw)"
      placement="center"
      :footer="false"
      :close-btn="!projectSubmitting"
      :close-on-esc-keydown="!projectSubmitting"
      :close-on-overlay-click="false"
      destroy-on-close
    >
      <ProjectCreateForm
        :key="projectCreateRevision"
        :saving="projectSubmitting"
        :show-cancel="true"
        @save="submitProject"
        @cancel="projectCreateDialogVisible = false"
      />
    </t-dialog>

    <t-dialog
      attach="body"
      v-if="canManageProjects && selectedProjectId"
      v-model:visible="projectRenameDialogVisible"
      header="项目改名"
      width="min(640px, 94vw)"
      placement="center"
      :footer="false"
      :close-btn="!projectUpdating"
      :close-on-esc-keydown="!projectUpdating"
      :close-on-overlay-click="false"
      destroy-on-close
    >
      <ProjectRenameForm
        :key="selectedProjectId"
        :project-id="selectedProjectId"
        :name="selectedProjectName"
        :code="projects.find((project) => project.id === selectedProjectId)?.code ?? ''"
        :saving="projectUpdating"
        :show-cancel="true"
        @save="submitProjectName"
        @cancel="projectRenameDialogVisible = false"
      />
    </t-dialog>

    <t-dialog
      attach="body"
      v-if="canManageProjects"
      v-model:visible="projectLifecycleDialogVisible"
      header="项目停用与恢复"
      width="min(640px, 94vw)"
      placement="center"
      destroy-on-close
    >
      <ProjectLifecyclePanel
        :before-change="prepareProjectStatusChange"
        @saved="refreshProjectStatus"
      />
      <template #footer>
        <t-button
          variant="outline"
          @click="projectLifecycleDialogVisible = false"
        >
          取消
        </t-button>
      </template>
    </t-dialog>

    <t-dialog
      attach="body"
      v-if="canExportOperatingProjection && selectedProjectId"
      v-model:visible="operatingExportDialogVisible"
      header="经营汇总明细导出"
      width="min(640px, 94vw)"
      placement="center"
      :confirm-btn="{ content: '导出明细', disabled: operatingProjectionExportBusy }"
      @confirm="openOperatingProjectionExport"
    >
      <div class="operating-projection-export-panel">
        <p class="dialog-hint">
          按当前项目和当前可见经营记录生成财务明细 CSV，导出前将核验当前登录密码。
        </p>
        <div class="operating-projection-export-actions">
          <div class="field-item">
            <span class="jg-field-label">导出报表类型</span>
            <t-select
              v-model="operatingProjectionExportKind"
              aria-label="经营汇总导出类型"
              :options="visibleOperatingProjectionExportOptions"
              :disabled="operatingProjectionExportBusy"
            />
          </div>
          <div class="field-item">
            <span class="jg-field-label">业务期间起日（可选）</span>
            <t-date-picker
              v-model="operatingExportFrom"
              clearable
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              aria-label="业务期间起日"
              placeholder="业务期间起日（可选）"
              :disabled="operatingProjectionExportBusy"
            />
          </div>
          <div class="field-item">
            <span class="jg-field-label">业务期间止日（可选）</span>
            <t-date-picker
              v-model="operatingExportTo"
              clearable
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              aria-label="业务期间止日"
              placeholder="业务期间止日（可选）"
              :disabled="operatingProjectionExportBusy"
            />
          </div>
          <div class="field-item">
            <span class="jg-field-label">导出业务状态</span>
            <t-select
              v-model="operatingExportStatus"
              clearable
              aria-label="导出业务状态"
              placeholder="全部业务状态"
              :options="operatingExportStatusOptions"
              :disabled="operatingProjectionExportBusy"
            />
          </div>
        </div>
      </div>
    </t-dialog>

    <SensitiveActionDialog
      v-if="overview?.canExportOperatingProjection"
      v-model="operatingProjectionExportVisible"
      title="确认导出经营汇总明细"
      description="导出文件包含当前项目的财务经营明细。请输入当前登录密码确认本人操作。"
      :facts="operatingExportConfirmFacts"
      confirm-text="确认并导出"
      confirm-theme="primary"
      :require-password="true"
      :loading="operatingProjectionExportBusy"
      :error="operatingProjectionExportError"
      @confirm="submitOperatingProjectionExport"
      @cancel="closeOperatingProjectionExport"
    />

    <t-dialog
      attach="body"
      v-model:visible="ownerSettlementVisible"
      header="登记业主结算"
      width="540px"
      :confirm-btn="{ content: pendingOwnerSettlement ? '重试原登记' : '下一步：密码确认', loading: ownerSettlementSubmitting }"
      @confirm="openOwnerSettlementConfirm"
    >
      <form
        class="receipt-form"
        @submit.prevent="openOwnerSettlementConfirm"
      >
        <div class="field-item">
          <span class="jg-field-label">业主名称</span>
          <t-input
            v-model="ownerSettlementForm.ownerName"
            maxlength="200"
            :disabled="ownerSettlementFormLocked"
          />
        </div>
        <div class="field-item">
          <span class="jg-field-label">结算日期</span>
          <t-date-picker
            v-model="ownerSettlementForm.settledAt"
            value-type="YYYY-MM-DD"
            format="YYYY-MM-DD"
            :disabled="ownerSettlementFormLocked"
          />
        </div>
        <div class="field-item">
          <span class="jg-field-label">结算金额（元，负数冲减）</span>
          <JgMoneyInput
            v-model="ownerSettlementForm.amountYuan"
            unit="yuan"
            :max-decimals="4"
            :signed="true"
            :disabled="ownerSettlementFormLocked"
          />
        </div>
        <div class="field-item">
          <span class="jg-field-label">业主结算凭证</span>
          <DurableFilePicker
            ref="ownerSettlementPickerRef"
            :model-value="ownerSettlementVoucherFiles"
            :owner="auth.user?.id ?? 'guest'"
            :scope="ownerSettlementProject ? `project-operating:${ownerSettlementProject}:owner-settlement` : ''"
            accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
            :limit-bytes="PRIVATE_FILE_UPLOAD_MAX_BYTES"
            :disabled="ownerSettlementFormLocked"
            :run-mutation="runPickerMutation"
            @update:model-value="handleOwnerSettlementVoucherFilesChange"
          />
        </div>
      </form>
      <t-alert
        v-if="ownerSettlementError"
        theme="warning"
        :message="ownerSettlementError"
      />
    </t-dialog>

    <SensitiveActionDialog
      v-model="ownerSettlementConfirmVisible"
      title="确认登记业主结算"
      description="业主结算将直接计入项目经营收入与业主应收账款，请输入当前登录密码确认本人操作。"
      :facts="ownerSettlementConfirmFacts"
      confirm-text="确认登记结算"
      confirm-theme="primary"
      :require-password="true"
      :loading="ownerSettlementSubmitting"
      :error="ownerSettlementConfirmError"
      @confirm="confirmOwnerSettlement"
      @cancel="ownerSettlementConfirmError = ''"
    />

    <SensitiveActionDialog
      v-model="upstreamFundConfirmationVisible"
      title="确认上游资金事实"
      :description="upstreamFundConfirmationDescription"
      :facts="upstreamFundConfirmFacts"
      confirm-text="确认并冻结签名"
      confirm-theme="primary"
      :require-password="true"
      :loading="upstreamFundConfirmationBusy"
      :error="upstreamFundConfirmationError"
      @confirm="submitUpstreamFundConfirmation"
      @cancel="closeUpstreamFundConfirmation"
    />

    <ConstructionEnterprisePaymentDialog
      v-if="selectedProjectId && !isSelfOperatedProject"
      v-model="constructionPaymentVisible"
      :project-id="selectedProjectId"
      @saved="loadOverview"
    />

    <ConstructionEnterprisePaidDrawer
      v-if="selectedProjectId && !isSelfOperatedProject"
      v-model="constructionPaidVisible"
      :project-id="selectedProjectId"
      :can-confirm="canConfirmConstructionPayment"
      @saved="loadOverview"
    />

    <ConstructionEnterpriseDeductionDrawer
      v-if="selectedProjectId && !isSelfOperatedProject"
      v-model="constructionDeductionVisible"
      :project-id="selectedProjectId"
      :can-confirm-written="canConfirmConstructionDeductionWritten"
      :can-confirm-oral="canConfirmConstructionDeductionOral"
      @saved="loadOverview"
    />

    <SensitiveActionDialog
      v-model="expenseSubmitDialogVisible"
      title="确认发起项目支出审批"
      description="项目支出提交后将直接进入审批流程并占用项目可用资金，不会产生可删除的草稿。请核对以下支出要素后确认提交。"
      :facts="expenseSubmitConfirmFacts"
      confirm-text="确认发起支出"
      confirm-theme="primary"
      :loading="expenseSubmitting"
      :error="expenseSubmitDialogError"
      @confirm="submitProjectExpense"
      @cancel="expenseSubmitDialogError = ''"
    />

    <SensitiveActionDialog
      v-model="purchaseExecutionConfirmVisible"
      title="确认登记采购执行"
      description="采购执行确认后将记录该零星采购的实际执行状态，请输入当前登录密码确认本人操作。"
      :facts="purchaseExecutionConfirmFacts"
      confirm-text="确认登记执行"
      confirm-theme="primary"
      :require-password="true"
      :loading="expenseActionBusy === 'purchase-execution'"
      :error="purchaseExecutionConfirmError"
      @confirm="confirmExpensePurchaseExecution"
      @cancel="purchaseExecutionConfirmError = ''"
    />

    <SensitiveActionDialog
      v-model="expenseLeaveDialogVisible"
      title="放弃未提交的项目支出填写？"
      description="当前内容仅保存在本页。继续后会清空未提交的表单，不会创建、删除或修改任何系统业务记录。"
      confirm-text="确认放弃填写"
      confirm-theme="danger"
      @confirm="resolveExpenseLeave(true)"
      @cancel="resolveExpenseLeave(false)"
    />
  </section>

  <t-dialog
    attach="body"
    v-model:visible="costAttributionDialogVisible"
    :header="costAttributionReview ? '确认公共现金成本归属' : '发起公共现金成本归属'"
    :confirm-btn="{ content: costAttributionReview ? '提交复核' : '发起确认', loading: costAttributionBusy }"
    width="520px"
    @confirm="costAttributionReview ? submitCostAttributionReview() : submitCostAttribution()"
  >
    <div class="cost-attribution-dialog">
      <template v-if="costAttributionReview">
        <dl class="cost-attribution-facts">
          <div>
            <dt>承担公司</dt>
            <dd>{{ costAttributionReview.companyName }}</dd>
          </div>
          <div v-if="costAttributionReview.attributedAmountCents">
            <dt>确认范围</dt>
            <dd class="jg-money">
              {{ formatCents(costAttributionReview.attributedAmountCents) }}
            </dd>
          </div>
          <div>
            <dt>操作</dt>
            <dd>{{ costAttributionReviewDecision === 'confirm' ? '确认归属' : '退回' }}</dd>
          </div>
        </dl>
        <div class="field-item">
          <span class="jg-field-label">原因</span>
          <t-textarea
            v-model="costAttributionReviewReason"
            placeholder="请填写复核说明或退回原因"
          />
        </div>
        <div
          v-if="costAttributionReview.requestedByUserId === auth.user?.id"
          class="field-item"
        >
          <span class="jg-field-label">本人密码</span>
          <t-input
            v-model="costAttributionReviewPassword"
            type="password"
            autocomplete="current-password"
            placeholder="本人发起后自审须输入当前登录密码"
          />
        </div>
      </template>
      <template v-else>
        <p
          v-if="costAttributionCandidate?.expenseCashCostLinkId"
          class="dialog-hint"
        >
          原费用 {{ costAttributionCandidate.sourceBusinessCode }} · 本次可归属 {{ formatCents(costAttributionCandidate.amountCents) }}
        </p>
        <div class="field-item">
          <span class="jg-field-label">成本承担公司</span>
          <t-select v-model="costAttributionCompanyId">
            <t-option
              v-for="company in participatingCompanyOptions"
              :key="company.id"
              :label="company.name"
              :value="company.id"
            />
          </t-select>
        </div>
        <div class="field-item">
          <span class="jg-field-label">归属确认原因</span>
          <t-textarea
            v-model="costAttributionReason"
            placeholder="说明成本归属该承担公司的依据"
          />
        </div>
      </template>
      <t-alert
        v-if="costAttributionError"
        theme="error"
        :message="costAttributionError"
      />
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { canPerform, normalizeBusinessAmount, type RoleKey } from "@jiangkong/shared-domain";
import type { DropdownOption, UploadFile } from "tdesign-vue-next";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import {
  OPERATING_PROJECTION_ROW_STATUSES,
  OPERATING_PROJECTION_ROW_STATUS_LABELS,
  hasNavigationEntryAccess,
  type BusinessEntryDraftPayload,
  type BusinessEntrySceneDefinition,
  type DraftLedgerView,
  type OperatingProjectionRowStatus
} from "@jiangkong/shared-domain";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import { CoreFlowApiError } from "../../api/core-flow-http.helpers";
import {
  confirmProjectUpstreamFundFact,
  createProject,
  createProjectExpenseRequest,
  downloadOperatingProjectionExport,
  downloadProjectExpenseApprovalPdf,
  downloadProjectExpenseAttachment,
  fetchProjectCreateCapability,
  fetchProjectExpenseActionCapability,
  fetchProjectExpenseCreateCapability,
  fetchProjectExpenseRequests,
  fetchProjectOperatingOverview,
  fetchProjectOwnerSettlementCapability,
  fetchProjectSetOperatingProjection,
  fetchProjectUpstreamFundConfirmationCapability,
  fetchProjectUpstreamFundFacts,
  fetchProjectUpstreamFundRecordCapability,
  fetchProjectUpstreamFundReferenceOptions,
  fetchProjectUpdateCapability,
  fetchProjects,
  recordProjectExpensePurchaseExecution,
  recordProjectOwnerSettlement,
  recordProjectUpstreamFundFact,
  updateProject,
  uploadProjectExpensePrivateFile,
  uploadProjectOwnerSettlementFile,
  uploadProjectUpstreamFundPrivateFile,
  type OperatingProjectionExportKind,
  type ProjectExpenseRequestListReadModel,
  type ProjectOperatingOverviewReadModel,
  type ProjectOptionReadModel,
  type ProjectUpstreamFundFactReadModel,
  type ProjectUpstreamFundReferenceOptionsReadModel,
  type RecordProjectOwnerSettlementPayload
} from "../../api/core-flow-read.api";
import { fetchBusinessEntryDefinition, validateBusinessEntryDraft } from "../../api/business-entry.api";
import { fetchSpotProcurementCapabilities } from "../../api/spot-procurement.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchCostAttributions,
  requestCostAttribution,
  reviewCostAttribution,
  type CostAttributionCandidate,
  type CostAttributionConfirmation,
  type CostAttributionPage
} from "../../api/cost-attribution.api";
import {
  createProjectOverviewRequestOwner,
  fetchProjectFinancingQuotaWorkbench,
  ProjectFinancingQuotaApiError,
  type ProjectFinancingQuotaWorkbenchReadModel
} from "../../api/project-financing-quota.api";
import {
  fetchProjectOperatingProfile,
  fetchProjectParticipatingCompanyOptions,
  type ProjectParticipatingCompanyOption
} from "../../api/project-operating-profile.api";
import {
  fetchProjectCloseProfitWorkbench,
  reconcileProjectCloseImpacts,
  type ProjectCloseProfitWorkbenchReadModel
} from "../../api/project-close-profit.api";
import { useAuthStore } from "../../auth/auth.store";
import DurableFilePicker from "../../components/DurableFilePicker.vue";
import { PRIVATE_FILE_UPLOAD_MAX_BYTES } from "../../components/file-upload-policy.config";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgResultState from "../../components/JgResultState.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { resolveCanonicalProjectIdQuery } from "../../lib/use-url-table-query";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import AffiliateBusinessLedgerPanel from "./components/AffiliateBusinessLedgerPanel.vue";
import AffiliateCompanyContractPanel from "./components/AffiliateCompanyContractPanel.vue";
import ConstructionEnterpriseDeductionDrawer from "./components/ConstructionEnterpriseDeductionDrawer.vue";
import ConstructionEnterprisePaidDrawer from "./components/ConstructionEnterprisePaidDrawer.vue";
import ConstructionEnterprisePaymentDialog from "./components/ConstructionEnterprisePaymentDialog.vue";
import OperatingMetricPanel from "./components/OperatingMetricPanel.vue";
import ProjectCloseProfitPanel from "./components/ProjectCloseProfitPanel.vue";
import ProjectContractDrilldownTable from "./components/ProjectContractDrilldownTable.vue";
import ProjectContractsTabPanel from "./components/ProjectContractsTabPanel.vue";
import ProjectCreateForm from "./components/ProjectCreateForm.vue";
import ProjectExecutiveSummaryPanel from "./components/ProjectExecutiveSummaryPanel.vue";
import ProjectFinancingQuotaPanel from "./components/ProjectFinancingQuotaPanel.vue";
import ProjectLifecyclePanel from "./components/ProjectLifecyclePanel.vue";
import ProjectOperatingProfilePanel from "./components/ProjectOperatingProfilePanel.vue";
import ProjectPersonnelPanel from "./components/ProjectPersonnelPanel.vue";
import ProjectPublicCashCostAttributionPanel from "./components/ProjectPublicCashCostAttributionPanel.vue";
import ProjectRenameForm from "./components/ProjectRenameForm.vue";
import ProjectUpstreamAndExpenseTab from "./components/ProjectUpstreamAndExpenseTab.vue";
import { useUpwardRemittanceFundLinkage } from "./components/useUpwardRemittanceFundLinkage";
import { loadOptionalProjectUpstreamFundFacts } from "./project-operating-overview.loader";
import {
  expensePaymentMethodOptions,
  expenseTypeOptions,
  projectExpenseApprovalDetailPath,
  subtypeOptionsFor
} from "./project-expense.config";
import {
  buildExecutiveProjectOverview,
  buildProjectBusinessEntries,
  type ExecutiveProjectOverview
} from "./project-operating.config";
import {
  GLOBAL_PROJECT_OVERVIEW_ROLE_KEYS,
  VALID_OPERATING_TABS,
  apiDownloadUrl,
  buildBusinessItems,
  buildCashItems,
  buildCashWaterfall,
  buildCockpitHeroKpis,
  buildEvidenceItems,
  buildExecutiveSummaryItems,
  buildExpenseSubmitConfirmFacts,
  buildOperatingProjectionExportOptions,
  buildProfitAndLossItems,
  buildReceivablePayableItems,
  buildSubjectFundsItems,
  buildSummaryItems,
  createProjectExpenseActionForm,
  createProjectExpenseForm,
  createReceiptForm,
  filterOperatingMetricItems,
  isHistoricalPaidSuspectIncomplete,
  isZeroOperatingMetricValue,
  formatOperatingCents as formatCents,
  glossaryTermForOperatingLabel,
  operatingProjectionExportOptions,
  parseYuanToCents,
  projectExpenseFormSnapshot,
  requiredText,
  triggerFileDownload,
  type ProjectExpenseActionFormState,
  type ProjectExpenseFormState,
  type ReceiptFormState
} from "./project-operating-metrics";

const ContractRelationshipLedger = defineAsyncComponent(() =>
  import("../../components/ContractRelationshipLedger.vue").then((m) => m.default)
);

type ProjectExpenseRow = ProjectExpenseRequestListReadModel["rows"][number];

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const runPickerMutation = async (task: () => Promise<void>) => {
  await task();
};

const canRegisterProjectAdvance = computed(
  () =>
    auth.user?.globalRoleKeys.some(
      (role) =>
        role === "finance_staff" ||
        role === "finance_director" ||
        role === "comprehensive_director"
    ) ?? false
);

const projectSelectPopupProps = {
  overlayInnerStyle: (trigger: HTMLElement) => ({
    width: `${trigger.offsetWidth}px`
  })
};

const projects = ref<ProjectOptionReadModel[]>([]);
const overview = ref<ProjectOperatingOverviewReadModel | null>(null);
const costAttribution = ref<CostAttributionPage | null>(null);
const costAttributionError = ref("");
const costAttributionBusy = ref(false);
const costAttributionDialogVisible = ref(false);
const costAttributionCandidate = ref<CostAttributionCandidate | null>(null);
const costAttributionCompanyId = ref("");
const costAttributionReason = ref("");
const costAttributionReview = ref<CostAttributionConfirmation | null>(null);
const costAttributionReviewDecision = ref<"confirm" | "return">("confirm");
const costAttributionReviewReason = ref("");
const costAttributionReviewPassword = ref("");
const executiveOverview = ref<ExecutiveProjectOverview | null>(null);
const projectExpenses = ref<ProjectExpenseRequestListReadModel | null>(null);
const financingQuotaWorkbench = ref<ProjectFinancingQuotaWorkbenchReadModel | null>(null);
const financingQuotaError = ref("");
const closeProfitWorkbench = ref<ProjectCloseProfitWorkbenchReadModel | null>(null);
const closeProfitLoading = ref(false);
const closeProfitError = ref("");
const overviewRequestOwner = createProjectOverviewRequestOwner();
const selectedProjectId = ref("");
const loadedProjectId = ref("");
const projectSwitching = ref(false);

const routeAffiliatePaymentRequestId = computed(() =>
  typeof route.query.affiliatePaymentRequestId === "string"
    ? route.query.affiliatePaymentRequestId.trim()
    : ""
);
const routeContractsQuickAction = computed<"owner" | "outside" | "upward" | "">(() => {
  const raw = typeof route.query.quickAction === "string" ? route.query.quickAction.trim() : "";
  return raw === "owner" || raw === "outside" || raw === "upward" ? raw : "";
});
const LOCAL_OPERATING_TABS = new Set([...VALID_OPERATING_TABS, "relationship-ledger"]);
const routeRequestedTab = computed(() => {
  const raw = typeof route.query.tab === "string" ? route.query.tab.trim() : "";
  return raw && LOCAL_OPERATING_TABS.has(raw) ? raw : "";
});
const routeHasRelationshipLedgerHint = computed(() =>
  Boolean(route.query.ledgerSection || route.query.contractHandling)
);
const activeTab = ref(
  routeAffiliatePaymentRequestId.value
    ? "affiliate-business"
    : routeRequestedTab.value
      ? routeRequestedTab.value
      : routeHasRelationshipLedgerHint.value
        ? "relationship-ledger"
        : routeContractsQuickAction.value
          ? "contracts"
          : "overview"
);

const loadingProjects = ref(false);
const loadingOverview = ref(false);
const loadingExecutiveOverview = ref(false);
const message = ref("");
const executiveMessage = ref("");
const projectSubmitting = ref(false);
const projectUpdating = ref(false);
const projectMessage = ref("");
const projectMessageTone = ref<"success" | "danger">("success");
const projectCreateRevision = ref(0);
const projectCreateDialogVisible = ref(false);
const projectRenameDialogVisible = ref(false);
const projectLifecycleDialogVisible = ref(false);
const selectedProjectName = ref("");

usePageTitle(
  () => {
    const projectName = overview.value?.project.name ?? selectedProjectName.value;
    return projectName
      ? buildRecordPageTitle({ name: projectName, fallback: "项目经营" })
      : "项目经营";
  },
  { fallback: "项目经营" }
);

const operationsTabRef = ref<InstanceType<typeof ProjectUpstreamAndExpenseTab> | null>(null);
const expenseAttachmentPickerRef = ref<InstanceType<typeof DurableFilePicker> | null>(null);
const ownerSettlementPickerRef = ref<InstanceType<typeof DurableFilePicker> | null>(null);

const receiptSubmitting = ref(false);
const upstreamReceiptPassword = ref("");
const receiptMessage = ref("");
const receiptMessageTone = ref<"success" | "danger">("success");
const receiptOpeningRequiredError = ref(false);
const receiptForm = ref<ReceiptFormState>(createReceiptForm());
const receiptVoucherFiles = ref<UploadFile[]>([]);
const receiptEntryDefinition = ref<BusinessEntrySceneDefinition | null>(null);
const receiptEntryDefinitionError = ref("");
const receiptEntryForbidden = ref(false);
const receiptEntryErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const participatingCompanyOptions = ref<ProjectParticipatingCompanyOption[]>([]);
const participatingCompanyError = ref("");
const upstreamFundReferenceOptions = ref<ProjectUpstreamFundReferenceOptionsReadModel | null>(null);
const upstreamFundFacts = ref<ProjectUpstreamFundFactReadModel[]>([]);
const upstreamFundFactsNextCursor = ref<string | null>(null);
const upstreamFundFactsLoadingMore = ref(false);
const upstreamFundFactsError = ref("");
const upstreamFundReferenceOptionsError = ref("");
const selectedUpstreamFundFact = ref<ProjectUpstreamFundFactReadModel | null>(null);
const upstreamFundConfirmationVisible = ref(false);
const upstreamFundConfirmationBusy = ref(false);
const upstreamFundConfirmationError = ref("");

const expenseSubmitting = ref(false);
const expenseMessage = ref("");
const expenseMessageTone = ref<"success" | "danger">("success");
const expenseAttachmentFiles = ref<UploadFile[]>([]);
const expenseForm = ref<ProjectExpenseFormState>(createProjectExpenseForm());
const selectedExpenseRow = ref<ProjectExpenseRow | null>(null);
const expenseActionForm = ref<ProjectExpenseActionFormState>(createProjectExpenseActionForm());
const expenseActionBusy = ref("");
const expenseActionMessage = ref("");
const expenseActionMessageTone = ref<"success" | "danger">("success");
const purchaseExecutionConfirmVisible = ref(false);
const purchaseExecutionConfirmError = ref("");
const expenseLedgerView = ref<DraftLedgerView>("formal_ledger");
const expenseLedgerLoading = ref(false);
const expenseLedgerPage = ref(1);
const expenseLedgerPageSize = 20;
const expenseFormBaseline = ref(projectExpenseFormSnapshot(expenseForm.value));
const expenseLeaveDialogVisible = ref(false);
let resolvePendingExpenseLeave: ((decision: boolean) => void) | null = null;

const operatingExportDialogVisible = ref(false);
const operatingProjectionExportKind = ref<OperatingProjectionExportKind>(
  "project_operating_ledger_detail"
);
const operatingProjectionExportVisible = ref(false);
const operatingExportFrom = ref("");
const operatingExportTo = ref("");
const operatingExportStatus = ref<OperatingProjectionRowStatus | "">("");
const operatingExportFilters = computed(() => ({
  occurredFrom: operatingExportFrom.value || undefined,
  occurredTo: operatingExportTo.value || undefined,
  rowStatus: operatingExportStatus.value || undefined
}));
const operatingExportStatusOptions = OPERATING_PROJECTION_ROW_STATUSES.map((value) => ({
  value,
  label: OPERATING_PROJECTION_ROW_STATUS_LABELS[value]
}));
const operatingProjectionExportBusy = ref(false);
const operatingProjectionExportError = ref("");
const operatingProjectionExportMessage = ref("");
const operatingProjectionExportProjectId = ref("");

const expenseFormDirty = computed(
  () => projectExpenseFormSnapshot(expenseForm.value) !== expenseFormBaseline.value
);
const expenseLeaveGuard = useUnsavedChangesGuard({
  isDirty: expenseFormDirty,
  confirmLeave: () =>
    new Promise<boolean>((resolve) => {
      resolvePendingExpenseLeave?.(false);
      resolvePendingExpenseLeave = resolve;
      expenseLeaveDialogVisible.value = true;
    })
});

const hasOverview = computed(() => Boolean(overview.value?.project.id));
const isSelfOperatedProject = computed(
  () => overview.value?.contractingMode === "self_operated"
);
const generalContractorCompany = computed(
  () => overview.value?.generalContractorCompany ?? null
);
const visibleOperatingProjectionExportOptions = computed(() =>
  buildOperatingProjectionExportOptions(isSelfOperatedProject.value)
);

const metricsOverview = computed(() => {
  const current = overview.value;
  if (!current) return null;
  return {
    contractingMode: current.contractingMode,
    generalContractorCompany: current.generalContractorCompany,
    constructionEnterprise: current.constructionEnterprise,
    counts: current.counts,
    ownerBalance: current.ownerBalance,
    upstreamFunds: current.upstreamFunds,
    constructionEnterprisePaid: current.constructionEnterprisePaid,
    cash: current.cash,
    business: current.business,
    operatingProjection: current.operatingProjection
  };
});

const summaryItems = computed(() => buildSummaryItems(metricsOverview.value));
const cockpitHeroKpis = computed(() => {
  const rawKpis = buildCockpitHeroKpis(metricsOverview.value);
  const pid = selectedProjectId.value.trim();
  const projectQuery = pid ? { projectId: pid } : {};
  const targets: Array<{ to: RouteLocationRaw; hint: string }> = [
    {
      to: canOpenFinanceReports.value
        ? { path: "/资金账户/内部银行总表", query: projectQuery }
        : { path: route.path, query: { ...projectQuery, tab: "operations" } },
      hint: canOpenFinanceReports.value ? "查看资金池明细" : "查看资金与费用明细"
    },
    {
      to: canOpenFinanceReports.value
        ? { path: "/财务报表中心", query: { tab: "projects", ...projectQuery } }
        : { path: route.path, query: { ...projectQuery, tab: "close-profit" } },
      hint: canOpenFinanceReports.value ? "对比多项目盈亏" : "查看收口与盈亏"
    },
    {
      to: { path: route.path, query: { ...projectQuery, tab: "close-profit" } },
      hint: "查看收口与可分配上限"
    },
    {
      to: { path: "/付款管理", query: projectQuery },
      hint: "钻取付款台账"
    }
  ];
  return rawKpis.map((kpi, idx) => {
    const target = targets[idx] ?? {
      to: { path: route.path, query: projectQuery },
      hint: "查看详情"
    };
    return {
      ...kpi,
      to: target.to,
      hint: kpi.warningHint ?? target.hint
    };
  });
});
const cashWaterfall = computed(() => buildCashWaterfall(metricsOverview.value));
const integrityBadge = computed<{ label: string; theme: "success" | "warning" } | null>(() => {
  if (message.value) return null;
  const current = overview.value;
  if (!current) return null;
  const statusLabel = current.operatingProjection.integrity.statusLabel;
  if (!statusLabel) return null;
  const hasContractingEntity = Boolean(
    current.constructionEnterprise || current.generalContractorCompany
  );
  const evidence = current.operatingProjection.evidence;
  const totalFactCount =
    (evidence?.A?.factCount ?? 0) +
    (evidence?.B?.factCount ?? 0) +
    (evidence?.C?.factCount ?? 0);
  const hasRecords =
    current.counts.contracts > 0 ||
    current.counts.settlements > 0 ||
    current.counts.payments > 0 ||
    totalFactCount > 0;
  const hasCashOrOperatingActivity = [
    current.cash.actualReceiptsCents,
    current.cash.actualPaidCents,
    current.cash.availableFundsCents,
    current.business.operatingIncomeCents,
    current.business.operatingCostCents
  ].some((value) => {
    if (!value) return false;
    try {
      return BigInt(value) !== 0n;
    } catch {
      return false;
    }
  });
  if (!hasContractingEntity && !hasRecords && !hasCashOrOperatingActivity) {
    return { label: "经营账暂未启用或暂无数据", theme: "warning" };
  }
  if (isHistoricalPaidSuspectIncomplete(current) || !cashWaterfall.value.reconciled) {
    return { label: "历史已付可能未补录完，可分配金额仅供参考", theme: "warning" };
  }
  if (current.operatingProjection.integrity.moneyComplete) {
    return {
      label: statusLabel === "已确认收支及资金金额完整" ? "系统内账目无冲突" : statusLabel,
      theme: "success"
    };
  }
  return {
    label: statusLabel,
    theme: "warning"
  };
});
const showZeroMetrics = ref(false);
const cashItems = computed(() => buildCashItems(metricsOverview.value));
const businessItems = computed(() => buildBusinessItems(metricsOverview.value));
const receivablePayableItems = computed(() => buildReceivablePayableItems(metricsOverview.value));
const subjectFundsItems = computed(() => buildSubjectFundsItems(metricsOverview.value));
const profitAndLossItems = computed(() => buildProfitAndLossItems(metricsOverview.value));
const evidenceItems = computed(() => buildEvidenceItems(metricsOverview.value));
const filteredCashItems = computed(() => filterOperatingMetricItems(cashItems.value, showZeroMetrics.value));
const filteredBusinessItems = computed(() => filterOperatingMetricItems(businessItems.value, showZeroMetrics.value));
const allDetailMetricItems = computed(() => [
  ...cashItems.value,
  ...businessItems.value,
  ...receivablePayableItems.value,
  ...subjectFundsItems.value,
  ...profitAndLossItems.value,
  ...evidenceItems.value
]);
const totalZeroDetailMetricCount = computed(() =>
  allDetailMetricItems.value.filter((item) => isZeroOperatingMetricValue(item.value)).length
);
const visibleNonZeroDetailMetricCount = computed(
  () => allDetailMetricItems.value.length - totalZeroDetailMetricCount.value
);
const executiveSummaryItems = computed(() => buildExecutiveSummaryItems(executiveOverview.value));

const projectSelectOptions = computed(() =>
  projects.value.map((project) => ({
    label: `${project.code} · ${project.name}`,
    value: project.id
  }))
);

const participatingCompanySelectOptions = computed(() =>
  participatingCompanyOptions.value.map((company) => ({
    label: company.name,
    value: company.id
  }))
);

function loadParticipatingCompanyOptionsForProject(projectId: string): Promise<{
  options: ProjectParticipatingCompanyOption[];
  error: string;
}> {
  if (canManageProjectEntities.value) {
    return fetchProjectParticipatingCompanyOptions(projectId)
      .then((options) => ({ options, error: "" }))
      .catch((error: unknown) => ({
        options: [],
        error: formatUnknownApiError(error, "读取我方参与公司失败")
      }));
  }
  if (
    (canRecordUpstreamFunds.value ||
      canRecordUpwardRemittance.value ||
      canRequestCostAttribution.value) &&
    typeof fetchProjectOperatingProfile === "function"
  ) {
    return fetchProjectOperatingProfile(projectId)
      .then((profile) => {
        const seen = new Set<string>();
        const options: ProjectParticipatingCompanyOption[] = [];
        for (const item of profile?.participatingCompanies ?? []) {
          if (item.status === "inactive" || !item.companyEntityId || seen.has(item.companyEntityId)) {
            continue;
          }
          seen.add(item.companyEntityId);
          options.push({
            id: item.companyEntityId,
            name: item.companyName,
            unifiedSocialCreditCode: item.companyCreditCode ?? null
          });
        }
        return { options, error: "" };
      })
      .catch((error: unknown) => ({
        options: [],
        error: formatUnknownApiError(error, "读取项目参与公司失败")
      }));
  }
  return Promise.resolve({ options: [], error: "" });
}

function formatAffiliateCompanyContractLabel(contract: {
  companyEntityNameSnapshot: string;
  contractReference: string;
  contractName?: string | null;
}) {
  const company = contract.companyEntityNameSnapshot.trim();
  const ref = contract.contractReference.trim();
  const name = contract.contractName?.trim() ?? "";
  const parts = [company, ref];
  if (name && name !== ref) {
    parts.push(name);
  }
  return parts.filter(Boolean).join(" · ");
}

const affiliateCompanyContractSelectOptions = computed(() =>
  (upstreamFundReferenceOptions.value?.affiliateCompanyContracts ?? [])
    .filter(
      (contract) =>
        !receiptForm.value.companyEntityId ||
        contract.companyEntityId === receiptForm.value.companyEntityId
    )
    .map((contract) => ({
      label: formatAffiliateCompanyContractLabel(contract),
      value: contract.id
    }))
);

const affiliateSettlementSelectOptions = computed(() =>
  (upstreamFundReferenceOptions.value?.affiliateSettlements ?? [])
    .filter(
      (settlement) =>
        Boolean(receiptForm.value.affiliateCompanyContractId) &&
        settlement.affiliateCompanyContractId === receiptForm.value.affiliateCompanyContractId
    )
    .map((settlement) => ({
      label: `${settlement.periodLabel} · ${settlement.counterpartyName} · ${formatCents(settlement.amountCents)}`,
      value: settlement.id
    }))
);

const invoiceRecordSelectOptions = computed(() => {
  const selectedContract = upstreamFundReferenceOptions.value?.affiliateCompanyContracts.find(
    (contract) => contract.id === receiptForm.value.affiliateCompanyContractId
  );
  return (upstreamFundReferenceOptions.value?.invoices ?? [])
    .filter(
      (invoice) =>
        !selectedContract ||
        invoice.sellerName === selectedContract.companyEntityNameSnapshot
    )
    .map((invoice) => ({
      label: `${[invoice.invoiceCode, invoice.invoiceNumber]
        .filter(Boolean)
        .join("/") || invoice.externalIdentifier || "未标注票号"} · ${invoice.sellerName} → ${invoice.buyerName} · ${formatCents(invoice.totalAmountCents)}`,
      value: invoice.id
    }));
});

const upstreamSettlementSelectOptions = computed(() =>
  (upstreamFundReferenceOptions.value?.upstreamSettlements ?? []).map((settlement) => ({
    label: `${settlement.periodLabel} · ${settlement.approvingPartyName} · ${formatCents(settlement.approvedAmountCents)}`,
    value: settlement.id
  }))
);

const receiptEntryOptionsByField = computed(() => {
  const factTypeField = receiptEntryDefinition.value?.fields.find((field) => field.key === "factType");
  const basisTypeField = receiptEntryDefinition.value?.fields.find((field) => field.key === "basisType");
  const isStaffOnly =
    actorRoleSet.value.has("finance_staff") &&
    !actorRoleSet.value.has("finance_director") &&
    !actorRoleSet.value.has("comprehensive_director");
  if (isSelfOperatedProject.value) {
    const gc = generalContractorCompany.value;
    const lockedCompanyOptions = gc
      ? [{ label: gc.name, value: gc.companyEntityId }]
      : participatingCompanySelectOptions.value;
    return {
      factType: [{ value: "owner_payment_to_company", label: "业主直接付款到我方对公账户" }],
      basisType: [{ value: "written", label: "书面依据（核实回单一步确认）" }],
      companyEntityId: lockedCompanyOptions,
      affiliateCompanyContractId: affiliateCompanyContractSelectOptions.value,
      affiliateSettlementFactId: affiliateSettlementSelectOptions.value,
      invoiceRecordId: invoiceRecordSelectOptions.value,
      upstreamSettlementId: upstreamSettlementSelectOptions.value
    };
  }
  const filteredFactTypeOptions = factTypeField?.options
    ? factTypeField.options.filter((option) => {
        if (option.value === "owner_payment_to_company") {
          return false;
        }
        if (!canRecordUpwardRemittance.value && option.value === "affiliate_remittance_to_company") {
          return false;
        }
        if (isStaffOnly) {
          return (
            option.value === "affiliate_remittance_to_company" ||
            option.value === "owner_payment_to_affiliate"
          );
        }
        return true;
      })
    : undefined;
  const lockedWrittenBasisOptions =
    receiptForm.value.factType === "affiliate_remittance_to_company" || isStaffOnly
      ? [{ value: "written", label: "书面依据（核实回单一步确认）" }]
      : basisTypeField?.options
        ? [...basisTypeField.options]
        : undefined;
  return {
    ...(filteredFactTypeOptions ? { factType: filteredFactTypeOptions } : {}),
    ...(lockedWrittenBasisOptions ? { basisType: lockedWrittenBasisOptions } : {}),
    companyEntityId: participatingCompanySelectOptions.value,
    affiliateCompanyContractId: affiliateCompanyContractSelectOptions.value,
    affiliateSettlementFactId: affiliateSettlementSelectOptions.value,
    invoiceRecordId: invoiceRecordSelectOptions.value,
    upstreamSettlementId: upstreamSettlementSelectOptions.value
  };
});

const effectiveReceiptEntryDefinition = computed<BusinessEntrySceneDefinition | null>(() => {
  const def = receiptEntryDefinition.value;
  if (!def) return null;
  if (isSelfOperatedProject.value) {
    return {
      ...def,
      name: "业主直接收款",
      description: "业主直接付款到我方总包公司对公账户，由出纳或财务主管核实到账后密码二次确认一步生效。",
      fields: def.fields.map((field) => {
        if (field.key === "factType") {
          return {
            ...field,
            label: "收款类型",
            options: [{ value: "owner_payment_to_company", label: "业主直接付款到我方对公账户" }]
          };
        }
        if (field.key === "counterpartyName") {
          return {
            ...field,
            label: "付款业主名称",
            display: { ...field.display, placeholder: "请填写付款业主单位名称" }
          };
        }
        if (field.key === "companyEntityId") {
          return {
            ...field,
            label: "收款我方总包公司（自动锁定）"
          };
        }
        if (field.key === "upstreamSettlementId") {
          return {
            ...field,
            label: "关联业主结算（选填，未结算可先收预付款）"
          };
        }
        return field;
      })
    };
  }
  const hasSelectedContract = Boolean(receiptForm.value.affiliateCompanyContractId);
  const settlementHint = !hasSelectedContract
    ? "选择我方合同后自动识别最新累计结算"
    : affiliateSettlementSelectOptions.value.length === 0
      ? "暂无已生效结算（按预收/无结算工程款直接入账）"
      : "已自动关联该合同最新一条累计结算";
  return {
    ...def,
    fields: def.fields.map((field) => {
      if (field.key === "affiliateSettlementFactId") {
        return {
          ...field,
          label: "最新累计结算（自动识别，无结算可直接入账）",
          required: false,
          readOnly: true,
          display: { ...field.display, formHint: settlementHint }
        };
      }
      if (field.key === "invoiceRecordId") {
        return {
          ...field,
          label: "我方开具发票（选填）",
          required: false,
          display: {
            ...field.display,
            formHint:
              hasSelectedContract && invoiceRecordSelectOptions.value.length === 0
                ? "该公司暂无可用有效发票（可不选）"
                : "选填，未开票或暂未录入发票也可直接入账"
          }
        };
      }
      return field;
    })
  };
});

const receiptEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: "project_upstream_fund_fact",
    definitionVersion: receiptEntryDefinition.value?.version,
    target: {
      entityType: "project_upstream_fund_fact",
      entityId: selectedProjectId.value
    },
    values: Object.fromEntries(
      Object.entries(receiptForm.value).filter(
        ([key]) =>
          key !== "voucherFile" &&
          key !== "evidenceReference" &&
          key !== "fundOpeningTreatment"
      )
    )
  }),
  set: (payload) => {
    const values = payload.values;
    const previousCompany = receiptForm.value.companyEntityId;
    const previousContract = receiptForm.value.affiliateCompanyContractId;
    const previousFactType = receiptForm.value.factType;
    for (const key of Object.keys(receiptForm.value) as Array<keyof ReceiptFormState>) {
      if (
        key === "voucherFile" ||
        key === "evidenceReference" ||
        key === "fundOpeningTreatment" ||
        !(key in values)
      ) {
        continue;
      }
      const value = values[key];
      if (typeof value === "string") {
        (receiptForm.value[key] as string) = value;
      }
    }
    if (isSelfOperatedProject.value) {
      receiptForm.value.factType = "owner_payment_to_company";
      receiptForm.value.basisType = "written";
      if (generalContractorCompany.value?.companyEntityId) {
        receiptForm.value.companyEntityId = generalContractorCompany.value.companyEntityId;
      }
      receiptForm.value.affiliateCompanyContractId = "";
      receiptForm.value.affiliateSettlementFactId = "";
      receiptForm.value.invoiceRecordId = "";
    } else if (receiptForm.value.factType === "affiliate_remittance_to_company") {
      receiptForm.value.basisType = "written";
    }
    if (receiptForm.value.factType !== previousFactType) {
      upstreamReceiptPassword.value = "";
      receiptOpeningRequiredError.value = false;
    }
    if (receiptForm.value.companyEntityId !== previousCompany && !isSelfOperatedProject.value) {
      handleRemittanceCompanyChange();
    } else if (receiptForm.value.affiliateCompanyContractId !== previousContract && !isSelfOperatedProject.value) {
      handleAffiliateCompanyContractChange();
    }
    receiptEntryErrors.value = [];
  }
});

const projectBusinessEntries = computed(() => {
  const pid = selectedProjectId.value.trim();
  const entries = buildProjectBusinessEntries(overview.value?.project.name ?? selectedProjectName.value, {
    contracts: overview.value?.counts.contracts ?? 0,
    settlements: overview.value?.counts.settlements ?? 0,
    payments: overview.value?.counts.payments ?? 0
  });
  if (!pid) return entries;
  const canonicalQuery = `projectId=${encodeURIComponent(pid)}`;
  return entries.map((entry) => ({
    ...entry,
    path: `${entry.path.split("?")[0]}?${canonicalQuery}`
  }));
});

const projectExpenseRows = computed<ProjectExpenseRow[]>(() => projectExpenses.value?.rows ?? []);
const upstreamFundRows = computed<ProjectUpstreamFundFactReadModel[]>(() => upstreamFundFacts.value);

const upstreamFundConfirmationDescription = computed(() => {
  const fact = selectedUpstreamFundFact.value;
  if (!fact) return "";
  return fact.basisType === "oral"
    ? `该记录只有口头通知。财务主管确认后将冻结本人当前手写签名；${fact.factTypeLabel} ${formatCents(fact.amountCents)}。`
    : `确认后将冻结本人当前手写签名，且该事实只能通过追加更正或反向处理；${fact.factTypeLabel} ${formatCents(fact.amountCents)}。`;
});

const upstreamFundConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const fact = selectedUpstreamFundFact.value;
  if (!fact) return [];
  return [
    { label: "资金类型", value: fact.factTypeLabel },
    { label: "依据方式", value: fact.basisType === "oral" ? "口头通知" : "书面依据" },
    { label: "确认金额", value: formatCents(fact.amountCents), emphasis: true }
  ];
});

const operatingExportConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const kindLabel =
    operatingProjectionExportOptions.find((item) => item.value === operatingProjectionExportKind.value)
      ?.label ?? operatingProjectionExportKind.value;
  const projectLabel = overview.value?.project.name || selectedProjectName.value || "当前项目";
  const facts: SensitiveActionFact[] = [
    { label: "所属项目", value: projectLabel },
    { label: "导出报表", value: kindLabel, emphasis: true }
  ];
  if (operatingExportFrom.value || operatingExportTo.value) {
    facts.push({
      label: "业务期间",
      value: `${operatingExportFrom.value || "不限"} 至 ${operatingExportTo.value || "不限"}`
    });
  }
  if (operatingExportStatus.value) {
    facts.push({
      label: "业务状态",
      value: OPERATING_PROJECTION_ROW_STATUS_LABELS[operatingExportStatus.value]
    });
  }
  return facts;
});

function projectExpenseViewCount(view: "formal_ledger" | "ended") {
  return projectExpenses.value?.viewCounts?.[view] ?? 0;
}

const projectExpensePagination = computed(() =>
  projectExpenses.value?.pagination ?? {
    page: expenseLedgerPage.value,
    pageSize: expenseLedgerPageSize,
    total: 0,
    totalPages: 0
  }
);

const projectExpenseSummaryItems = computed(() => {
  const statistics = projectExpenses.value?.statistics;
  return [
    { label: "正式支出单", value: String(statistics?.formalTotal ?? 0) },
    { label: "审批中", value: String(statistics?.pendingApproval ?? 0) },
    { label: "已批待付", value: String(statistics?.pendingPayment ?? 0) },
    { label: "已实付", value: formatCents(statistics?.formalPaidAmountCents ?? "0") }
  ];
});

const currentExpenseSubtypeOptions = computed(() => subtypeOptionsFor(expenseForm.value.expenseType));
const spotProcurementEnabled = ref(false);
const visibleExpenseTypeOptions = computed(() =>
  spotProcurementEnabled.value
    ? expenseTypeOptions.filter((option) => option.value !== "spot_purchase")
    : expenseTypeOptions
);

const canManageProjects = computed(
  () =>
    auth.user?.globalRoleKeys.some(
      (role) =>
        role === "chairman" ||
        role === "comprehensive_director" ||
        role === "general_manager" ||
        role === "deputy_general_manager"
    ) ?? false
);

const canManageProjectEntities = computed(
  () =>
    auth.user?.globalRoleKeys.some(
      (role) => role === "chairman" || role === "comprehensive_director"
    ) ?? false
);

const canViewExecutiveOverview = computed(
  () => auth.user?.globalRoleKeys.some((role) => GLOBAL_PROJECT_OVERVIEW_ROLE_KEYS.has(role)) ?? false
);

const FINANCE_REPORTS_ROLE_KEYS = new Set([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "super_admin"
]);

const canOpenFinanceReports = computed(
  () => auth.user?.globalRoleKeys.some((role) => FINANCE_REPORTS_ROLE_KEYS.has(role)) ?? false
);

const canOpenPaymentPlans = computed(() =>
  hasNavigationEntryAccess(
    "project_fund_plan",
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);

const canCreatePaymentPlan = computed(() =>
  canPerform("payment_plan.create", [
    ...(auth.user?.roleKeys ?? []),
    ...(auth.user?.globalRoleKeys ?? [])
  ])
);

const paymentPlanEntryLocation = computed(() => ({
  path: canCreatePaymentPlan.value ? "/项目资金计划/新建" : "/项目资金计划",
  query: { projectId: selectedProjectId.value }
}));

const headerMoreActionOptions = computed<DropdownOption[]>(() => {
  const options: DropdownOption[] = [];
  if (canManageProjects.value && selectedProjectId.value) {
    options.push({ content: "项目改名", value: "project-rename" });
  }
  if (canManageProjects.value) {
    options.push({ content: "项目停用与恢复", value: "project-lifecycle" });
  }
  if (canExportOperatingProjection.value && selectedProjectId.value) {
    options.push({
      content: "导出经营明细",
      value: "export-projection",
      disabled: operatingProjectionExportBusy.value
    });
  }
  if (canManageProjectEntities.value && selectedProjectId.value) {
    options.push({
      content: isSelfOperatedProject.value ? "总包与参与公司" : "施工企业与参与公司",
      value: "project-entities"
    });
  }
  if (canRegisterProjectAdvance.value && selectedProjectId.value) {
    options.push({ content: "登记项目垫资", value: "project-advance" });
  }
  if (canOpenFinanceReports.value) {
    options.push({ content: "多项目经营对比总表", value: "finance-projects" });
    options.push({ content: "项目内部银行总表", value: "finance-internal-bank" });
  }
  return options;
});

function openProjectCreateDialog() {
  projectCreateDialogVisible.value = true;
}

function handleHeaderMoreAction(option: DropdownOption) {
  switch (option.value) {
    case "project-rename":
      projectRenameDialogVisible.value = true;
      break;
    case "project-lifecycle":
      projectLifecycleDialogVisible.value = true;
      break;
    case "export-projection":
      if (!operatingProjectionExportBusy.value) {
        operatingExportDialogVisible.value = true;
      }
      break;
    case "project-entities":
      activeTab.value = "settings";
      break;
    case "project-advance":
      if (selectedProjectId.value) {
        openRouteInNewTab(router, {
          path: "/资金账户",
          query: { advanceForProject: selectedProjectId.value }
        });
      }
      break;
    case "finance-projects":
      openRouteInNewTab(router, { path: "/财务报表中心", query: { tab: "projects" } });
      break;
    case "finance-internal-bank":
      openRouteInNewTab(router, "/资金账户/内部银行总表");
      break;
  }
}

const ownerSettlementVisible = ref(false);
const ownerSettlementConfirmVisible = ref(false);
const ownerSettlementConfirmError = ref("");
const ownerSettlementProject = ref("");
const ownerSettlementError = ref("");
const ownerSettlementSubmitting = ref(false);
const ownerSettlementVoucherFiles = ref<UploadFile[]>([]);
const ownerSettlementForm = reactive({
  ownerName: "",
  settledAt: "",
  amountYuan: "",
  file: null as File | null
});
const ownerSettlementAttempts = reactive(new Map<string, RecordProjectOwnerSettlementPayload>());
const pendingOwnerSettlement = computed(() =>
  ownerSettlementAttempts.get(JSON.stringify([auth.user?.id, ownerSettlementProject.value]))
);
const ownerSettlementFormLocked = computed(
  () => ownerSettlementSubmitting.value || Boolean(pendingOwnerSettlement.value)
);
const canOpenOwnerSettlement = computed(
  () =>
    auth.user?.roleKeys.some(
      (role) =>
        role === "comprehensive_director" ||
        role === "finance_accountant" ||
        role === "finance_director"
    ) ?? false
);

const ownerSettlementConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const facts: SensitiveActionFact[] = [];
  const projectLabel = overview.value?.project.name || selectedProjectName.value;
  if (projectLabel) facts.push({ label: "所属项目", value: projectLabel });
  if (ownerSettlementForm.ownerName.trim()) {
    facts.push({ label: "业主名称", value: ownerSettlementForm.ownerName.trim() });
  }
  if (ownerSettlementForm.settledAt) {
    facts.push({ label: "结算日期", value: ownerSettlementForm.settledAt });
  }
  if (ownerSettlementForm.amountYuan.trim()) {
    facts.push({
      label: "结算金额",
      value: `¥${ownerSettlementForm.amountYuan.trim()}`,
      emphasis: true
    });
  }
  if (ownerSettlementForm.file?.name) {
    facts.push({ label: "结算凭证", value: ownerSettlementForm.file.name });
  }
  return facts;
});

function extractUploadRequestKeys(files: readonly UploadFile[]): string[] {
  return files
    .map((file) => (file.raw as (File & { uploadRequestKey?: string }) | undefined)?.uploadRequestKey)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

function handleOwnerSettlementVoucherFilesChange(files: UploadFile[]) {
  ownerSettlementVoucherFiles.value = files;
  ownerSettlementForm.file = files[0]?.raw instanceof File ? files[0].raw : null;
}

function handleReceiptVoucherFilesChange(files: UploadFile[]) {
  receiptVoucherFiles.value = files;
  receiptForm.value.voucherFile = files[0]?.raw instanceof File ? files[0].raw : null;
}

function handleExpenseAttachmentFilesChange(files: UploadFile[]) {
  expenseAttachmentFiles.value = files;
  expenseForm.value.attachmentFile = files[0]?.raw instanceof File ? files[0].raw : null;
}

async function openOwnerSettlement() {
  const projectId = selectedProjectId.value;
  const actorId = auth.user?.id;
  try {
    const capability = await fetchProjectOwnerSettlementCapability(projectId);
    if (actorId !== auth.user?.id || projectId !== selectedProjectId.value || capability.projectId !== projectId) return;
    if (!capability.availableActions.includes("record_owner_settlement")) return;
    ownerSettlementProject.value = projectId;
    const pending = pendingOwnerSettlement.value;
    Object.assign(ownerSettlementForm, {
      ownerName: pending?.ownerName ?? "",
      settledAt: pending?.settledAt ?? "",
      amountYuan: pending?.amountYuan ?? "",
      file: null
    });
    ownerSettlementVoucherFiles.value = [];
    ownerSettlementError.value = pending ? "上次结果仍待核对，请重试原登记。" : "";
    ownerSettlementConfirmError.value = "";
    ownerSettlementVisible.value = true;
  } catch (error) {
    message.value = formatUnknownApiError(error, "当前项目不能登记业主结算");
  }
}

function openOwnerSettlementConfirm() {
  if (ownerSettlementSubmitting.value) return;
  ownerSettlementError.value = "";
  ownerSettlementConfirmError.value = "";
  if (!pendingOwnerSettlement.value) {
    const ownerName = ownerSettlementForm.ownerName.trim();
    const settledAt = ownerSettlementForm.settledAt;
    const file = ownerSettlementForm.file;
    let amountYuan: string | null = null;
    try {
      amountYuan = normalizeBusinessAmount(ownerSettlementForm.amountYuan.trim(), {
        allowNegative: true
      });
    } catch (error) {
      ownerSettlementError.value = formatUnknownApiError(error, "请填写正确的非零结算金额。");
      return;
    }
    if (!ownerName || !settledAt || !file || !amountYuan || amountYuan === "0.0000") {
      ownerSettlementError.value = "请填写业主、结算日期和非零金额，并上传凭证。";
      return;
    }
  }
  ownerSettlementConfirmVisible.value = true;
}

async function confirmOwnerSettlement(values: { password: string }) {
  ownerSettlementConfirmError.value = "";
  ownerSettlementSubmitting.value = true;
  try {
    await auth.verifyUnlockPassword(values.password);
  } catch (error) {
    ownerSettlementConfirmError.value = formatUnknownApiError(error, "登录密码核验失败");
    ownerSettlementSubmitting.value = false;
    return;
  }
  ownerSettlementSubmitting.value = false;
  await submitOwnerSettlement();
}

async function recordOwnerSettlementWithCapability(
  projectId: string,
  body: RecordProjectOwnerSettlementPayload
) {
  const capability = await fetchProjectOwnerSettlementCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_owner_settlement");
  if (!operationAllowed) throw new Error("当前岗位不能登记该项目的业主结算");
  return recordProjectOwnerSettlement(projectId, body);
}

async function uploadOwnerSettlementFileWithCapability(
  projectId: string,
  file: File,
  idempotencyKey: string
) {
  const capability = await fetchProjectOwnerSettlementCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_owner_settlement");
  if (!operationAllowed) throw new Error("当前岗位不能上传该项目的业主结算凭证");
  return uploadProjectOwnerSettlementFile(projectId, file, idempotencyKey);
}

function openOwnerPayment() {
  if (!pendingReceiptAttempt.value) {
    if (isSelfOperatedProject.value) {
      receiptForm.value.factType = "owner_payment_to_company";
      receiptForm.value.basisType = "written";
      receiptForm.value.companyEntityId = generalContractorCompany.value?.companyEntityId ?? "";
      receiptForm.value.affiliateCompanyContractId = "";
      receiptForm.value.affiliateSettlementFactId = "";
      receiptForm.value.invoiceRecordId = "";
    } else {
      receiptForm.value.factType = "owner_payment_to_affiliate";
      receiptForm.value.basisType = "written";
    }
  }
  activeTab.value = "operations";
}

async function submitOwnerSettlement() {
  const projectId = ownerSettlementProject.value;
  const actorId = auth.user?.id;
  if (!actorId || ownerSettlementSubmitting.value || projectId !== selectedProjectId.value) return;
  const attemptKey = JSON.stringify([actorId, projectId]);
  const previousAttempt = pendingOwnerSettlement.value;
  let submission = previousAttempt;
  ownerSettlementSubmitting.value = true;
  ownerSettlementError.value = "";
  try {
    if (!submission) {
      const ownerName = ownerSettlementForm.ownerName.trim();
      const settledAt = ownerSettlementForm.settledAt;
      const file = ownerSettlementForm.file;
      const amountYuan = normalizeBusinessAmount(ownerSettlementForm.amountYuan.trim(), {
        allowNegative: true
      });
      if (!ownerName || !settledAt || !file || !amountYuan || amountYuan === "0.0000") {
        ownerSettlementError.value = "请填写业主、结算日期和非零金额，并上传凭证。";
        ownerSettlementConfirmVisible.value = false;
        return;
      }
      const idempotencyKey = crypto.randomUUID();
      const voucher = await uploadOwnerSettlementFileWithCapability(projectId, file, idempotencyKey);
      if (actorId !== auth.user?.id || projectId !== selectedProjectId.value) return;
      submission = { ownerName, settledAt, amountYuan, voucherFileId: voucher.id, idempotencyKey };
      ownerSettlementAttempts.set(attemptKey, submission);
    }
    await recordOwnerSettlementWithCapability(projectId, submission);
    ownerSettlementAttempts.delete(attemptKey);
    const confirmedIds = extractUploadRequestKeys(ownerSettlementVoucherFiles.value);
    ownerSettlementVoucherFiles.value = [];
    void ownerSettlementPickerRef.value?.removeConfirmed(confirmedIds);
    ownerSettlementConfirmVisible.value = false;
    ownerSettlementVisible.value = false;
    if (actorId === auth.user?.id && projectId === selectedProjectId.value) await loadOverview();
  } catch (error) {
    if (
      !previousAttempt &&
      error instanceof Error &&
      "status" in error &&
      (error.status === 400 || error.status === 403 || error.status === 404)
    ) {
      ownerSettlementAttempts.delete(attemptKey);
    }
    const errText = formatUnknownApiError(error, "业主结算登记失败");
    ownerSettlementError.value = ownerSettlementAttempts.has(attemptKey)
      ? `${errText} 请重试原登记核对结果。`
      : errText;
    ownerSettlementConfirmError.value = ownerSettlementError.value;
  } finally {
    ownerSettlementSubmitting.value = false;
  }
}

const constructionPaymentVisible = ref(false);
const constructionPaidVisible = ref(false);
const constructionDeductionVisible = ref(false);
const actorRoleSet = computed(() => new Set([
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]));
const isAccountantReadonly = computed(
  () =>
    actorRoleSet.value.has("finance_accountant") &&
    !actorRoleSet.value.has("finance_director") &&
    !actorRoleSet.value.has("finance_staff") &&
    !actorRoleSet.value.has("comprehensive_director")
);
const canRecordUpwardRemittance = computed(
  () =>
    !isAccountantReadonly.value &&
    (actorRoleSet.value.has("finance_director") || actorRoleSet.value.has("finance_staff"))
);
const canRecordUpstreamFunds = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      ["finance_director", "finance_staff", "finance_accountant", "comprehensive_director"].includes(role)
    ) ?? false
);
const canWriteUpstreamFunds = computed(
  () =>
    !isAccountantReadonly.value &&
    (actorRoleSet.value.has("finance_director") ||
      actorRoleSet.value.has("finance_staff"))
);
const canWriteCurrentProjectUpstreamFunds = computed(() =>
  !receiptEntryForbidden.value &&
  (isSelfOperatedProject.value ? canRecordUpwardRemittance.value : canWriteUpstreamFunds.value)
);
function isProjectSelfOperated(projectId: string): boolean {
  if (overview.value?.project.id === projectId) {
    return overview.value.contractingMode === "self_operated";
  }
  return projects.value.find((project) => project.id === projectId)?.contractingMode === "self_operated";
}
function canRequestUpstreamEntryDefinition(projectId: string): boolean {
  return isProjectSelfOperated(projectId)
    ? canRecordUpwardRemittance.value
    : canWriteUpstreamFunds.value;
}
function isForbiddenError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 403
  );
}
const canRecordConstructionPayments = computed(
  () =>
    !isAccountantReadonly.value &&
    (actorRoleSet.value.has("comprehensive_director") ||
      actorRoleSet.value.has("finance_staff") ||
      actorRoleSet.value.has("finance_director"))
);
const canRecordConstructionDeductions = computed(
  () =>
    !isAccountantReadonly.value &&
    (actorRoleSet.value.has("comprehensive_director") || actorRoleSet.value.has("finance_director"))
);
const canConfirmConstructionPayment = computed(
  () => auth.user?.roleKeys.includes("finance_director") ?? false
);

watch(
  [canRecordUpwardRemittance, isSelfOperatedProject, generalContractorCompany],
  ([allowed, selfOperated, gc]) => {
    if (selfOperated) {
      if (activeTab.value === "affiliate-business") {
        activeTab.value = "overview";
      }
      constructionPaymentVisible.value = false;
      constructionPaidVisible.value = false;
      constructionDeductionVisible.value = false;
      if (operatingProjectionExportKind.value === "construction_enterprise_funds_reconciliation") {
        operatingProjectionExportKind.value = "project_operating_ledger_detail";
      }
      if (!pendingReceiptAttempt.value) {
        receiptForm.value.factType = "owner_payment_to_company";
        receiptForm.value.basisType = "written";
        receiptForm.value.companyEntityId = gc?.companyEntityId ?? "";
        receiptForm.value.affiliateCompanyContractId = "";
        receiptForm.value.affiliateSettlementFactId = "";
        receiptForm.value.invoiceRecordId = "";
      }
      return;
    }
    if (receiptForm.value.factType === "owner_payment_to_company" && !pendingReceiptAttempt.value) {
      receiptForm.value.factType = allowed
        ? "affiliate_remittance_to_company"
        : "owner_payment_to_affiliate";
      receiptForm.value.companyEntityId = "";
    } else if (!allowed && receiptForm.value.factType === "affiliate_remittance_to_company") {
      receiptForm.value.factType = "owner_payment_to_affiliate";
    }
  },
  { immediate: true }
);

const upwardRemittanceCompanyIdRef = computed(() => receiptForm.value.companyEntityId);
const upwardRemittanceOccurredAtRef = computed(() => receiptForm.value.occurredAt);
const upwardRemittanceTreatmentRef = computed({
  get: () => receiptForm.value.fundOpeningTreatment,
  set: (value) => {
    receiptForm.value.fundOpeningTreatment = value;
  }
});
const upwardRemittanceLinkageMode = computed<"affiliate_remittance" | "owner_direct">(() =>
  isSelfOperatedProject.value || receiptForm.value.factType === "owner_payment_to_company"
    ? "owner_direct"
    : "affiliate_remittance"
);
const upwardRemittanceLinkageActive = computed(
  () =>
    activeTab.value === "operations" &&
    canRecordUpwardRemittance.value &&
    (receiptForm.value.factType === "affiliate_remittance_to_company" ||
      receiptForm.value.factType === "owner_payment_to_company")
);
const canFetchUpwardCompanyContext = computed(
  () =>
    actorRoleSet.value.has("finance_staff") ||
    actorRoleSet.value.has("finance_director") ||
    actorRoleSet.value.has("finance_accountant")
);
const upwardRemittanceLinkage = useUpwardRemittanceFundLinkage({
  companyEntityId: upwardRemittanceCompanyIdRef,
  occurredAt: upwardRemittanceOccurredAtRef,
  openingTreatment: upwardRemittanceTreatmentRef,
  active: upwardRemittanceLinkageActive,
  canFetchContext: canFetchUpwardCompanyContext,
  mode: upwardRemittanceLinkageMode
});
const canConfirmConstructionDeductionWritten = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      ["finance_accountant", "finance_director"].includes(role)
    ) ?? false
);
const canConfirmConstructionDeductionOral = computed(
  () => auth.user?.roleKeys.includes("finance_director") ?? false
);
const canExportOperatingProjection = computed(
  () => overview.value?.canExportOperatingProjection === true
);
const canReadProjectOverview = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      [
        "chairman",
        "general_manager",
        "deputy_general_manager",
        "engineering_department_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "contract_director",
        "budget_director",
        "material_director",
        "comprehensive_director",
        "super_admin",
        "project_manager"
      ].includes(role)
    ) ?? false
);
const canReadProjectExpenseLedger = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      [
        "chairman",
        "general_manager",
        "deputy_general_manager",
        "project_manager",
        "finance_director",
        "finance_staff",
        "finance_accountant",
        "material_director",
        "material_staff"
      ].includes(role)
    ) ?? false
);
const canCreateProjectExpense = computed(() => false);
const canReadCostAttribution = computed(() =>
  canPerform("operating_cost_attribution.read", [...actorRoleSet.value] as RoleKey[])
);
const canRequestCostAttribution = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      ["comprehensive_director", "finance_director"].includes(role)
    ) ?? false
);
const canReviewCostAttribution = computed(
  () => auth.user?.roleKeys.includes("finance_director") ?? false
);

function syncOperatingRouteQuery(projectId: string, tab: string) {
  const nextQuery = { ...route.query } as Record<string, unknown>;
  delete nextQuery.project;
  if (projectId) nextQuery.projectId = projectId;
  else delete nextQuery.projectId;
  if (tab && tab !== "overview" && LOCAL_OPERATING_TABS.has(tab)) {
    nextQuery.tab = tab;
  } else {
    delete nextQuery.tab;
  }
  const hasLegacyProject = typeof route.query.project === "string" && route.query.project.length > 0;
  const sameProject =
    (typeof route.query.projectId === "string" ? route.query.projectId : "") === (projectId || "");
  const sameTab =
    (typeof route.query.tab === "string" ? route.query.tab : "") ===
    (tab && tab !== "overview" && LOCAL_OPERATING_TABS.has(tab) ? tab : "");
  if (!hasLegacyProject && sameProject && sameTab) return;
  void router.replace({
    path: route.path,
    query: nextQuery as Record<string, string>,
    hash: route.hash
  });
}

const visitedTabs = ref<Set<string>>(new Set(["overview", activeTab.value]));
const operationsLoadedForProject = ref("");
const closeProfitLoadedForProject = ref("");
let overviewAbortController: AbortController | null = null;

watch(
  activeTab,
  (tab) => {
    if (!visitedTabs.value.has(tab)) {
      visitedTabs.value = new Set([...visitedTabs.value, tab]);
    }
    const projectId = selectedProjectId.value;
    if (!projectId) return;
    if (!projectSwitching.value) {
      syncOperatingRouteQuery(projectId, tab);
    }
    if (tab === "operations" && operationsLoadedForProject.value !== projectId) {
      void loadOperationsTabData(projectId);
    } else if (tab === "close-profit" && closeProfitLoadedForProject.value !== projectId) {
      void loadCloseProfitTabData(projectId);
    }
  },
  { immediate: true }
);

watch(
  () => [route.query.projectId, route.query.project, route.query.tab] as const,
  ([rawProjectId, rawLegacyProject, rawTab]) => {
    if (loadingProjects.value || projectSwitching.value) return;
    const requestedTab = typeof rawTab === "string" ? rawTab.trim() : "";
    const resolvedTab =
      requestedTab && LOCAL_OPERATING_TABS.has(requestedTab)
        ? requestedTab
        : routeAffiliatePaymentRequestId.value
          ? "affiliate-business"
          : routeHasRelationshipLedgerHint.value
            ? "relationship-ledger"
            : routeContractsQuickAction.value
              ? "contracts"
              : "overview";
    if (resolvedTab !== activeTab.value) {
      activeTab.value = resolvedTab;
    }
    const requestedProject = resolveCanonicalProjectIdQuery({
      projectId: rawProjectId,
      project: rawLegacyProject
    });
    if (
      requestedProject &&
      requestedProject !== selectedProjectId.value &&
      projects.value.some((project) => project.id === requestedProject)
    ) {
      void requestProjectChange(requestedProject);
    }
  }
);

onMounted(() => {
  void loadProjects();
});

onBeforeUnmount(() => {
  overviewAbortController?.abort();
  overviewAbortController = null;
  overviewRequestOwner.invalidate();
});

async function loadProjects() {
  loadingProjects.value = true;
  message.value = "";
  try {
    projects.value = await fetchProjects();
    const requestedProject = resolveCanonicalProjectIdQuery(route.query);
    selectedProjectId.value = requestedProject
      ? projects.value.find(
          (project) =>
            project.id === requestedProject ||
            project.code === requestedProject ||
            project.name === requestedProject
        )?.id ?? ""
      : projects.value[0]?.id ?? "";
    const requestedTab = typeof route.query.tab === "string" ? route.query.tab.trim() : "";
    if (requestedTab && LOCAL_OPERATING_TABS.has(requestedTab)) {
      activeTab.value = requestedTab;
    } else if (routeAffiliatePaymentRequestId.value) {
      activeTab.value = "affiliate-business";
    } else if (routeHasRelationshipLedgerHint.value) {
      activeTab.value = "relationship-ledger";
    }
    if (
      route.query.registerConstructionPayment === "1" &&
      selectedProjectId.value &&
      canRecordConstructionPayments.value
    ) {
      constructionPaymentVisible.value = true;
    }
    if (
      route.query.registerConstructionDeduction === "1" &&
      selectedProjectId.value &&
      canRecordConstructionDeductions.value
    ) {
      constructionDeductionVisible.value = true;
    }
    loadedProjectId.value = selectedProjectId.value;
    if (
      !canReadProjectOverview.value &&
      canCreateProjectExpense.value &&
      !requestedTab &&
      !routeAffiliatePaymentRequestId.value
    ) {
      activeTab.value = "operations";
    }
    syncSelectedProjectName();
    if (selectedProjectId.value) {
      await Promise.all([loadExecutiveOverview(), loadOverview()]);
    } else {
      await loadExecutiveOverview();
      message.value = requestedProject ? "指定项目已停用或无权查看，请重新选择项目" : "暂无可用项目";
    }
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载项目失败");
  } finally {
    loadingProjects.value = false;
  }
}

async function prepareProjectStatusChange() {
  if (expenseFormDirty.value) {
    if (!(await expenseLeaveGuard.requestClose())) return false;
    resetExpenseForm();
    expenseMessage.value = "";
  }
  return true;
}

async function refreshProjectStatus() {
  overviewRequestOwner.invalidate();
  overview.value = null;
  financingQuotaWorkbench.value = null;
  closeProfitWorkbench.value = null;
  projectExpenses.value = null;
  await loadProjects();
}

async function submitProject(values: Parameters<typeof createProject>[0]) {
  if (!canManageProjects.value) return;
  if (expenseFormDirty.value) {
    const confirmed = await expenseLeaveGuard.requestClose();
    if (!confirmed) return;
    resetExpenseForm();
    expenseMessage.value = "";
  }

  projectSubmitting.value = true;
  projectMessage.value = "";
  try {
    const created = await createProjectWithCapability(values);
    const nextProjects = await fetchProjects();
    projects.value = nextProjects.some((project) => project.id === created.id)
      ? nextProjects
      : [...nextProjects, created];
    selectedProjectId.value =
      projects.value.find((project) => project.id === created.id)?.id ?? created.id;
    loadedProjectId.value = selectedProjectId.value;
    projectCreateRevision.value += 1;
    projectCreateDialogVisible.value = false;
    syncSelectedProjectName();
    projectMessageTone.value = "success";
    projectMessage.value = "项目已新增";
    await loadExecutiveOverview();
    await loadOverview();
  } catch (error) {
    projectMessageTone.value = "danger";
    projectMessage.value = formatUnknownApiError(error, "新增项目失败");
  } finally {
    projectSubmitting.value = false;
  }
}

async function submitProjectName(name: string) {
  if (projectUpdating.value || !canManageProjects.value || !selectedProjectId.value) return;
  projectUpdating.value = true;
  projectMessage.value = "";
  try {
    const updated = await updateProjectWithCapability(selectedProjectId.value, {
      name: requiredText(name, "项目名称")
    });
    projects.value = projects.value.map((project) => (project.id === updated.id ? updated : project));
    selectedProjectName.value = updated.name;
    projectRenameDialogVisible.value = false;
    projectMessageTone.value = "success";
    projectMessage.value = "项目名称已保存";
    await loadExecutiveOverview();
    await loadOverview();
  } catch (error) {
    projectMessageTone.value = "danger";
    projectMessage.value = formatUnknownApiError(error, "保存项目名称失败");
  } finally {
    projectUpdating.value = false;
  }
}

async function createProjectWithCapability(body: Parameters<typeof createProject>[0]) {
  const capability = await fetchProjectCreateCapability();
  const operationAllowed = capability.availableActions.includes("create_project");
  if (!operationAllowed) throw new Error("当前用户不能新增项目");
  return createProject(body);
}

async function updateProjectWithCapability(
  projectId: string,
  body: Parameters<typeof updateProject>[1]
) {
  const capability = await fetchProjectUpdateCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("update_project");
  if (!operationAllowed) throw new Error("当前用户不能维护该项目");
  return updateProject(projectId, body);
}

async function handleProjectChange(value: string | number) {
  await requestProjectChange(String(value));
}

async function selectExecutiveProject(projectId: string) {
  await requestProjectChange(projectId);
}

async function requestProjectChange(projectId: string) {
  const previousProjectId = loadedProjectId.value;
  if (projectSwitching.value) {
    selectedProjectId.value = previousProjectId;
    return;
  }
  if (!projectId || projectId === previousProjectId) {
    selectedProjectId.value = previousProjectId || projectId;
    syncSelectedProjectName();
    return;
  }

  selectedProjectId.value = previousProjectId;
  syncSelectedProjectName();
  projectSwitching.value = true;
  try {
    const confirmed = await expenseLeaveGuard.requestClose();
    if (!confirmed) return;

    if (expenseFormDirty.value) {
      resetExpenseForm();
      expenseMessage.value = "";
    }
    selectedProjectId.value = projectId;
    loadedProjectId.value = projectId;
    expenseLedgerPage.value = 1;
    syncSelectedProjectName();
    syncOperatingRouteQuery(projectId, activeTab.value);
    await loadOverview();
  } finally {
    projectSwitching.value = false;
  }
}

async function handleOperatingTabChange(value: string | number) {
  const nextTab = String(value);
  if (nextTab === "operations" || !expenseFormDirty.value) return;

  activeTab.value = "operations";
  const confirmed = await expenseLeaveGuard.requestClose();
  if (!confirmed) return;
  resetExpenseForm();
  expenseMessage.value = "";
  activeTab.value = nextTab;
}

async function fetchReconciledProjectCloseProfitWorkbenchWithCapability(projectId: string) {
  const workbench = await fetchProjectCloseProfitWorkbench(projectId);
  const projection = workbench.projection;
  if (!projection) return workbench;
  const hasProjectionDrift = workbench.stages.some(
    (stage) =>
      stage.currentVersion?.status === "completed" &&
      stage.currentVersion.projectionFingerprint !== projection.fingerprint
  );
  if (!hasProjectionDrift || !workbench.canReconcileImpacts) return workbench;
  await reconcileProjectCloseImpactsWithCapability(projectId, projection.fingerprint);
  return fetchProjectCloseProfitWorkbench(projectId);
}

async function reconcileProjectCloseImpactsWithCapability(
  projectId: string,
  expectedProjectionFingerprint: string
) {
  const capability = await fetchProjectCloseProfitWorkbench(projectId);
  const operationAllowed = capability.canReconcileImpacts;
  if (!operationAllowed) throw new Error("当前用户不能同步项目收口影响");
  return reconcileProjectCloseImpacts(projectId, {
    expectedProjectionFingerprint,
    idempotencyKey: crypto.randomUUID(),
    basis: { summary: "页面刷新检测到新的经营记录", evidenceFileIds: [] }
  });
}

async function loadCloseProfitTabData(projectId: string) {
  if (!projectId) return;
  closeProfitLoading.value = true;
  closeProfitError.value = "";
  try {
    const workbench = await fetchReconciledProjectCloseProfitWorkbenchWithCapability(projectId);
    if (selectedProjectId.value !== projectId) return;
    closeProfitWorkbench.value = workbench;
    closeProfitLoadedForProject.value = projectId;
  } catch (error) {
    if (selectedProjectId.value !== projectId) return;
    closeProfitError.value = formatUnknownApiError(error, "读取项目收口与盈亏失败");
  } finally {
    if (selectedProjectId.value === projectId) {
      closeProfitLoading.value = false;
    }
  }
}

async function loadOperationsTabData(projectId: string) {
  if (!projectId) return;
  const selectedExpenseId = selectedExpenseRow.value?.id ?? "";
  try {
    const [
      nextUpstreamFundFacts,
      nextExpenses,
      spotCapability,
      nextFinancingQuota,
      nextParticipatingCompanies,
      nextUpstreamFundReferenceOptions,
      nextReceiptEntryDefinition
    ] = await Promise.all([
      loadOptionalProjectUpstreamFundFacts(
        projectId,
        canRecordUpstreamFunds.value,
        fetchProjectUpstreamFundFacts
      ),
      canReadProjectExpenseLedger.value
        ? fetchProjectExpenseRequests(projectId, {
            view: expenseLedgerView.value,
            page: expenseLedgerPage.value,
            pageSize: expenseLedgerPageSize
          })
        : Promise.resolve(null),
      canCreateProjectExpense.value
        ? fetchSpotProcurementCapabilities(projectId).catch(() => ({ enabled: false }))
        : Promise.resolve({ enabled: false }),
      canReadProjectOverview.value
        ? fetchProjectFinancingQuotaWorkbench(projectId)
            .then((workbench) => ({ workbench, error: "" }))
            .catch((error: unknown) => ({
              workbench: null,
              error:
                error instanceof ProjectFinancingQuotaApiError && error.status === 403
                  ? ""
                  : formatUnknownApiError(error, "读取项目垫资额度失败")
            }))
        : Promise.resolve({ workbench: null, error: "" }),
      loadParticipatingCompanyOptionsForProject(projectId),
      canRecordUpstreamFunds.value
        ? fetchProjectUpstreamFundReferenceOptions(projectId)
            .then((options) => ({ options, error: "" }))
            .catch((error: unknown) => ({
              options: null,
              error: formatUnknownApiError(error, "读取上游资金业务关联选项失败")
            }))
        : Promise.resolve({ options: null, error: "" }),
      canRequestUpstreamEntryDefinition(projectId)
        ? fetchBusinessEntryDefinition(
            "project_upstream_fund_fact",
            { scope: "project", projectId },
            { entityType: "project_upstream_fund_fact", entityId: projectId },
            "edit"
          )
            .then((definition) => ({ definition, error: "", forbidden: false }))
            .catch((error: unknown) =>
              isForbiddenError(error)
                ? { definition: null, error: "", forbidden: true }
                : {
                    definition: null,
                    error: formatUnknownApiError(error, "读取施工企业资金事实字段失败"),
                    forbidden: false
                  }
            )
        : Promise.resolve({ definition: null, error: "", forbidden: false })
    ]);
    if (selectedProjectId.value !== projectId) return;
    operationsLoadedForProject.value = projectId;
    upstreamFundFacts.value = nextUpstreamFundFacts.facts;
    upstreamFundFactsNextCursor.value = nextUpstreamFundFacts.nextCursor;
    upstreamFundFactsError.value = nextUpstreamFundFacts.error;
    participatingCompanyOptions.value = nextParticipatingCompanies.options;
    participatingCompanyError.value = nextParticipatingCompanies.error;
    upstreamFundReferenceOptions.value = nextUpstreamFundReferenceOptions.options;
    upstreamFundReferenceOptionsError.value = nextUpstreamFundReferenceOptions.error;
    receiptEntryDefinition.value = nextReceiptEntryDefinition.definition;
    receiptEntryDefinitionError.value = nextReceiptEntryDefinition.error;
    receiptEntryForbidden.value = nextReceiptEntryDefinition.forbidden;
    normalizeReceiptReferenceSelections();
    projectExpenses.value = nextExpenses;
    financingQuotaWorkbench.value = nextFinancingQuota.workbench;
    financingQuotaError.value = nextFinancingQuota.error;
    spotProcurementEnabled.value = spotCapability.enabled;
    if (
      spotCapability.enabled &&
      expenseForm.value.expenseType === "spot_purchase" &&
      !expenseFormDirty.value
    ) {
      expenseForm.value = createProjectExpenseForm("sporadic_payment");
      syncExpenseFormBaseline();
    }
    selectedExpenseRow.value = selectedExpenseId
      ? nextExpenses?.rows.find((row) => row.id === selectedExpenseId) ?? null
      : null;
  } catch {
    // Individual companion requests capture their own error states above.
  }
}

async function handleCloseProfitUpdated() {
  if (!selectedProjectId.value) return;
  closeProfitLoading.value = true;
  closeProfitError.value = "";
  try {
    closeProfitWorkbench.value = await fetchReconciledProjectCloseProfitWorkbenchWithCapability(
      selectedProjectId.value
    );
  } catch (error) {
    closeProfitError.value = formatUnknownApiError(error, "刷新项目收口与盈亏失败");
  } finally {
    closeProfitLoading.value = false;
  }
}

function go(path: string) {
  openRouteInNewTab(router, path);
}

function syncSelectedProjectName() {
  selectedProjectName.value =
    projects.value.find((project) => project.id === selectedProjectId.value)?.name ?? "";
}

async function loadExecutiveOverview() {
  if (!canViewExecutiveOverview.value || !projects.value.length) {
    executiveOverview.value = null;
    executiveMessage.value = "";
    return;
  }

  loadingExecutiveOverview.value = true;
  executiveMessage.value = "";
  try {
    const projection = await fetchProjectSetOperatingProjection(undefined, 2);
    executiveOverview.value = buildExecutiveProjectOverview(projection, projects.value);
  } catch (error) {
    executiveOverview.value = null;
    executiveMessage.value = formatUnknownApiError(error, "加载跨项目经营总览失败");
  } finally {
    loadingExecutiveOverview.value = false;
  }
}

function openOperatingProjectionExport() {
  if (!canExportOperatingProjection.value || !selectedProjectId.value) return;
  operatingProjectionExportProjectId.value = selectedProjectId.value;
  operatingProjectionExportError.value = "";
  operatingProjectionExportMessage.value = "";
  operatingProjectionExportVisible.value = true;
}

function closeOperatingProjectionExport() {
  if (operatingProjectionExportBusy.value) return;
  operatingProjectionExportVisible.value = false;
  operatingProjectionExportProjectId.value = "";
  operatingProjectionExportError.value = "";
}

function submitOperatingProjectionExport(values: { reason: string; password: string }) {
  const projectId = operatingProjectionExportProjectId.value;
  operatingProjectionExportBusy.value = true;
  operatingProjectionExportError.value = "";
  return downloadOperatingProjectionExport({
    scopeKind: "project",
    projectId,
    exportKind: operatingProjectionExportKind.value,
    occurredFrom: operatingExportFilters.value.occurredFrom,
    occurredTo: operatingExportFilters.value.occurredTo,
    rowStatus: operatingExportFilters.value.rowStatus,
    confirmationPassword: values.password
  })
    .then(() => {
      operatingProjectionExportVisible.value = false;
      operatingExportDialogVisible.value = false;
      operatingProjectionExportProjectId.value = "";
      operatingProjectionExportMessage.value = "CSV 已生成并开始下载。";
    })
    .catch((error: unknown) => {
      operatingProjectionExportError.value = formatUnknownApiError(error, "导出经营汇总明细失败");
    })
    .finally(() => {
      operatingProjectionExportBusy.value = false;
    });
}

async function loadCostAttributions(projectId: string) {
  costAttributionError.value = "";
  try {
    costAttribution.value = await fetchCostAttributions(projectId);
  } catch (error) {
    costAttribution.value = null;
    costAttributionError.value = formatUnknownApiError(error, "读取成本归属失败");
  }
}

function openCostAttributionDialog(candidate: CostAttributionCandidate) {
  costAttributionReview.value = null;
  costAttributionCandidate.value = candidate;
  costAttributionCompanyId.value = "";
  costAttributionReason.value = "";
  costAttributionError.value = "";
  costAttributionDialogVisible.value = true;
}

async function submitCostAttribution() {
  const projectId = selectedProjectId.value;
  const candidate = costAttributionCandidate.value;
  if (!projectId || !candidate) return;
  if (!costAttributionCompanyId.value) {
    costAttributionError.value = "请选择成本承担公司";
    return;
  }
  if (!costAttributionReason.value.trim()) {
    costAttributionError.value = "请填写归属确认原因";
    return;
  }
  costAttributionBusy.value = true;
  try {
    await requestCostAttribution(projectId, candidate.factId, {
      companyEntityId: costAttributionCompanyId.value,
      reason: costAttributionReason.value.trim(),
      idempotencyKey: crypto.randomUUID(),
      ...(candidate.expenseCashCostLinkId
        ? { expenseCashCostLinkId: candidate.expenseCashCostLinkId }
        : {})
    });
    costAttributionDialogVisible.value = false;
    await loadCostAttributions(projectId);
  } catch (error) {
    costAttributionError.value = formatUnknownApiError(error, "发起成本归属确认失败");
  } finally {
    costAttributionBusy.value = false;
  }
}

function openCostAttributionReview(
  row: CostAttributionConfirmation,
  decision: "confirm" | "return"
) {
  costAttributionReview.value = row;
  costAttributionReviewDecision.value = decision;
  costAttributionReviewReason.value = "";
  costAttributionReviewPassword.value = "";
  costAttributionError.value = "";
  costAttributionDialogVisible.value = true;
}

async function submitCostAttributionReview() {
  const projectId = selectedProjectId.value;
  const row = costAttributionReview.value;
  if (!projectId || !row) return;
  if (costAttributionReviewDecision.value === "return" && !costAttributionReviewReason.value.trim()) {
    costAttributionError.value = "请填写退回原因";
    return;
  }
  const selfReview = row.requestedByUserId === auth.user?.id;
  if (
    selfReview &&
    (!costAttributionReviewReason.value.trim() || !costAttributionReviewPassword.value.trim())
  ) {
    costAttributionError.value = "本人发起后自审须填写原因并确认本人密码";
    return;
  }
  costAttributionBusy.value = true;
  try {
    await reviewCostAttribution(projectId, row.id, {
      decision: costAttributionReviewDecision.value,
      revision: row.revision,
      ...(costAttributionReviewReason.value.trim()
        ? { reason: costAttributionReviewReason.value.trim() }
        : {}),
      ...(costAttributionReviewPassword.value
        ? { password: costAttributionReviewPassword.value }
        : {})
    });
    costAttributionDialogVisible.value = false;
    costAttributionReview.value = null;
    await loadCostAttributions(projectId);
  } catch (error) {
    costAttributionError.value = formatUnknownApiError(error, "确认成本归属失败");
  } finally {
    costAttributionBusy.value = false;
  }
}

async function loadOverview() {
  overviewAbortController?.abort();
  const controller = new AbortController();
  overviewAbortController = controller;
  const requestOwner = overviewRequestOwner.begin();
  const projectId = selectedProjectId.value;
  const selectedExpenseId = selectedExpenseRow.value?.id ?? "";
  visitedTabs.value = new Set([activeTab.value]);
  operationsLoadedForProject.value = "";
  closeProfitLoadedForProject.value = "";
  overview.value = null;
  upstreamFundFacts.value = [];
  upstreamFundFactsNextCursor.value = null;
  upstreamFundFactsLoadingMore.value = false;
  participatingCompanyOptions.value = [];
  upstreamFundReferenceOptions.value = null;
  projectExpenses.value = null;
  financingQuotaWorkbench.value = null;
  financingQuotaError.value = "";
  closeProfitWorkbench.value = null;
  closeProfitError.value = "";
  const shouldLoadOperations = activeTab.value === "operations" || !canReadProjectOverview.value;
  const shouldLoadCloseProfit = activeTab.value === "close-profit";
  closeProfitLoading.value = shouldLoadCloseProfit;
  spotProcurementEnabled.value = false;
  receiptMessage.value = "";
  receiptOpeningRequiredError.value = false;
  upstreamReceiptPassword.value = "";
  receiptEntryDefinition.value = null;
  receiptEntryDefinitionError.value = "";
  receiptEntryForbidden.value = false;
  receiptEntryErrors.value = [];
  participatingCompanyError.value = "";
  upstreamFundFactsError.value = "";
  upstreamFundReferenceOptionsError.value = "";
  expenseMessage.value = "";
  expenseActionMessage.value = "";
  if (!projectId) {
    overview.value = null;
    selectedExpenseRow.value = null;
    loadingOverview.value = false;
    closeProfitLoading.value = false;
    return;
  }

  loadingOverview.value = true;
  message.value = "";
  const costAttributionTask =
    canReadCostAttribution.value ||
    canRequestCostAttribution.value ||
    canReviewCostAttribution.value
      ? loadCostAttributions(projectId)
      : Promise.resolve();
  try {
    const companionRequests = shouldLoadOperations
      ? Promise.all([
          loadOptionalProjectUpstreamFundFacts(
            projectId,
            canRecordUpstreamFunds.value,
            fetchProjectUpstreamFundFacts
          ),
          canReadProjectExpenseLedger.value
            ? fetchProjectExpenseRequests(projectId, {
                view: expenseLedgerView.value,
                page: expenseLedgerPage.value,
                pageSize: expenseLedgerPageSize
              })
            : Promise.resolve(null),
          canCreateProjectExpense.value
            ? fetchSpotProcurementCapabilities(projectId).catch(() => ({ enabled: false }))
            : Promise.resolve({ enabled: false }),
          canReadProjectOverview.value
            ? fetchProjectFinancingQuotaWorkbench(projectId)
                .then((workbench) => ({ workbench, error: "" }))
                .catch((error: unknown) => ({
                  workbench: null,
                  error:
                    error instanceof ProjectFinancingQuotaApiError && error.status === 403
                      ? ""
                      : formatUnknownApiError(error, "读取项目垫资额度失败")
                }))
            : Promise.resolve({ workbench: null, error: "" }),
          loadParticipatingCompanyOptionsForProject(projectId),
          canRecordUpstreamFunds.value
            ? fetchProjectUpstreamFundReferenceOptions(projectId)
                .then((options) => ({ options, error: "" }))
                .catch((error: unknown) => ({
                  options: null,
                  error: formatUnknownApiError(error, "读取上游资金业务关联选项失败")
                }))
            : Promise.resolve({ options: null, error: "" }),
          canRequestUpstreamEntryDefinition(projectId)
            ? fetchBusinessEntryDefinition(
                "project_upstream_fund_fact",
                { scope: "project", projectId },
                { entityType: "project_upstream_fund_fact", entityId: projectId },
                "edit"
              )
                .then((definition) => ({ definition, error: "", forbidden: false }))
                .catch((error: unknown) =>
                  isForbiddenError(error)
                    ? { definition: null, error: "", forbidden: true }
                    : {
                        definition: null,
                        error: formatUnknownApiError(error, "读取施工企业资金事实字段失败"),
                        forbidden: false
                      }
                )
            : Promise.resolve({ definition: null, error: "", forbidden: false })
        ])
      : Promise.resolve([
          { facts: [] as ProjectUpstreamFundFactReadModel[], nextCursor: null as string | null, error: "" },
          null,
          { enabled: false },
          { workbench: null, error: "" },
          { options: [] as ProjectParticipatingCompanyOption[], error: "" },
          { options: null, error: "" },
          { definition: null, error: "", forbidden: false }
        ] as const);
    let nextOverview: ProjectOperatingOverviewReadModel | null = null;
    let overviewError = "";
    if (canReadProjectOverview.value) {
      try {
        nextOverview = await fetchProjectOperatingOverview(projectId);
      } catch (error: unknown) {
        overviewError = formatUnknownApiError(error, "加载项目经营数据失败");
      }
    }
    const [
      nextUpstreamFundFacts,
      nextExpenses,
      spotCapability,
      nextFinancingQuota,
      nextParticipatingCompanies,
      nextUpstreamFundReferenceOptions,
      nextReceiptEntryDefinition
    ] = await companionRequests;
    let closeProfitResult: { workbench: ProjectCloseProfitWorkbenchReadModel | null; error: string } = {
      workbench: null,
      error: ""
    };
    if (shouldLoadCloseProfit) {
      const nextCloseProfit = await fetchReconciledProjectCloseProfitWorkbenchWithCapability(projectId)
        .then((workbench) => ({ workbench, error: "" }))
        .catch((error: unknown) => ({
          workbench: null,
          error: formatUnknownApiError(error, "读取项目收口与盈亏失败")
        }));
      closeProfitResult = nextCloseProfit;
    }
    await costAttributionTask;
    if (
      !controller.signal.aborted &&
      overviewRequestOwner.isCurrent(requestOwner) &&
      selectedProjectId.value === projectId
    ) {
      overview.value = nextOverview;
      message.value = overviewError;
      if (shouldLoadOperations) {
        operationsLoadedForProject.value = projectId;
        upstreamFundFacts.value = nextUpstreamFundFacts.facts;
        upstreamFundFactsNextCursor.value = nextUpstreamFundFacts.nextCursor;
        upstreamFundFactsError.value = nextUpstreamFundFacts.error;
        participatingCompanyOptions.value = nextParticipatingCompanies.options;
        participatingCompanyError.value = nextParticipatingCompanies.error;
        upstreamFundReferenceOptions.value = nextUpstreamFundReferenceOptions.options;
        upstreamFundReferenceOptionsError.value = nextUpstreamFundReferenceOptions.error;
        receiptEntryDefinition.value = nextReceiptEntryDefinition.definition;
        receiptEntryDefinitionError.value = nextReceiptEntryDefinition.error;
        receiptEntryForbidden.value = nextReceiptEntryDefinition.forbidden;
        normalizeReceiptReferenceSelections();
        projectExpenses.value = nextExpenses;
        financingQuotaWorkbench.value = nextFinancingQuota.workbench;
        financingQuotaError.value = nextFinancingQuota.error;
        spotProcurementEnabled.value = spotCapability.enabled;
        if (
          spotCapability.enabled &&
          expenseForm.value.expenseType === "spot_purchase" &&
          !expenseFormDirty.value
        ) {
          expenseForm.value = createProjectExpenseForm("sporadic_payment");
          syncExpenseFormBaseline();
        }
        selectedExpenseRow.value = selectedExpenseId
          ? nextExpenses?.rows.find((row) => row.id === selectedExpenseId) ?? null
          : null;
      }
      if (shouldLoadCloseProfit) {
        closeProfitLoadedForProject.value = projectId;
        closeProfitWorkbench.value = closeProfitResult.workbench;
        closeProfitError.value = closeProfitResult.error;
        closeProfitLoading.value = false;
      }
      if (!nextOverview && nextFinancingQuota.workbench && activeTab.value === "overview") {
        activeTab.value = "operations";
      }
    }
  } catch (error) {
    if (
      overviewRequestOwner.isCurrent(requestOwner) &&
      selectedProjectId.value === projectId
    ) {
      overview.value = null;
      upstreamFundFacts.value = [];
      upstreamFundFactsNextCursor.value = null;
      financingQuotaWorkbench.value = null;
      financingQuotaError.value = "";
      closeProfitWorkbench.value = null;
      closeProfitError.value = "";
      closeProfitLoading.value = false;
      selectedExpenseRow.value = null;
      message.value = formatUnknownApiError(error, "加载项目经营数据失败");
    }
  } finally {
    if (
      overviewRequestOwner.isCurrent(requestOwner) &&
      selectedProjectId.value === projectId
    ) {
      loadingOverview.value = false;
      closeProfitLoading.value = false;
    }
  }
}

async function loadMoreUpstreamFundFacts() {
  const projectId = selectedProjectId.value;
  const cursor = upstreamFundFactsNextCursor.value;
  if (!projectId || !cursor || upstreamFundFactsLoadingMore.value) return;
  upstreamFundFactsLoadingMore.value = true;
  upstreamFundFactsError.value = "";
  try {
    const next = await fetchProjectUpstreamFundFacts(projectId, {
      cursor,
      pageSize: 50
    });
    if (
      selectedProjectId.value !== projectId ||
      upstreamFundFactsNextCursor.value !== cursor
    ) {
      return;
    }
    const existingIds = new Set(upstreamFundFacts.value.map((fact) => fact.id));
    upstreamFundFacts.value.push(...next.items.filter((fact) => !existingIds.has(fact.id)));
    upstreamFundFactsNextCursor.value = next.page.nextCursor;
  } catch (error) {
    if (selectedProjectId.value === projectId) {
      upstreamFundFactsError.value = formatUnknownApiError(error, "读取更多上游资金明细失败");
    }
  } finally {
    if (selectedProjectId.value === projectId) {
      upstreamFundFactsLoadingMore.value = false;
    }
  }
}

function handleFinancingQuotaUpdated(nextWorkbench: ProjectFinancingQuotaWorkbenchReadModel) {
  if (nextWorkbench.project.id !== selectedProjectId.value) return;
  financingQuotaWorkbench.value = nextWorkbench;
  financingQuotaError.value = "";
}

const expenseSubmitDialogVisible = ref(false);
const expenseSubmitDialogError = ref("");

const expenseSubmitConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const form = expenseForm.value;
  const typeLabel =
    visibleExpenseTypeOptions.value.find((option) => option.value === form.expenseType)?.label ??
    form.expenseType;
  const projectLabel =
    overview.value?.project.name ||
    projects.value.find((item) => item.id === selectedProjectId.value)?.name ||
    "";
  return buildExpenseSubmitConfirmFacts({ form, typeLabel, projectLabel });
});

function openExpenseSubmitConfirm() {
  if (expenseSubmitting.value) return;
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setExpenseError("请先选择项目");
    return;
  }
  expenseMessage.value = "";
  expenseSubmitDialogError.value = "";
  try {
    const form = expenseForm.value;
    requiredText(form.code, "支出单号");
    const isSpotPurchase = form.expenseType === "spot_purchase";
    requiredText(form.paymentSubject, isSpotPurchase ? "采购事项" : "付款主体");
    requiredText(form.reason, isSpotPurchase ? "采购用途" : "付款事由");
    parseYuanToCents(form.amountYuan, isSpotPurchase ? "预算金额" : "申请金额");
    if (isSpotPurchase) {
      requiredText(form.counterpartyName, "供应商");
      if (!form.attachmentFile) {
        throw new Error("请上传零星采购附件");
      }
    }
    expenseSubmitDialogVisible.value = true;
  } catch (error) {
    setExpenseError(formatUnknownApiError(error, "请完善项目支出必填信息"));
  }
}

async function submitProjectExpense() {
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setExpenseError("请先选择项目");
    return;
  }

  expenseSubmitting.value = true;
  expenseMessage.value = "";
  expenseSubmitDialogError.value = "";
  try {
    const form = expenseForm.value;
    const code = requiredText(form.code, "支出单号");
    const isSpotPurchase = form.expenseType === "spot_purchase";
    const paymentSubject = requiredText(form.paymentSubject, isSpotPurchase ? "采购事项" : "付款主体");
    const reason = requiredText(form.reason, isSpotPurchase ? "采购用途" : "付款事由");
    const requestedAmountCents = parseYuanToCents(
      form.amountYuan,
      isSpotPurchase ? "预算金额" : "申请金额"
    );
    if (isSpotPurchase) {
      requiredText(form.counterpartyName, "供应商");
      if (!form.attachmentFile) {
        throw new Error("请上传零星采购附件");
      }
    }
    const attachmentFileId = form.attachmentFile
      ? (await uploadProjectExpenseAttachmentWithCapability(projectId, form.attachmentFile)).id
      : undefined;
    await createProjectExpenseRequestWithCapability(projectId, {
      code,
      expenseType: form.expenseType,
      expenseSubtype: form.expenseSubtype,
      paymentSubject,
      reason,
      requestedAmountCents,
      paymentMethod: form.paymentMethod,
      counterpartyName: form.counterpartyName.trim() || undefined,
      counterpartyAccountName: form.counterpartyAccountName.trim() || undefined,
      counterpartyBankName: form.counterpartyBankName.trim() || undefined,
      counterpartyBankAccount: form.counterpartyBankAccount.trim() || undefined,
      attachmentFileId
    });
    const confirmedIds = extractUploadRequestKeys(expenseAttachmentFiles.value);
    expenseAttachmentFiles.value = [];
    void expenseAttachmentPickerRef.value?.removeConfirmed(confirmedIds);
    expenseSubmitDialogVisible.value = false;
    expenseForm.value = createProjectExpenseForm(form.expenseType);
    syncExpenseFormBaseline();
    expenseLedgerView.value = "formal_ledger";
    expenseLedgerPage.value = 1;
    await loadOverview();
    expenseMessageTone.value = "success";
    expenseMessage.value = "项目支出已提交审批，资金占用已刷新。";
  } catch (error) {
    const errorText = formatUnknownApiError(error, "提交项目支出失败");
    expenseSubmitDialogError.value = errorText;
    setExpenseError(errorText);
  } finally {
    expenseSubmitting.value = false;
  }
}

async function createProjectExpenseRequestWithCapability(
  projectId: string,
  body: Parameters<typeof createProjectExpenseRequest>[1]
) {
  const capability = await fetchProjectExpenseCreateCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("create_project_expense_request");
  if (!operationAllowed) throw new Error("当前用户不能提交该项目支出申请");
  return createProjectExpenseRequest(projectId, body);
}

async function uploadProjectExpenseAttachmentWithCapability(projectId: string, file: File) {
  const capability = await fetchProjectExpenseCreateCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("create_project_expense_request");
  if (!operationAllowed) throw new Error("当前用户不能上传该项目支出附件");
  return uploadProjectExpensePrivateFile(projectId, file, file.name);
}

async function loadProjectExpenses() {
  const projectId = selectedProjectId.value;
  if (!projectId || !canReadProjectExpenseLedger.value) return;
  expenseLedgerLoading.value = true;
  expenseMessage.value = "";
  try {
    projectExpenses.value = await fetchProjectExpenseRequests(projectId, {
      view: expenseLedgerView.value,
      page: expenseLedgerPage.value,
      pageSize: expenseLedgerPageSize
    });
    selectedExpenseRow.value = null;
  } catch (error) {
    projectExpenses.value = null;
    setExpenseError(formatUnknownApiError(error, "读取项目支出台账失败，请重试。"));
  } finally {
    expenseLedgerLoading.value = false;
  }
}

function handleExpenseLedgerViewUpdate(view: DraftLedgerView) {
  expenseLedgerView.value = view;
  expenseLedgerPage.value = 1;
  void loadProjectExpenses();
}

function changeExpenseLedgerPage(page: number) {
  expenseLedgerPage.value = page;
  void loadProjectExpenses();
}

async function discardExpenseFilling() {
  const confirmed = await expenseLeaveGuard.requestClose();
  if (!confirmed) return;
  resetExpenseForm();
  expenseMessage.value = "";
}

function resolveExpenseLeave(decision: boolean) {
  expenseLeaveDialogVisible.value = false;
  const resolve = resolvePendingExpenseLeave;
  resolvePendingExpenseLeave = null;
  resolve?.(decision);
}

function resetExpenseForm() {
  expenseForm.value = createProjectExpenseForm();
  expenseAttachmentFiles.value = [];
  syncExpenseFormBaseline();
}

function syncExpenseFormBaseline() {
  expenseFormBaseline.value = projectExpenseFormSnapshot(expenseForm.value);
}

const directUpstreamReceipt = computed(
  () =>
    receiptForm.value.factType === "affiliate_remittance_to_company" ||
    receiptForm.value.factType === "owner_payment_to_company" ||
    (receiptForm.value.basisType === "written" &&
      receiptForm.value.factType === "owner_payment_to_affiliate")
);
type ReceiptSubmissionBody = Omit<
  Parameters<typeof recordProjectUpstreamFundFact>[1],
  "confirmationPassword"
>;
const upstreamReceiptAttempts = reactive(new Map<string, ReceiptSubmissionBody>());
const pendingReceiptAttempt = computed(() => {
  const actorId = auth.user?.id;
  const projectId = selectedProjectId.value;
  return actorId && projectId
    ? upstreamReceiptAttempts.get(JSON.stringify([actorId, projectId]))
    : undefined;
});

async function submitReceipt() {
  if (receiptSubmitting.value || !canWriteCurrentProjectUpstreamFunds.value) return;
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setReceiptError("请先选择项目");
    return;
  }

  const actorId = auth.user?.id;
  if (!actorId) {
    setReceiptError("请登录后登记上游资金");
    return;
  }
  const attemptKey = JSON.stringify([actorId, projectId]);
  const previousAttempt = upstreamReceiptAttempts.get(attemptKey);
  receiptSubmitting.value = true;
  receiptMessage.value = "";
  receiptOpeningRequiredError.value = false;
  try {
    const form = receiptForm.value;
    const isUpwardRemittance = form.factType === "affiliate_remittance_to_company";
    const isOwnerDirectReceipt = form.factType === "owner_payment_to_company";
    const isFundLinkedReceipt = isUpwardRemittance || isOwnerDirectReceipt;
    if (isFundLinkedReceipt && !canRecordUpwardRemittance.value) {
      throw new Error(
        isOwnerDirectReceipt
          ? "仅出纳或财务主管可核实办理业主直接付款到我方对公账户"
          : "仅出纳或财务主管可核实办理施工企业向我方转款"
      );
    }
    const confirmActualReceipt = directUpstreamReceipt.value;
    const password =
      confirmActualReceipt || previousAttempt
        ? requiredText(upstreamReceiptPassword.value, "本人登录密码")
        : undefined;
    if (previousAttempt) {
      await recordProjectUpstreamFundFactWithCapability(projectId, {
        ...previousAttempt,
        confirmationPassword: password
      });
      upstreamReceiptAttempts.delete(attemptKey);
      if (
        previousAttempt.factType === "affiliate_remittance_to_company" ||
        previousAttempt.factType === "owner_payment_to_company"
      ) {
        await upwardRemittanceLinkage.refreshContext();
      }
      await loadOverview();
      finishReceiptSubmission(
        previousAttempt.factType,
        true,
        previousAttempt.fundOpeningTreatment
      );
      return;
    }
    if (!receiptEntryDefinition.value) {
      throw new Error(
        receiptEntryDefinitionError.value ||
          (isSelfOperatedProject.value ? "业主直接收款字段尚未就绪" : "施工企业资金事实字段尚未就绪")
      );
    }
    const validation = await validateProjectUpstreamFundDraftWithDefinition(
      projectId,
      receiptEntryPayload.value,
      receiptEntryDefinition.value.version
    );
    receiptEntryErrors.value = validation.errors;
    if (!validation.valid) {
      throw new Error(
        isSelfOperatedProject.value
          ? "请先修正业主直接收款表单中的填写问题"
          : "请先修正施工企业资金事实中的填写问题"
      );
    }
    if (isFundLinkedReceipt) {
      if (!upwardRemittanceLinkage.canSubmit.value) {
        throw new Error(
          upwardRemittanceLinkage.blockingReason.value ||
            "请先核对收款公司资金账户期初及到账口径后再提交"
        );
      }
    } else if (form.basisType === "written" && !form.voucherFile) {
      throw new Error("书面依据的上游资金事实必须上传依据文件");
    }
    const occurredAt = requiredText(form.occurredAt, "发生日期");
    const amountCents = parseYuanToCents(form.amountYuan, isOwnerDirectReceipt ? "业主收款金额" : "上游资金金额");
    const counterpartyName = requiredText(form.counterpartyName, isOwnerDirectReceipt ? "付款业主名称" : "交易对方");
    const evidenceReference = isFundLinkedReceipt
      ? requiredText(form.evidenceReference, "实际到账核对文字依据")
      : undefined;
    const resolvedCompanyEntityId = isOwnerDirectReceipt
      ? (form.companyEntityId || generalContractorCompany.value?.companyEntityId || "")
      : form.companyEntityId;
    const evidenceFileId = form.voucherFile
      ? (await uploadProjectUpstreamFundEvidenceWithCapability(projectId, form.voucherFile)).id
      : undefined;
    const body: ReceiptSubmissionBody = {
      factType: form.factType,
      bankObservationReference:
        isFundLinkedReceipt && form.bankObservationReference.trim()
          ? form.bankObservationReference.trim()
          : undefined,
      basisType: isFundLinkedReceipt ? "written" : form.basisType,
      occurredAt,
      amountCents,
      counterpartyName,
      ...((form.factType === "owner_payment_to_affiliate" || isOwnerDirectReceipt) &&
      form.upstreamSettlementId.trim()
        ? { upstreamSettlementId: form.upstreamSettlementId.trim() }
        : {}),
      ...(resolvedCompanyEntityId ? { companyEntityId: resolvedCompanyEntityId } : {}),
      ...(isFundLinkedReceipt
        ? {
            evidenceReference,
            fundOpeningTreatment: form.fundOpeningTreatment
          }
        : {}),
      ...(isUpwardRemittance
        ? {
            affiliateCompanyContractId: requiredText(
              form.affiliateCompanyContractId,
              "施工企业—我方合同"
            ),
            ...(form.affiliateSettlementFactId.trim()
              ? { affiliateSettlementFactId: form.affiliateSettlementFactId.trim() }
              : {}),
            ...(form.invoiceRecordId.trim()
              ? { invoiceRecordId: form.invoiceRecordId.trim() }
              : {})
          }
        : {}),
      ...(form.factType === "affiliate_deduction"
        ? { deductionCategory: form.deductionCategory }
        : {}),
      description: form.description.trim() || undefined,
      evidenceFileId,
      idempotencyKey: crypto.randomUUID(),
      ...(confirmActualReceipt ? { confirmedReceipt: true } : {})
    };
    if (confirmActualReceipt) upstreamReceiptAttempts.set(attemptKey, body);
    await recordProjectUpstreamFundFactWithCapability(projectId, {
      ...body,
      ...(confirmActualReceipt ? { confirmationPassword: password } : {})
    });
    if (confirmActualReceipt) upstreamReceiptAttempts.delete(attemptKey);
    if (isFundLinkedReceipt) {
      await upwardRemittanceLinkage.refreshContext();
    }
    await loadOverview();
    finishReceiptSubmission(form.factType, confirmActualReceipt, body.fundOpeningTreatment);
  } catch (error) {
    if (
      error instanceof CoreFlowApiError &&
      error.code === "FUND_ACCOUNT_OPENING_REQUIRED"
    ) {
      receiptOpeningRequiredError.value = true;
      void upwardRemittanceLinkage.refreshContext();
    }
    if (
      !previousAttempt &&
      error instanceof Error &&
      "status" in error &&
      (error.status === 400 ||
        error.status === 401 ||
        error.status === 403 ||
        error.status === 404 ||
        error.status === 409)
    ) {
      upstreamReceiptAttempts.delete(attemptKey);
    }
    setReceiptError(
      formatUnknownApiError(
        error,
        isSelfOperatedProject.value ? "登记业主直接收款失败" : "登记上游资金事实失败"
      )
    );
  } finally {
    receiptSubmitting.value = false;
  }
}

function finishReceiptSubmission(
  factType: Parameters<typeof recordProjectUpstreamFundFact>[1]["factType"],
  confirmed: boolean,
  openingTreatment?: "post_opening_add" | "included_in_opening"
) {
  const confirmedIds = extractUploadRequestKeys(receiptVoucherFiles.value);
  receiptVoucherFiles.value = [];
  void operationsTabRef.value?.clearReceiptVoucherPicker(confirmedIds);
  upstreamReceiptPassword.value = "";
  const nextDefaultFactType = isSelfOperatedProject.value
    ? "owner_payment_to_company"
    : !canRecordUpwardRemittance.value && factType === "affiliate_remittance_to_company"
      ? "owner_payment_to_affiliate"
      : factType;
  receiptForm.value = createReceiptForm(nextDefaultFactType);
  if (isSelfOperatedProject.value && generalContractorCompany.value?.companyEntityId) {
    receiptForm.value.companyEntityId = generalContractorCompany.value.companyEntityId;
  }
  receiptMessageTone.value = "success";
  if (factType === "unreconciled_receipt_difference") {
    receiptMessage.value = "到账差额已进入待核对，不会自动生成扣款或成本。";
  } else if (!confirmed) {
    receiptMessage.value = "上游资金事实已保存待独立确认。";
  } else if (factType === "owner_payment_to_affiliate") {
    receiptMessage.value = "业主实际付款已登记。未结算部分计为预付款。";
  } else if (factType === "owner_payment_to_company") {
    receiptMessage.value =
      openingTreatment === "included_in_opening"
        ? "业主直接付款历史到账已一步确认生效（已含当前核对余额，不重复加余额）。"
        : "业主直接付款已核实到账并一步生效，我方总包公司账户余额与项目可用资金已同步增加。";
  } else if (openingTreatment === "included_in_opening") {
    receiptMessage.value =
      "施工企业转我方历史到账已一步确认生效（已含当前核对余额，不重复加余额）。";
  } else {
    receiptMessage.value =
      "施工企业转我方已核实到账并一步生效，收款公司账户余额与项目资金池已同步增加。";
  }
}

function handleRemittanceCompanyChange() {
  receiptForm.value.affiliateCompanyContractId = "";
  receiptForm.value.affiliateSettlementFactId = "";
  receiptForm.value.invoiceRecordId = "";
  if (receiptForm.value.factType === "affiliate_remittance_to_company") {
    const company = participatingCompanyOptions.value.find(
      (option) => option.id === receiptForm.value.companyEntityId
    );
    receiptForm.value.counterpartyName = company?.name ?? "";
  }
}

function handleAffiliateCompanyContractChange() {
  receiptForm.value.invoiceRecordId = "";
  const contract = upstreamFundReferenceOptions.value?.affiliateCompanyContracts.find(
    (option) => option.id === receiptForm.value.affiliateCompanyContractId
  );
  if (!contract) {
    receiptForm.value.affiliateSettlementFactId = "";
    return;
  }
  receiptForm.value.companyEntityId = contract.companyEntityId;
  receiptForm.value.counterpartyName = contract.companyEntityNameSnapshot;
  receiptForm.value.affiliateSettlementFactId =
    affiliateSettlementSelectOptions.value[0]?.value ?? "";
}

function normalizeReceiptReferenceSelections() {
  const options = upstreamFundReferenceOptions.value;
  if (!options) {
    receiptForm.value.affiliateCompanyContractId = "";
    receiptForm.value.affiliateSettlementFactId = "";
    receiptForm.value.invoiceRecordId = "";
    receiptForm.value.upstreamSettlementId = "";
    return;
  }
  if (
    !options.affiliateCompanyContracts.some(
      (contract) => contract.id === receiptForm.value.affiliateCompanyContractId
    )
  ) {
    receiptForm.value.affiliateCompanyContractId = "";
    receiptForm.value.affiliateSettlementFactId = "";
    receiptForm.value.invoiceRecordId = "";
  }
  receiptForm.value.affiliateSettlementFactId = receiptForm.value.affiliateCompanyContractId
    ? (affiliateSettlementSelectOptions.value[0]?.value ?? "")
    : "";
  if (
    !invoiceRecordSelectOptions.value.some(
      (invoice) => invoice.value === receiptForm.value.invoiceRecordId
    )
  ) {
    receiptForm.value.invoiceRecordId = "";
  }
  if (
    !options.upstreamSettlements.some(
      (settlement) => settlement.id === receiptForm.value.upstreamSettlementId
    )
  ) {
    receiptForm.value.upstreamSettlementId = "";
  }
}

async function recordProjectUpstreamFundFactWithCapability(
  projectId: string,
  body: Parameters<typeof recordProjectUpstreamFundFact>[1]
) {
  const capability = await fetchProjectUpstreamFundRecordCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_upstream_fund_fact");
  if (!operationAllowed) throw new Error("当前用户不能登记该项目上游资金事实");
  return recordProjectUpstreamFundFact(projectId, body);
}

async function validateProjectUpstreamFundDraftWithDefinition(
  projectId: string,
  payload: BusinessEntryDraftPayload,
  expectedRevision: number
) {
  const definition = await readFreshProjectUpstreamFundDefinition(projectId);
  assertFreshProjectUpstreamFundDefinition(definition, expectedRevision);
  return validateBusinessEntryDraft(
    { scope: "project", projectId },
    { ...payload, definitionVersion: definition.version },
    "edit"
  );
}

async function readFreshProjectUpstreamFundDefinition(projectId: string) {
  return fetchBusinessEntryDefinition(
    "project_upstream_fund_fact",
    { scope: "project", projectId },
    { entityType: "project_upstream_fund_fact", entityId: projectId },
    "edit"
  );
}

function assertFreshProjectUpstreamFundDefinition(
  candidate: BusinessEntrySceneDefinition & { entityId?: string; revision?: number },
  expectedRevision: number
) {
  if (
    candidate.key !== "project_upstream_fund_fact" ||
    (candidate.entityId ?? candidate.entityType) !== "project_upstream_fund_fact" ||
    (candidate.revision ?? candidate.version) !== expectedRevision
  ) {
    throw new Error("施工企业资金事实填写规则已变化，请刷新后重试");
  }
}

async function uploadProjectUpstreamFundEvidenceWithCapability(projectId: string, file: File) {
  const capability = await fetchProjectUpstreamFundRecordCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_upstream_fund_fact");
  if (!operationAllowed) throw new Error("当前用户不能上传该上游资金依据");
  return uploadProjectUpstreamFundPrivateFile(projectId, file, file.name);
}

function canConfirmUpstreamFundFact(fact: ProjectUpstreamFundFactReadModel) {
  if (fact.status !== "pending_confirm") return false;
  if (isAccountantReadonly.value) return false;
  const roles = auth.user?.roleKeys ?? [];
  if (
    fact.factType === "affiliate_remittance_to_company" ||
    fact.factType === "owner_payment_to_company"
  ) {
    return roles.includes("finance_director");
  }
  return fact.basisType === "oral"
    ? roles.includes("finance_director")
    : roles.some((role) => role === "finance_accountant" || role === "finance_director");
}

function openUpstreamFundConfirmation(fact: ProjectUpstreamFundFactReadModel) {
  selectedUpstreamFundFact.value = fact;
  upstreamFundConfirmationError.value = "";
  upstreamFundConfirmationVisible.value = true;
}

function closeUpstreamFundConfirmation() {
  if (upstreamFundConfirmationBusy.value) return;
  upstreamFundConfirmationVisible.value = false;
  selectedUpstreamFundFact.value = null;
  upstreamFundConfirmationError.value = "";
}

async function submitUpstreamFundConfirmation(values: { reason: string; password: string }) {
  const projectId = selectedProjectId.value;
  const fact = selectedUpstreamFundFact.value;
  if (!projectId || !fact) return;
  upstreamFundConfirmationBusy.value = true;
  upstreamFundConfirmationError.value = "";
  try {
    await confirmProjectUpstreamFundFactWithCapability(projectId, fact.id, {
      confirmationPassword: values.password,
      confirmationActionId: crypto.randomUUID()
    });
    upstreamFundConfirmationVisible.value = false;
    selectedUpstreamFundFact.value = null;
    await loadOverview();
    receiptMessageTone.value = "success";
    receiptMessage.value = "上游资金事实已确认，并冻结确认人的手写签名版本。";
  } catch (error) {
    upstreamFundConfirmationError.value = formatUnknownApiError(error, "确认上游资金事实失败");
  } finally {
    upstreamFundConfirmationBusy.value = false;
  }
}

async function confirmProjectUpstreamFundFactWithCapability(
  projectId: string,
  fundFactId: string,
  body: Parameters<typeof confirmProjectUpstreamFundFact>[2]
) {
  const capability = await fetchProjectUpstreamFundConfirmationCapability(projectId, fundFactId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("上游资金事实已变化，请刷新后重试");
  const matchesRequestedFact = capability.fundFactId === fundFactId;
  if (!matchesRequestedFact) throw new Error("上游资金事实已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("confirm_upstream_fund_fact");
  if (!operationAllowed) throw new Error("当前用户不能确认该上游资金事实");
  return confirmProjectUpstreamFundFact(projectId, fundFactId, body);
}

function selectExpenseRow(row: ProjectExpenseRow) {
  selectedExpenseRow.value = row;
  expenseActionForm.value = createProjectExpenseActionForm();
  expenseActionMessage.value = "";
}

function clearSelectedExpenseRow() {
  selectedExpenseRow.value = null;
  expenseActionForm.value = createProjectExpenseActionForm();
  expenseActionMessage.value = "";
}

function syncExpenseSubtype() {
  const options = subtypeOptionsFor(expenseForm.value.expenseType);
  if (!options.some((option) => option.value === expenseForm.value.expenseSubtype)) {
    expenseForm.value.expenseSubtype = options[0].value;
  }
}

function expenseStatusLabel(status: string) {
  const labels: Record<string, string> = {
    approval_pending: "审批中",
    withdrawn: "已撤回",
    rejected: "已驳回",
    approved_pending_payment: "已批待付款",
    partially_paid: "部分付款",
    paid: "已付款",
    voided: "已作废",
    payment_blocked: "付款阻断"
  };
  return labels[status] ?? "状态待确认";
}

function canRecordPurchaseExecution(row: ProjectExpenseRow) {
  return (
    row.expenseType === "spot_purchase" &&
    row.status === "approved_pending_payment" &&
    !row.isPurchaseExecuted
  );
}

const purchaseExecutionConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const row = selectedExpenseRow.value;
  if (!row) return [];
  const facts: SensitiveActionFact[] = [
    { label: "支出单号", value: row.code },
    { label: "采购事项", value: row.paymentSubject },
    { label: "已批金额", value: formatCents(row.approvedAmountCents), emphasis: true },
    { label: "采购执行日期", value: expenseActionForm.value.purchaseExecutedAt || "—" }
  ];
  if (expenseActionForm.value.purchaseExecutionNote.trim()) {
    facts.push({ label: "执行备注", value: expenseActionForm.value.purchaseExecutionNote.trim() });
  }
  return facts;
});

function openPurchaseExecutionConfirm() {
  if (!selectedExpenseRow.value || expenseActionBusy.value !== "") return;
  expenseActionMessage.value = "";
  purchaseExecutionConfirmError.value = "";
  if (!expenseActionForm.value.purchaseExecutedAt.trim()) {
    setExpenseActionError("请填写采购执行日期");
    return;
  }
  purchaseExecutionConfirmVisible.value = true;
}

async function confirmExpensePurchaseExecution(values: { password: string }) {
  purchaseExecutionConfirmError.value = "";
  expenseActionForm.value.purchaseExecutionPassword = values.password;
  await submitExpensePurchaseExecution();
  if (expenseActionMessageTone.value === "danger" && expenseActionMessage.value) {
    purchaseExecutionConfirmError.value = expenseActionMessage.value;
    return;
  }
  purchaseExecutionConfirmVisible.value = false;
}

function setReceiptError(messageText: string) {
  receiptMessageTone.value = "danger";
  receiptMessage.value = messageText;
}

function setExpenseError(messageText: string) {
  expenseMessageTone.value = "danger";
  expenseMessage.value = messageText;
}

async function runExpenseAction(actionKey: string, action: (row: ProjectExpenseRow) => Promise<void>) {
  const row = selectedExpenseRow.value;
  if (!row) {
    setExpenseActionError("请先选择支出单");
    return;
  }
  expenseActionBusy.value = actionKey;
  expenseActionMessage.value = "";
  try {
    await action(row);
    await loadOverview();
    if (selectedExpenseRow.value) {
      expenseActionForm.value = createProjectExpenseActionForm();
    }
    expenseActionMessageTone.value = "success";
    expenseActionMessage.value = "支出单处理完成，项目经营数据已刷新。";
  } catch (error) {
    setExpenseActionError(formatUnknownApiError(error, "支出单处理失败"));
  } finally {
    expenseActionBusy.value = "";
  }
}

function openExpenseApprovalDetail(row: ProjectExpenseRow) {
  openRouteInNewTab(router, projectExpenseApprovalDetailPath(selectedProjectId.value, row.id));
}

async function submitExpensePurchaseExecution() {
  await runExpenseAction("purchase-execution", async (row) => {
    const form = expenseActionForm.value;
    await recordProjectExpensePurchaseExecutionWithCapability(selectedProjectId.value, row.id, {
      executedAt: requiredText(form.purchaseExecutedAt, "采购执行日期"),
      note: form.purchaseExecutionNote.trim() || undefined,
      confirmationPassword: requiredText(form.purchaseExecutionPassword, "采购执行确认密码")
    });
  });
}

async function recordProjectExpensePurchaseExecutionWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof recordProjectExpensePurchaseExecution>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(projectId, expenseRequestId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目支出已变化，请刷新后重试");
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) throw new Error("项目支出已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_purchase_execution");
  if (!operationAllowed) throw new Error("当前用户不能登记该项目支出的采购执行");
  return recordProjectExpensePurchaseExecution(projectId, expenseRequestId, body);
}

async function downloadExpenseAttachment() {
  await runExpenseAction("download", async (row) => {
    if (!row.hasAttachment) throw new Error("该支出单未上传申请附件");
    const ticket = await downloadProjectExpenseAttachmentWithCapability(
      selectedProjectId.value,
      row.id,
      { downloadReason: "项目支出附件下载" }
    );
    triggerFileDownload(apiDownloadUrl(ticket.downloadUrl), ticket.fileName);
  });
}

async function downloadProjectExpenseAttachmentWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof downloadProjectExpenseAttachment>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(projectId, expenseRequestId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目支出已变化，请刷新后重试");
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) throw new Error("项目支出已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("download_attachment");
  if (!operationAllowed) throw new Error("当前用户不能下载该项目支出附件");
  return downloadProjectExpenseAttachment(projectId, expenseRequestId, body);
}

async function downloadExpenseApprovalPdf() {
  await runExpenseAction("approval-pdf", async (row) => {
    if (!row.hasApprovalPdf) throw new Error("该支出单审批单文件尚未生成");
    await downloadProjectExpenseApprovalPdfWithCapability(selectedProjectId.value, row.id, {
      downloadReason: "项目支出审批单下载"
    });
  });
}

async function downloadProjectExpenseApprovalPdfWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof downloadProjectExpenseApprovalPdf>[2]
) {
  const capability = await fetchProjectExpenseActionCapability(projectId, expenseRequestId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目支出已变化，请刷新后重试");
  const matchesRequestedExpense = capability.expenseRequestId === expenseRequestId;
  if (!matchesRequestedExpense) throw new Error("项目支出已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("download_approval_pdf");
  if (!operationAllowed) throw new Error("当前用户不能下载该项目支出审批单");
  return downloadProjectExpenseApprovalPdf(projectId, expenseRequestId, body);
}

function setExpenseActionError(messageText: string) {
  expenseActionMessageTone.value = "danger";
  expenseActionMessage.value = messageText;
}
</script>

<style scoped>
.project-operating-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  width: 100%;
  min-width: 0;
  gap: var(--jg-space-md);
}

.project-operating-page > * {
  min-width: 0;
}

.cockpit-header {
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow: hidden;
}

.cockpit-header__main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.cockpit-header__identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
}

.cockpit-header__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.cockpit-kpi-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.cockpit-kpi-link {
  display: block;
  min-width: 0;
  color: inherit;
  text-decoration: none;
  border-radius: var(--jg-radius-panel);
}

.cockpit-kpi-card {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  height: 100%;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  min-width: 0;
}

.cockpit-kpi-card--interactive {
  cursor: pointer;
  transition:
    border-color var(--jg-duration-fast) var(--jg-ease-standard),
    background-color var(--jg-duration-fast) var(--jg-ease-standard),
    transform var(--jg-duration-fast) var(--jg-ease-standard);
}

.cockpit-kpi-link:hover .cockpit-kpi-card--interactive,
.cockpit-kpi-link:focus-visible .cockpit-kpi-card--interactive {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
  transform: translateY(-1px);
}

.cockpit-kpi-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.cockpit-kpi-card__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cockpit-kpi-card__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.cockpit-kpi-card__hint.is-warning {
  color: var(--jg-status-warning-ink);
}

.cockpit-kpi-link:hover .cockpit-kpi-card__hint:not(.is-warning),
.cockpit-kpi-link:focus-visible .cockpit-kpi-card__hint:not(.is-warning) {
  color: var(--jg-color-brand);
}

.cockpit-kpi-card__value {
  font-size: var(--jg-font-size-page-title);
  line-height: var(--jg-line-height-tight);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.cockpit-kpi-card__value.is-brand {
  color: var(--jg-color-text-primary);
}

.cockpit-kpi-card__value.is-muted {
  color: var(--jg-color-text-secondary);
}

.cockpit-kpi-card__meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.overview-tab-stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-md);
}

.cash-waterfall {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.cash-waterfall__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.cash-waterfall__title {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.cash-waterfall__meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cash-waterfall__track {
  display: flex;
  gap: var(--jg-border-width-accent);
  width: 100%;
  height: var(--jg-space-sm-plus);
  border-radius: var(--jg-radius-control);
  overflow: hidden;
  background: var(--jg-color-bg-muted);
}

.cash-waterfall__seg {
  height: 100%;
  min-width: 0;
}

.cash-waterfall__seg--has-value {
  min-width: 3px;
}

.cash-waterfall__seg--paid {
  background: var(--jg-color-brand);
}

.cash-waterfall__seg--locked {
  background: var(--jg-color-border-strong);
}

.cash-waterfall__seg--free {
  background: var(--jg-color-success);
}

.cash-waterfall__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-lg);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cash-waterfall__legend strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.cash-waterfall__dot {
  display: inline-block;
  width: var(--jg-layout-dot-sm);
  height: var(--jg-layout-dot-sm);
  margin-right: var(--jg-space-xs);
  border-radius: var(--jg-radius-control);
  vertical-align: middle;
}

.cash-waterfall__dot--paid {
  background: var(--jg-color-brand);
}

.cash-waterfall__dot--locked {
  background: var(--jg-color-border-strong);
}

.cash-waterfall__dot--free {
  background: var(--jg-color-success);
}

.cash-waterfall__warning {
  margin: 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

h1,
h2,
p {
  margin: 0;
}

h1 {
  font-size: var(--jg-font-size-page-title);
  line-height: var(--jg-line-height-title);
}

h2 {
  font-size: var(--jg-font-size-section-title);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

p,
dt,
.project-picker span,
.gap-panel li {
  color: var(--jg-color-text-secondary);
}

.project-picker {
  width: min(300px, 100%);
  min-width: min(220px, 100%);
}

.project-picker :deep(.t-select) {
  width: 100%;
}

.project-as-of {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.project-as-of dd {
  margin: 0;
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.overview-metrics dl {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  margin: var(--jg-space-sm) 0 0;
}

.overview-metrics dl div {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-xs) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  overflow-wrap: anywhere;
}

.overview-metrics dl div:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.overview-metrics dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.overview-metrics dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.overview-metrics__zero-note {
  margin: var(--jg-space-md) 0 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.operating-zero-toggle-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.operating-zero-toggle-bar__text {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.project-operating-tabs {
  width: 100%;
  min-width: 0;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: 0 var(--jg-space-lg) var(--jg-space-lg);
}

.summary-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.overview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.summary-item,
.panel,
.gap-panel {
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md);
}

.summary-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
}

.summary-item span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.summary-item strong {
  font-size: var(--jg-font-size-stat);
  color: var(--jg-color-text-primary);
}

.panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.project-entry-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}

.project-entry-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm-plus);
}

.project-entry {
  height: auto;
  min-height: 80px;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  text-align: left;
  justify-content: flex-start;
  align-items: flex-start;
  white-space: normal;
}

.project-entry__content {
  display: grid;
  gap: var(--jg-space-xs);
  width: 100%;
  text-align: left;
}

.project-entry__title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.project-entry__title strong {
  min-width: var(--jg-layout-control-height-sm);
  height: 20px;
  padding: 0 var(--jg-space-xs);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.project-entry small {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-body);
}

.operating-projection-export-panel,
.operating-projection-export-actions {
  display: grid;
  gap: var(--jg-space-md);
}

.operating-projection-export-actions {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--jg-export-control-width)), 1fr));
  width: min(100%, var(--jg-export-panel-width));
}

.receipt-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}

.expense-create-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.field-item {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.receipt-description {
  grid-column: 1 / -1;
}

.receipt-form__confirm {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.receipt-form__password {
  display: grid;
  gap: var(--jg-space-xs);
  max-width: 360px;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.drilldown-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.overview-gap-panel {
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md-plus);
  background: var(--jg-color-bg-muted);
}

.overview-gap-panel p {
  margin-top: var(--jg-space-sm);
}

.gap-panel ul {
  margin: var(--jg-space-md) 0 0;
  padding-left: var(--jg-space-lg);
}

.dialog-hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
}

.cost-attribution-dialog {
  display: grid;
  gap: var(--jg-space-md);
}

.cost-attribution-facts {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.cost-attribution-facts div {
  display: flex;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.cost-attribution-facts dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

@container jg-page (max-width: 1100px) {
  .cockpit-kpi-strip,
  .summary-strip,
  .project-entry-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 840px) {
  .cockpit-header__main {
    padding: var(--jg-space-md);
  }

  .cockpit-header__identity,
  .cockpit-header__actions {
    width: 100%;
  }

  .project-picker {
    width: 100%;
    min-width: 0;
  }

  .operating-projection-export-actions {
    grid-template-columns: minmax(0, 1fr);
    width: 100%;
  }

  .overview-grid:not(.overview-metrics) {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container jg-page (max-width: 620px) {
  .cockpit-kpi-strip,
  .summary-strip,
  .project-entry-grid,
  .overview-metrics,
  .expense-create-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .project-operating-tabs {
    padding: 0 var(--jg-space-md) var(--jg-space-md);
  }

  .overview-metrics dl div {
    display: grid;
  }

  .receipt-description {
    grid-column: auto;
  }
}

@media (max-width: 767px) {
  .cockpit-header__main {
    padding: var(--jg-space-md);
  }

  .cockpit-header__identity,
  .cockpit-header__actions {
    width: 100%;
  }

  .project-picker {
    width: 100%;
    min-width: 0;
  }

  .operating-projection-export-actions {
    grid-template-columns: minmax(0, 1fr);
    width: 100%;
  }

  .overview-grid:not(.overview-metrics),
  .cockpit-kpi-strip,
  .summary-strip,
  .project-entry-grid,
  .overview-metrics,
  .expense-create-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .project-operating-tabs {
    padding: 0 var(--jg-space-md) var(--jg-space-md);
  }

  .overview-metrics dl div {
    display: grid;
  }

  .receipt-description {
    grid-column: auto;
  }
}
</style>
