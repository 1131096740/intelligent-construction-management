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
              placeholder="选择项目"
              @change="handleProjectChange"
            />
          </label>
          <t-tag
            v-if="overview?.operatingProjection.integrity.statusLabel"
            size="small"
            variant="light"
            :theme="overview.operatingProjection.integrity.moneyComplete ? 'success' : 'warning'"
          >
            {{ overview.operatingProjection.integrity.statusLabel }}
          </t-tag>
          <dl v-if="overview?.operatingProjection.asOf.businessDate" class="project-as-of">
            <dt>基准日</dt>
            <dd>{{ overview.operatingProjection.asOf.businessDate }}</dd>
          </dl>
        </div>
        <div class="cockpit-header__actions">
          <JgBusinessRecordLink
            v-if="canRegisterProjectAdvance && selectedProjectId"
            :to="{ path: '/资金账户', query: { advanceForProject: selectedProjectId } }"
            appearance="button-outline"
            label="登记项目垫资"
          />
          <t-button
            v-if="canManageProjectEntities && selectedProjectId"
            variant="outline"
            @click="activeTab = 'settings'"
          >
            施工企业与参与公司
          </t-button>
        </div>
      </div>

      <t-collapse
        v-if="canManageProjects"
        borderless
        class="project-maintenance"
      >
        <t-collapse-panel
          value="project-maintenance"
          header="项目维护"
        >
          <t-radio-group
            v-model="projectMaintenanceMode"
            variant="default-filled"
            :disabled="projectSubmitting || projectUpdating"
          >
            <t-radio-button
              value="rename"
              :disabled="!selectedProjectId"
            >
              项目名称
            </t-radio-button>
            <t-radio-button value="create">
              新增项目
            </t-radio-button>
            <t-radio-button value="status">
              停用与恢复
            </t-radio-button>
          </t-radio-group>
          <ProjectLifecyclePanel
            v-if="projectMaintenanceMode === 'status'"
            :before-change="prepareProjectStatusChange"
            @saved="refreshProjectStatus"
          />
          <div class="project-maintenance-forms">
            <div v-show="projectMaintenanceMode === 'create'">
              <ProjectCreateForm
                :key="projectCreateRevision"
                :saving="projectSubmitting"
                @save="submitProject"
              />
            </div>
            <div v-show="projectMaintenanceMode === 'rename'">
              <ProjectRenameForm
                v-if="selectedProjectId"
                :key="selectedProjectId"
                :project-id="selectedProjectId"
                :name="selectedProjectName"
                :code="projects.find((project) => project.id === selectedProjectId)?.code ?? ''"
                :saving="projectUpdating"
                @save="submitProjectName"
              />
            </div>
          </div>
        </t-collapse-panel>
      </t-collapse>
    </header>

    <section
      v-if="overview"
      class="cockpit-kpi-strip"
      aria-label="项目核心经营指标"
    >
      <article
        v-for="kpi in cockpitHeroKpis"
        :key="kpi.label"
        class="cockpit-kpi-card"
      >
        <span class="cockpit-kpi-card__label">{{ kpi.label }}</span>
        <strong
          class="cockpit-kpi-card__value jg-amount"
          :class="kpi.tone ? `is-${kpi.tone}` : ''"
        >{{ kpi.value }}</strong>
        <span class="cockpit-kpi-card__meta">{{ kpi.meta }}</span>
      </article>
    </section>

    <div
      v-if="projectMessage"
      class="receipt-message"
      :class="projectMessageTone"
    >
      {{ projectMessage }}
    </div>

    <div
      v-if="message"
      class="message"
    >
      {{ message }}
    </div>
    <div
      v-else-if="loadingOverview"
      class="message"
    >
      正在加载项目经营数据
    </div>

    <t-tabs
      v-if="overview || canViewExecutiveOverview || financingQuotaWorkbench || financingQuotaError || ((canReadProjectExpenseLedger || canCreateProjectExpense) && selectedProjectId)"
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
            <span class="cash-waterfall__meta jg-amount">
              到账参考 {{ cashWaterfall.baseLabel }} · 可用资金 {{ cashWaterfall.freeLabel }}
            </span>
          </div>
          <div class="cash-waterfall__track">
            <div
              class="cash-waterfall__seg cash-waterfall__seg--paid"
              :style="{ width: `${cashWaterfall.paidPct}%` }"
            />
            <div
              class="cash-waterfall__seg cash-waterfall__seg--locked"
              :style="{ width: `${cashWaterfall.lockedPct}%` }"
            />
            <div
              class="cash-waterfall__seg cash-waterfall__seg--free"
              :style="{ width: `${cashWaterfall.freePct}%` }"
            />
          </div>
          <div class="cash-waterfall__legend">
            <span><i class="cash-waterfall__dot cash-waterfall__dot--paid" />已实付 <strong class="jg-amount">{{ cashWaterfall.paidLabel }}</strong>（{{ cashWaterfall.paidPct }}%）</span>
            <span><i class="cash-waterfall__dot cash-waterfall__dot--locked" />预留与争议锁定 <strong class="jg-amount">{{ cashWaterfall.lockedLabel }}</strong>（{{ cashWaterfall.lockedPct }}%）</span>
            <span><i class="cash-waterfall__dot cash-waterfall__dot--free" />可用资金 <strong class="jg-amount">{{ cashWaterfall.freeLabel }}</strong>（{{ cashWaterfall.freePct }}%）</span>
          </div>
        </section>

        <div v-if="overview" class="overview-grid overview-metrics">
          <section class="panel">
            <h2>现金口径 <JgBusinessHelp term="经营净现金流" /></h2>
            <dl>
              <div
                v-for="item in cashItems"
                :key="item.label"
              >
                <dt>
                  {{ item.label }}
                  <JgBusinessHelp
                    v-if="glossaryTermForOperatingLabel(item.label)"
                    :term="glossaryTermForOperatingLabel(item.label)"
                  />
                </dt>
                <dd>{{ item.value }}</dd>
              </div>
            </dl>
          </section>

          <section class="panel">
            <h2>经营口径 <JgBusinessHelp term="含税合同额" /></h2>
            <dl>
              <div
                v-for="item in businessItems"
                :key="item.label"
              >
                <dt>
                  {{ item.label }}
                  <JgBusinessHelp
                    v-if="glossaryTermForOperatingLabel(item.label)"
                    :term="glossaryTermForOperatingLabel(item.label)"
                  />
                </dt>
                <dd>{{ item.value }}</dd>
              </div>
            </dl>
            <t-button
              v-if="overview?.constructionEnterprisePaid"
              variant="text"
              @click="constructionPaidVisible = true"
            >
              查看施工企业已付明细
            </t-button>
          </section>
        </div>

        <section
          v-if="canViewExecutiveOverview"
          class="panel executive-panel"
        >
          <div class="panel-head">
            <div>
              <h2>跨项目经营总览</h2>
              <p>按当前可见项目汇总合同、结算、付款、实收和数据缺口</p>
            </div>
            <span
              v-if="loadingExecutiveOverview"
              class="executive-loading"
            >
              正在汇总
            </span>
          </div>
          <div
            v-if="executiveMessage"
            class="receipt-message danger"
          >
            {{ executiveMessage }}
          </div>
          <template v-else-if="executiveOverview">
            <div class="executive-summary-grid">
              <div
                v-for="item in executiveSummaryItems"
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
                <strong>{{ item.value }}</strong>
              </div>
            </div>
            <div class="expense-table-wrap jg-workspace-scroll">
              <table class="executive-table">
                <thead>
                  <tr>
                    <th>项目</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in executiveOverview.rows"
                    :key="row.id"
                  >
                    <td>{{ row.code }} · {{ row.name }}</td>
                    <td>
                      <t-link
                        theme="primary"
                        hover="color"
                        :disabled="projectSwitching"
                        @click="selectExecutiveProject(row.id)"
                      >
                        进入项目 →
                      </t-link>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </section>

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
              <strong>{{ item.value }}</strong>
            </div>
          </div>

          <section class="panel project-entry-panel">
            <div class="panel-head">
              <h2>项目业务入口</h2>
              <p>从当前项目进入合同、结算、付款、资料、审批和审计</p>
            </div>
            <div class="project-entry-grid">
              <button
                v-if="canOpenOwnerSettlement && selectedProjectId"
                type="button"
                class="project-entry"
                @click="openOwnerSettlement"
              >
                <span>登记业主结算</span>
                <small>按业主确认的实际资料登记，可冲减原结算</small>
              </button>
              <button
                v-if="canRecordUpstreamFunds && selectedProjectId"
                type="button"
                class="project-entry"
                @click="openOwnerPayment"
              >
                <span>登记业主付款</span>
                <small>按实际到账登记，未结算先收款可记为预付款</small>
              </button>
              <button
                v-if="canRecordConstructionPayments && selectedProjectId"
                type="button"
                class="project-entry"
                @click="constructionPaymentVisible = true"
              >
                <span>登记施工企业付款</span>
                <small>按真实凭据登记付下游或转我方；先有对应结算，真实超付如实提示</small>
              </button>
              <button
                v-if="canRecordUpstreamFunds && selectedProjectId"
                type="button"
                class="project-entry"
                @click="constructionDeductionVisible = true"
              >
                <span>登记施工企业扣费</span>
                <small>费用名称 + 实际金额简单登记，已有依据可附；确认后只减少施工企业持有资金</small>
              </button>
              <button
                v-for="entry in projectBusinessEntries"
                :key="entry.label"
                type="button"
                class="project-entry"
                @click="go(entry.path)"
              >
                <span>
                  {{ entry.label }}
                  <strong v-if="entry.count !== undefined">{{ entry.count }}</strong>
                </span>
                <small>{{ entry.description }}</small>
              </button>
            </div>
          </section>

          <section
            v-if="canExportOperatingProjection && selectedProjectId"
            class="panel operating-projection-export-panel"
          >
            <div class="panel-head">
              <div>
                <h2>经营汇总明细导出</h2>
                <p>按当前项目和当前可见经营事实生成财务明细 CSV</p>
              </div>
              <div class="operating-projection-export-actions">
                <t-select
                  v-model="operatingProjectionExportKind"
                  aria-label="经营汇总导出类型"
                  :options="operatingProjectionExportOptions"
                  :disabled="operatingProjectionExportBusy"
                />
                <t-button
                  :disabled="operatingProjectionExportBusy"
                  @click="openOperatingProjectionExport"
                >
                  导出明细
                </t-button>
                <t-date-picker
                  v-model="operatingExportFrom"
                  clearable
                  format="YYYY-MM-DD"
                  aria-label="业务期间起日"
                  placeholder="业务期间起日（可选）"
                  :disabled="operatingProjectionExportBusy"
                />
                <t-date-picker
                  v-model="operatingExportTo"
                  clearable
                  format="YYYY-MM-DD"
                  aria-label="业务期间止日"
                  placeholder="业务期间止日（可选）"
                  :disabled="operatingProjectionExportBusy"
                />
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
            <t-alert
              v-if="operatingProjectionExportMessage"
              theme="success"
              title="导出已完成"
              :message="operatingProjectionExportMessage"
            />
          </section>

          <div class="overview-grid projection-grid">
            <OperatingMetricPanel
              title="项目应收应付"
              :items="receivablePayableItems"
            />

            <OperatingMetricPanel
              title="各主体项目资金"
              :items="subjectFundsItems"
            />

            <OperatingMetricPanel
              title="四层盈亏与可分配上限"
              :items="profitAndLossItems"
            />

            <OperatingMetricPanel
              title="历史接管与证据完整性"
              :items="evidenceItems"
            />
          </div>

          <section class="gap-panel overview-gap-panel">
            <h2>按合同查看下游未付与全量在履约合同</h2>
            <p
              v-if="(overview.contractDrilldown ?? []).length === 0"
              class="hint"
            >
              当前项目暂无在履约合同与下游结算付款记录。
            </p>
            <div
              v-else
              class="jg-table-region jg-table-region--wide drilldown-table-wrap"
            >
              <t-table
                class="drilldown-table"
                row-key="contractKey"
                size="small"
                table-layout="auto"
                :columns="contractDrilldownTableColumns"
                :data="overview.contractDrilldown ?? []"
                :row-class-name="contractDrilldownRowClassName"
              >
                <template #contract="{ row }">
                  <div class="drilldown-contract-cell">
                    <div class="drilldown-contract-title">
                      <JgBusinessRecordLink
                        v-if="row.detailPath"
                        :to="row.detailPath"
                        :label="row.contractName"
                        :new-tab="true"
                      />
                      <strong v-else>{{ row.contractName }}</strong>
                      <t-tag
                        v-if="contractDrilldownSourceLabel(row.sourceMode)"
                        size="small"
                        variant="outline"
                        theme="default"
                      >
                        {{ contractDrilldownSourceLabel(row.sourceMode) }}
                      </t-tag>
                    </div>
                    <div class="drilldown-contract-meta">
                      <JgBusinessRecordLink
                        v-if="row.detailPath && row.contractCode"
                        :to="row.detailPath"
                        :label="row.contractCode"
                        mono
                        :new-tab="true"
                      />
                      <span
                        v-else
                        class="jg-mono-code"
                      >{{ row.contractCode || "—" }}</span>
                      <span v-if="row.counterpartyName">· {{ row.counterpartyName }}</span>
                    </div>
                  </div>
                </template>
                <template #category="{ row }">
                  <div class="drilldown-category-cell">
                    <t-tag
                      size="small"
                      variant="light"
                      :theme="contractDrilldownCategoryBadge(row).theme"
                    >
                      {{ contractDrilldownCategoryBadge(row).label }}
                    </t-tag>
                    <span
                      v-if="contractDrilldownCategoryBadge(row).note"
                      class="drilldown-upward-note"
                    >
                      {{ contractDrilldownCategoryBadge(row).note }}
                    </span>
                  </div>
                </template>
                <template #contractAmount="{ row }">
                  <span class="jg-money">{{ formatContractDrilldownAmount(row) }}</span>
                </template>
                <template #settled="{ row }">
                  <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.settledCents) }}</span>
                </template>
                <template #paid="{ row }">
                  <div class="drilldown-paid-cell">
                    <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.paidCents) }}</span>
                    <span
                      v-for="hint in contractDrilldownPaidHints(row)"
                      :key="hint"
                      class="drilldown-paid-hint"
                    >
                      {{ hint }}
                    </span>
                  </div>
                </template>
                <template #unpaid="{ row }">
                  <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.unpaidCents) }}</span>
                </template>
                <template #approvalPending="{ row }">
                  <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.approvalPendingRequestCents) }}</span>
                </template>
                <template #approvedPending="{ row }">
                  <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.approvedPendingPaymentCents) }}</span>
                </template>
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
                      :to="{ path: '/结算工作台', query: { project: selectedProjectId } }"
                      label="结算台账"
                    />
                  </div>
                </template>
              </t-table>
            </div>
            <p class="hint">
              未付/未收余额 = 本合同已结算 − 已付（对上·内部往来按已结 − 已收展示，在项目合并时自动抵销不计入下游合同额、成本与未付）；审批中申请与已批准待付只是未付的构成说明，不额外相加；不同合同预付与欠款不自动抵扣。
            </p>
          </section>

          <section
            v-if="canRequestCostAttribution || canReviewCostAttribution"
            class="gap-panel overview-gap-panel"
          >
            <h2>公共现金成本待归属</h2>
            <p v-if="overview.operatingProjection.costAttribution?.needsReview" class="hint">
              已确认的归属记录仍保留。后续退款或费用更正涉及的承担金额待核对。
            </p>
            <p
              v-if="costAttributionError"
              class="form-error"
            >
              {{ costAttributionError }}
            </p>
            <p
              v-if="(costAttribution?.candidates ?? []).length === 0"
              class="hint"
            >
              当前没有待归属的公共现金成本。
            </p>
            <div
              v-else
              class="jg-workspace-scroll"
            >
              <table>
                <thead>
                  <tr>
                    <th>业务编号</th>
                    <th>发生日期</th>
                    <th>成本金额</th>
                    <th>说明</th>
                    <th>归属状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="candidate in costAttribution?.candidates ?? []"
                    :key="candidate.expenseCashCostLinkId ?? candidate.factId"
                  >
                    <td>{{ candidate.sourceBusinessCode }}</td>
                    <td>{{ formatDate(candidate.occurredAt) }}</td>
                    <td>{{ formatCents(candidate.amountCents) }}</td>
                    <td>{{ candidate.description ?? "公共现金支出" }}</td>
                    <td>
                      {{
                        candidate.cashEvidenceChanged
                          ? "实付证据已变化"
                          : candidate.activeStatus === "pending_review"
                            ? "待财务主管确认"
                            : candidate.activeStatus === "confirmed"
                              ? "已确认归属"
                              : "待归属"
                      }}
                    </td>
                    <td>
                      <button
                        v-if="!candidate.activeConfirmationId && canRequestCostAttribution"
                        type="button"
                        class="table-action"
                        @click="openCostAttributionDialog(candidate)"
                      >
                        发起归属
                      </button>
                      <template v-else-if="candidate.activeStatus === 'pending_review' && canReviewCostAttribution">
                        <button
                          v-if="!candidate.cashEvidenceChanged"
                          type="button"
                          class="table-action"
                          @click="openCostAttributionReview(
                            (costAttribution?.confirmations ?? []).find((row) => row.id === candidate.activeConfirmationId)!,
                            'confirm'
                          )"
                        >
                          确认归属
                        </button>
                        <button
                          type="button"
                          class="table-action"
                          @click="openCostAttributionReview(
                            (costAttribution?.confirmations ?? []).find((row) => row.id === candidate.activeConfirmationId)!,
                            'return'
                          )"
                        >
                          退回
                        </button>
                      </template>
                      <span v-else>—</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div
              v-if="(costAttribution?.confirmations ?? []).length > 0"
              class="jg-workspace-scroll"
            >
              <table>
                <thead>
                  <tr>
                    <th>业务编号</th>
                    <th>承担公司</th>
                    <th>确认范围金额</th>
                    <th>状态</th>
                    <th>发起原因</th>
                    <th>复核原因</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in costAttribution?.confirmations ?? []"
                    :key="row.id"
                  >
                    <td>{{ row.factCode || "—" }}</td>
                    <td>{{ row.companyName }}</td>
                    <td>{{ row.attributedAmountCents ? formatCents(row.attributedAmountCents) : "—" }}</td>
                    <td>
                      {{ row.statusLabel }}
                      <button v-if="row.expenseCashCostLinkId && row.status === 'pending_review' && canReviewCostAttribution &&
                        !costAttribution?.candidates.some(candidate => candidate.activeConfirmationId === row.id)"
                        type="button" class="table-action" @click="openCostAttributionReview(row, 'return')">
                        退回
                      </button>
                    </td>
                    <td>{{ row.reason }}</td>
                    <td>{{ row.reviewReason ?? "—" }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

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
        v-if="canRecordUpstreamFunds || financingQuotaWorkbench || financingQuotaError || ((canReadProjectExpenseLedger || canCreateProjectExpense) && (overview || selectedProjectId))"
        value="operations"
        label="资金办理"
      >
        <template v-if="overview || selectedProjectId">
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
            class="financing-quota-error"
          >
            {{ financingQuotaError }}
          </t-alert>

          <section
            v-if="canRecordUpstreamFunds"
            class="panel receipt-panel"
          >
            <div class="panel-head">
              <div>
                <h2>上游资金事实</h2>
                <p>业主付款不进入我方现金；只有已确认的施工企业拨款增加可用资金。</p>
              </div>
              <button
                type="button"
                :disabled="receiptSubmitting"
                @click="submitReceipt"
              >
                {{ receiptSubmitting ? "提交中" : pendingReceiptAttempt ? "重试原登记" : directUpstreamReceipt ? "登记实际到账" : "保存待确认" }}
              </button>
            </div>
            <form
              class="receipt-form"
              @submit.prevent="submitReceipt"
            >
              <BusinessEntryForm
                v-if="receiptEntryDefinition"
                v-model="receiptEntryPayload"
                :definition="receiptEntryDefinition"
                :errors="receiptEntryErrors"
                :options-by-field="receiptEntryOptionsByField"
              />
              <t-alert
                v-else
                theme="error"
                title="施工企业资金事实字段读取失败"
                :message="receiptEntryDefinitionError || '请刷新后重试'"
              />
              <div
                v-if="directUpstreamReceipt || pendingReceiptAttempt"
                class="receipt-form__confirm"
              >
                <t-alert
                  v-if="pendingReceiptAttempt"
                  theme="warning"
                  title="正在核对上次到账登记"
                  message="重试会提交上次登记的原日期、金额及依据。"
                />
                <label class="receipt-form__password">
                  <span>本人当前登录密码</span>
                  <t-input
                    v-model="upstreamReceiptPassword"
                    type="password"
                    aria-label="本人当前登录密码"
                    autocomplete="current-password"
                    :disabled="receiptSubmitting"
                  />
                </label>
              </div>
              <label class="receipt-form__voucher">
                <CompanyBankEventSelect
                  v-if="receiptForm.factType==='affiliate_remittance_to_company'"
                  v-model="receiptForm.bankObservationReference"
                  :project-id="selectedProjectId"
                />
                <span>{{ receiptForm.basisType === "written" ? "书面依据" : "补充文件（选填）" }}</span>
                <input
                  ref="receiptVoucherInput"
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                  :required="receiptForm.basisType === 'written'"
                  @change="selectReceiptVoucher"
                >
              </label>
            </form>
            <t-alert
              v-if="participatingCompanyError"
              theme="error"
              title="我方参与公司读取失败"
              :message="participatingCompanyError"
            />
            <t-alert
              v-if="upstreamFundReferenceOptionsError"
              theme="error"
              title="业务关联选项读取失败"
              :message="upstreamFundReferenceOptionsError"
            />
            <t-alert
              v-if="upstreamFundFactsError"
              theme="error"
              title="上游资金明细读取失败"
              :message="upstreamFundFactsError"
            />
            <div
              v-if="receiptMessage"
              class="receipt-message"
              :class="receiptMessageTone"
            >
              {{ receiptMessage }}
            </div>
            <div class="expense-table-wrap jg-workspace-scroll">
              <table>
                <thead>
                  <tr>
                    <th>类型</th>
                    <th>依据</th>
                    <th>日期</th>
                    <th>金额</th>
                    <th>我方现金影响</th>
                    <th>结算应付</th>
                    <th>未付金额</th>
                    <th>差额</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="fact in upstreamFundRows"
                    :key="fact.id"
                  >
                    <td>{{ fact.factTypeLabel }}</td>
                    <td>{{ fact.basisType === "written" ? "书面依据" : "口头通知" }}</td>
                    <td>{{ formatDate(fact.occurredAt) }}</td>
                    <td>{{ formatCents(fact.signedAmountCents) }}</td>
                    <td>{{ formatCents(fact.cashEffectCents) }}</td>
                    <td>{{ fact.payableAmountCents === null ? "—" : formatCents(fact.payableAmountCents) }}</td>
                    <td>{{ fact.companyUnpaidAmountCents === null ? "—" : formatCents(fact.companyUnpaidAmountCents) }}</td>
                    <td>{{ fact.companyDifferenceAmountCents === null ? "—" : formatCents(fact.companyDifferenceAmountCents) }}</td>
                    <td>{{ upstreamFundStatusLabel(fact.status) }}</td>
                    <td>
                      <button
                        v-if="canConfirmUpstreamFundFact(fact)"
                        type="button"
                        class="table-action"
                        :disabled="upstreamFundConfirmationBusy"
                        @click="openUpstreamFundConfirmation(fact)"
                      >
                        {{ fact.basisType === "oral" ? "主管确认口头通知" : "确认书面事实" }}
                      </button>
                      <span v-else>—</span>
                    </td>
                  </tr>
                  <tr v-if="upstreamFundRows.length === 0">
                    <td colspan="10">
                      暂无上游资金事实
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div
              v-if="upstreamFundFactsNextCursor"
              class="panel-actions"
            >
              <t-button
                variant="outline"
                :loading="upstreamFundFactsLoadingMore"
                :disabled="upstreamFundFactsLoadingMore"
                @click="loadMoreUpstreamFundFacts"
              >
                加载更多上游资金明细
              </t-button>
            </div>
          </section>

          <section class="panel receipt-panel">
            <div class="panel-head">
              <h2>支出明细</h2>
              <div
                v-if="canCreateProjectExpense"
                class="panel-actions"
              >
                <t-button
                  v-if="expenseFormDirty"
                  variant="outline"
                  theme="danger"
                  :disabled="expenseSubmitting"
                  @click="discardExpenseFilling"
                >
                  放弃填写
                </t-button>
                <button
                  type="button"
                  :disabled="expenseSubmitting"
                  @click="openExpenseSubmitConfirm"
                >
                  {{ expenseSubmitting ? "提交中" : "发起支出" }}
                </button>
              </div>
            </div>
            <div
              v-if="canReadProjectExpenseLedger"
              class="expense-ledger-switcher"
            >
              <t-radio-group
                v-model="expenseLedgerView"
                variant="default-filled"
                :disabled="expenseLedgerLoading"
                @change="changeExpenseLedgerView"
              >
                <t-radio-button value="formal_ledger">
                  正式台账（{{ projectExpenseViewCount("formal_ledger") }}）
                </t-radio-button>
                <t-radio-button value="ended">
                  已结束（{{ projectExpenseViewCount("ended") }}）
                </t-radio-button>
              </t-radio-group>
              <span>项目支出提交即进入审批，不会产生可删除的后端草稿。</span>
            </div>
            <div
              v-if="canReadProjectExpenseLedger"
              class="expense-summary"
            >
              <span
                v-for="item in projectExpenseSummaryItems"
                :key="item.label"
              >
                {{ item.label }}：<strong>{{ item.value }}</strong>
              </span>
            </div>
            <form
              v-if="canCreateProjectExpense"
              class="receipt-form"
              @submit.prevent="openExpenseSubmitConfirm"
            >
              <label>
                <span>支出单号</span>
                <input
                  v-model.trim="expenseForm.code"
                  required
                >
              </label>
              <label>
                <span>一级类型</span>
                <select
                  v-model="expenseForm.expenseType"
                  @change="syncExpenseSubtype"
                >
                  <option
                    v-for="option in visibleExpenseTypeOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label>
                <span>明细类型</span>
                <select v-model="expenseForm.expenseSubtype">
                  <option
                    v-for="option in currentExpenseSubtypeOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label>
                <span>{{ expenseForm.expenseType === "spot_purchase" ? "采购事项" : "付款主体" }}</span>
                <input
                  v-model.trim="expenseForm.paymentSubject"
                  required
                >
              </label>
              <label>
                <span>{{ expenseForm.expenseType === "spot_purchase" ? "预算金额(元)" : "申请金额(元)" }}</span>
                <input
                  v-model.trim="expenseForm.amountYuan"
                  inputmode="decimal"
                  placeholder="0.00"
                  required
                >
              </label>
              <label>
                <span>付款方式</span>
                <select v-model="expenseForm.paymentMethod">
                  <option
                    v-for="option in expensePaymentMethodOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label>
                <span>{{ expenseForm.expenseType === "spot_purchase" ? "供应商" : "对方名称" }}</span>
                <input v-model.trim="expenseForm.counterpartyName">
              </label>
              <label>
                <span>对方户名</span>
                <input v-model.trim="expenseForm.counterpartyAccountName">
              </label>
              <label>
                <span>开户银行</span>
                <input v-model.trim="expenseForm.counterpartyBankName">
              </label>
              <label>
                <span>银行账号</span>
                <input v-model.trim="expenseForm.counterpartyBankAccount">
              </label>
              <label>
                <span>附件/发票</span>
                <input
                  ref="expenseAttachmentInput"
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                  @change="selectExpenseAttachment"
                >
              </label>
              <label class="receipt-description">
                <span>{{ expenseForm.expenseType === "spot_purchase" ? "采购用途" : "付款事由" }}</span>
                <input
                  v-model.trim="expenseForm.reason"
                  required
                >
              </label>
            </form>
            <div
              v-if="expenseMessage"
              class="receipt-message"
              :class="expenseMessageTone"
            >
              {{ expenseMessage }}
            </div>
            <div
              v-if="canReadProjectExpenseLedger"
              class="expense-table-wrap jg-workspace-scroll"
            >
              <table>
                <thead>
                  <tr>
                    <th>支出单号</th>
                    <th>类型</th>
                    <th>付款主体</th>
                    <th>申请金额</th>
                    <th>已批金额</th>
                    <th>已实付</th>
                    <th>付款方式</th>
                    <th>状态</th>
                    <th>附件</th>
                    <th>审批单</th>
                    <th>采购执行</th>
                    <th>收货确认</th>
                    <th>提交时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody v-if="projectExpenseRows.length">
                  <tr
                    v-for="row in projectExpenseRows"
                    :key="row.id"
                  >
                    <td>
                      <JgBusinessRecordLink
                        :new-tab="true"
                        :to="projectExpenseApprovalDetailPath(selectedProjectId, row.id)"
                        :label="row.code"
                        mono
                      />
                    </td>
                    <td>{{ expenseTypeLabel(row.expenseType) }} · {{ expenseSubtypeLabel(row.expenseSubtype) }}</td>
                    <td>{{ row.paymentSubject }}</td>
                    <td>{{ formatCents(row.requestedAmountCents) }}</td>
                    <td>{{ formatCents(row.approvedAmountCents) }}</td>
                    <td>{{ formatCents(row.paidAmountCents) }}</td>
                    <td>{{ expensePaymentMethodLabel(row.paymentMethod) }}</td>
                    <td>{{ expenseStatusLabel(row.status) }}</td>
                    <td>{{ row.hasAttachment ? "已上传" : "未上传" }}</td>
                    <td>{{ row.hasApprovalPdf ? "已生成" : "未生成" }}</td>
                    <td>{{ row.expenseType === "spot_purchase" ? (row.isPurchaseExecuted ? "已执行" : "待执行") : "-" }}</td>
                    <td>{{ row.expenseType === "spot_purchase" ? (row.isReceiptConfirmed ? "已确认" : "待确认") : "-" }}</td>
                    <td>{{ formatDateTime(row.createdAt) }}</td>
                    <td>
                      <button
                        type="button"
                        class="table-action"
                        @click="selectExpenseRow(row)"
                      >
                        处理
                      </button>
                    </td>
                  </tr>
                </tbody>
                <tbody v-else>
                  <tr>
                    <td
                      class="empty-cell"
                      colspan="14"
                    >
                      暂无支出明细
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <t-pagination
              v-if="canReadProjectExpenseLedger && projectExpensePagination.total > projectExpensePagination.pageSize"
              :current="projectExpensePagination.page"
              :page-size="projectExpensePagination.pageSize"
              :total="projectExpensePagination.total"
              @current-change="changeExpenseLedgerPage"
            />

            <section
              v-if="canReadProjectExpenseLedger && selectedExpenseRow"
              class="expense-action-panel"
            >
              <div class="expense-action-head">
                <div>
                  <h3>处理支出单：{{ selectedExpenseRow.code }}</h3>
                  <p>
                    {{ expenseTypeLabel(selectedExpenseRow.expenseType) }} ·
                    {{ expenseSubtypeLabel(selectedExpenseRow.expenseSubtype) }} ·
                    {{ expenseStatusLabel(selectedExpenseRow.status) }}
                  </p>
                </div>
                <button
                  type="button"
                  class="secondary-button"
                  @click="clearSelectedExpenseRow"
                >
                  取消选择
                </button>
              </div>
              <div class="receipt-form">
                <label>
                  <span>采购执行日期</span>
                  <input
                    v-model="expenseActionForm.purchaseExecutedAt"
                    type="date"
                  >
                </label>
                <label>
                  <span>采购执行备注</span>
                  <input v-model.trim="expenseActionForm.purchaseExecutionNote">
                </label>
                <label>
                  <span>采购执行确认密码</span>
                  <input
                    v-model="expenseActionForm.purchaseExecutionPassword"
                    type="password"
                    autocomplete="current-password"
                  >
                </label>
              </div>
              <div class="expense-action-buttons">
                <button
                  v-if="['approval_pending', 'approved_pending_payment', 'partially_paid', 'paid', 'payment_blocked'].includes(selectedExpenseRow.status)"
                  type="button"
                  class="secondary-button"
                  @click="openExpenseApprovalDetail(selectedExpenseRow)"
                >
                  打开审批详情
                </button>
                <button
                  v-if="canRecordPurchaseExecution(selectedExpenseRow)"
                  type="button"
                  :disabled="expenseActionBusy !== ''"
                  @click="submitExpensePurchaseExecution"
                >
                  登记采购执行
                </button>
                <button
                  v-if="selectedExpenseRow.hasAttachment"
                  type="button"
                  class="secondary-button"
                  :disabled="expenseActionBusy !== ''"
                  @click="downloadExpenseAttachment"
                >
                  下载申请附件
                </button>
                <button
                  v-if="selectedExpenseRow.hasApprovalPdf"
                  type="button"
                  class="secondary-button"
                  :disabled="expenseActionBusy !== ''"
                  @click="downloadExpenseApprovalPdf"
                >
                  下载审批单
                </button>
              </div>
              <div
                v-if="expenseActionMessage"
                class="receipt-message"
                :class="expenseActionMessageTone"
              >
                {{ expenseActionMessage }}
              </div>
            </section>
          </section>
        </template>
      </t-tab-panel>

      <t-tab-panel
        v-if="selectedProjectId"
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
        value="settings"
        label="项目设置"
      >
        <ProjectOperatingProfilePanel
          v-if="visitedTabs.has('settings')"
          :project-id="selectedProjectId"
        />
      </t-tab-panel>
    </t-tabs>
    <div ref="relationshipLedgerAnchor">
      <ContractRelationshipLedger
        v-if="relationshipLedgerMounted && (typeof route.query.projectId !== 'string' || !route.query.projectId || selectedProjectId)"
        :project-id="selectedProjectId"
      />
    </div>

    <SensitiveActionDialog
      v-if="overview?.canExportOperatingProjection"
      v-model="operatingProjectionExportVisible"
      title="确认导出经营汇总明细"
      description="导出文件包含当前项目的财务经营明细。请输入当前登录密码确认本人操作。"
      confirm-text="确认并导出"
      confirm-theme="primary"
      :require-password="true"
      :loading="operatingProjectionExportBusy"
      :error="operatingProjectionExportError"
      @confirm="submitOperatingProjectionExport"
      @cancel="closeOperatingProjectionExport"
    />

    <t-dialog
      v-model:visible="ownerSettlementVisible"
      header="登记业主结算"
      :confirm-btn="{ content: pendingOwnerSettlement ? '重试原登记' : '登记结算', loading: ownerSettlementSubmitting }"
      @confirm="submitOwnerSettlement"
    >
      <form
        class="receipt-form"
        @submit.prevent="submitOwnerSettlement"
      >
        <label>
          业主名称
          <t-input
            v-model="ownerSettlementForm.ownerName"
            maxlength="200"
            :disabled="ownerSettlementFormLocked"
          />
        </label>
        <label>
          结算日期
          <t-date-picker
            v-model="ownerSettlementForm.settledAt"
            format="YYYY-MM-DD"
            :disabled="ownerSettlementFormLocked"
          />
        </label>
        <label>
          结算金额（元，负数冲减）
          <t-input
            v-model="ownerSettlementForm.amountYuan"
            :disabled="ownerSettlementFormLocked"
          />
        </label>
        <label>
          业主结算凭证
          <input
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
            :disabled="ownerSettlementFormLocked"
            @change="selectOwnerSettlementVoucher"
          >
        </label>
      </form>
      <t-alert
        v-if="ownerSettlementError"
        theme="warning"
        :message="ownerSettlementError"
      />
    </t-dialog>

    <SensitiveActionDialog
      v-model="upstreamFundConfirmationVisible"
      title="确认上游资金事实"
      :description="upstreamFundConfirmationDescription"
      confirm-text="确认并冻结签名"
      confirm-theme="primary"
      :require-password="true"
      :loading="upstreamFundConfirmationBusy"
      :error="upstreamFundConfirmationError"
      @confirm="submitUpstreamFundConfirmation"
      @cancel="closeUpstreamFundConfirmation"
    />

    <ConstructionEnterprisePaymentDialog
      v-if="selectedProjectId"
      v-model="constructionPaymentVisible"
      :project-id="selectedProjectId"
      @saved="loadOverview"
    />

    <ConstructionEnterprisePaidDrawer
      v-if="selectedProjectId"
      v-model="constructionPaidVisible"
      :project-id="selectedProjectId"
      :can-confirm="canConfirmConstructionPayment"
    />

    <ConstructionEnterpriseDeductionDrawer
      v-if="selectedProjectId"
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
      v-model="expenseLeaveDialogVisible"
      title="放弃未提交的项目支出填写？"
      description="当前内容仅保存在本页。继续后会清空未提交的表单，不会创建、删除或修改任何后端业务记录。"
      confirm-text="确认放弃填写"
      confirm-theme="danger"
      @confirm="resolveExpenseLeave(true)"
      @cancel="resolveExpenseLeave(false)"
    />
  </section>

  <t-dialog
    v-model:visible="costAttributionDialogVisible"
    :header="costAttributionReview ? '确认公共现金成本归属' : '发起公共现金成本归属'"
    :confirm-btn="costAttributionReview ? '提交复核' : '发起确认'"
    :loading="costAttributionBusy"
    @confirm="costAttributionReview ? submitCostAttributionReview() : submitCostAttribution()"
  >
    <template v-if="costAttributionReview">
      <p>承担公司：{{ costAttributionReview.companyName }}</p>
      <p v-if="costAttributionReview.attributedAmountCents">确认范围：{{ formatCents(costAttributionReview.attributedAmountCents) }}</p>
      <p>操作：{{ costAttributionReviewDecision === 'confirm' ? '确认归属' : '退回' }}</p>
      <label>原因<t-textarea v-model="costAttributionReviewReason" /></label>
      <label v-if="costAttributionReview.requestedByUserId === auth.user?.id">本人密码<t-input
        v-model="costAttributionReviewPassword"
        type="password"
      /></label>
    </template>
    <template v-else>
      <p v-if="costAttributionCandidate?.expenseCashCostLinkId">
        原费用 {{ costAttributionCandidate.sourceBusinessCode }} · 本次可归属 {{ formatCents(costAttributionCandidate.amountCents) }}
      </p>
      <label>成本承担公司
        <t-select v-model="costAttributionCompanyId">
          <t-option
            v-for="company in participatingCompanyOptions"
            :key="company.id"
            :label="company.name"
            :value="company.id"
          />
        </t-select>
      </label>
      <label>归属确认原因<t-textarea v-model="costAttributionReason" /></label>
    </template>
  </t-dialog>
</template>

<script setup lang="ts">
import { chinaDateOnly, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import CompanyBankEventSelect from "../../components/CompanyBankEventSelect.vue";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
const ContractRelationshipLedger = defineAsyncComponent(() =>
  import("../../components/ContractRelationshipLedger.vue").then((m) => m.default)
);
import { useRoute, useRouter } from "vue-router";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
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
  fetchProjectUpstreamFundFacts,
  fetchProjectUpstreamFundConfirmationCapability,
  fetchProjectUpstreamFundReferenceOptions,
  fetchProjectUpstreamFundRecordCapability,
  fetchProjectUpdateCapability,
  fetchProjects,
  recordProjectExpensePurchaseExecution,
  recordProjectOwnerSettlement,
  recordProjectUpstreamFundFact,
  uploadProjectExpensePrivateFile,
  uploadProjectOwnerSettlementFile,
  uploadProjectUpstreamFundPrivateFile,
  updateProject,
  type ProjectContractDrilldownRowReadModel,
  type ProjectExpensePaymentMethod,
  type ProjectExpenseRequestListReadModel,
  type ProjectExpenseSubtype,
  type ProjectExpenseType,
  type ProjectOperatingOverviewReadModel,
  type RecordProjectOwnerSettlementPayload,
  type ProjectUpstreamFundBasisType,
  type ProjectUpstreamFundFactReadModel,
  type ProjectUpstreamFundReferenceOptionsReadModel,
  type ProjectUpstreamFundFactType,
  type ProjectOptionReadModel,
  type OperatingProjectionExportKind
} from "../../api/core-flow-read.api";
import { OPERATING_PROJECTION_ROW_STATUSES, OPERATING_PROJECTION_ROW_STATUS_LABELS,
  type BusinessEntryDraftPayload, type BusinessEntrySceneDefinition,
  type OperatingProjectionRowStatus, type DraftLedgerView, type RoleKey } from "@jiangkong/shared-domain";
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
  fetchProjectParticipatingCompanyOptions,
  type ProjectParticipatingCompanyOption
} from "../../api/project-operating-profile.api";
import {
  fetchProjectCloseProfitWorkbench,
  reconcileProjectCloseImpacts,
  type ProjectCloseProfitWorkbenchReadModel
} from "../../api/project-close-profit.api";
import { useAuthStore } from "../../auth/auth.store";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import AffiliateBusinessLedgerPanel from "./components/AffiliateBusinessLedgerPanel.vue";
import ConstructionEnterprisePaymentDialog from "./components/ConstructionEnterprisePaymentDialog.vue";
import ConstructionEnterprisePaidDrawer from "./components/ConstructionEnterprisePaidDrawer.vue";
import ConstructionEnterpriseDeductionDrawer from "./components/ConstructionEnterpriseDeductionDrawer.vue";
import ProjectPersonnelPanel from "./components/ProjectPersonnelPanel.vue";
import ProjectRenameForm from "./components/ProjectRenameForm.vue";
import ProjectCreateForm from "./components/ProjectCreateForm.vue";
import ProjectLifecyclePanel from "./components/ProjectLifecyclePanel.vue";
import AffiliateCompanyContractPanel from "./components/AffiliateCompanyContractPanel.vue";
import ProjectContractsTabPanel from "./components/ProjectContractsTabPanel.vue";
import ProjectFinancingQuotaPanel from "./components/ProjectFinancingQuotaPanel.vue";
import ProjectOperatingProfilePanel from "./components/ProjectOperatingProfilePanel.vue";
import ProjectCloseProfitPanel from "./components/ProjectCloseProfitPanel.vue";
import OperatingMetricPanel from "./components/OperatingMetricPanel.vue";
import { loadOptionalProjectUpstreamFundFacts } from "./project-operating-overview.loader";
import {
  expensePaymentMethodLabel,
  expensePaymentMethodOptions,
  expenseSubtypeLabel,
  expenseTypeLabel,
  expenseTypeOptions,
  projectExpenseApprovalDetailPath,
  subtypeOptionsFor
} from "./project-expense.config";
import {
  buildExecutiveProjectOverview,
  buildProjectBusinessEntries,
  contractDrilldownCategoryBadge,
  contractDrilldownPaidHints,
  contractDrilldownSourceLabel,
  contractDrilldownTableColumns,
  formatContractDrilldownAmount,
  formatContractDrilldownMoneyCents,
  formatExecutiveMoneyCents,
  formatNonOperatingIncome,
  formatOperatingEvidenceSummary,
  formatV2ContractAmount,
  hasUpwardContractCommitment,
  isContractDrilldownUpward,
  type ExecutiveProjectOverview
} from "./project-operating.config";

type ProjectExpenseRow = ProjectExpenseRequestListReadModel["rows"][number];

const GLOBAL_PROJECT_OVERVIEW_ROLE_KEYS = new Set<RoleKey>([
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
  "super_admin"
]);

interface ReceiptFormState {
  bankObservationReference:string;
  factType: ProjectUpstreamFundFactType;
  basisType: ProjectUpstreamFundBasisType;
  occurredAt: string;
  amountYuan: string;
  counterpartyName: string;
  upstreamSettlementId: string;
  companyEntityId: string;
  affiliateCompanyContractId: string;
  affiliateSettlementFactId: string;
  invoiceRecordId: string;
  deductionCategory: "management_fee" | "tax" | "deposit" | "insurance" | "other";
  description: string;
  voucherFile: File | null;
}

interface ProjectExpenseFormState {
  code: string;
  expenseType: ProjectExpenseType;
  expenseSubtype: ProjectExpenseSubtype;
  paymentSubject: string;
  reason: string;
  amountYuan: string;
  paymentMethod: ProjectExpensePaymentMethod;
  counterpartyName: string;
  counterpartyAccountName: string;
  counterpartyBankName: string;
  counterpartyBankAccount: string;
  attachmentFile: File | null;
}

interface ProjectExpenseActionFormState {
  purchaseExecutedAt: string;
  purchaseExecutionNote: string;
  purchaseExecutionPassword: string;
}

const auth = useAuthStore();
const router = useRouter();
const canRegisterProjectAdvance = computed(() => auth.user?.globalRoleKeys.some(role =>
  role === "finance_staff" || role === "finance_director" || role === "comprehensive_director"
) ?? false);
const route = useRoute();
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
const activeTab = ref(
  routeAffiliatePaymentRequestId.value
    ? "affiliate-business"
    : route.query.tab === "contracts" || routeContractsQuickAction.value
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
const projectMaintenanceMode = ref<"create" | "rename" | "status">("rename");
const selectedProjectName = ref("");
usePageTitle(
  () => {
    const projectName = overview.value?.project.name ?? selectedProjectName.value;
    return projectName
      ? buildRecordPageTitle({
          name: projectName,
          fallback: "项目经营"
        })
      : "项目经营";
  },
  { fallback: "项目经营" }
);
const receiptSubmitting = ref(false);
const upstreamReceiptPassword = ref("");
const receiptMessage = ref("");
const receiptMessageTone = ref<"success" | "danger">("success");
const receiptForm = ref<ReceiptFormState>(createReceiptForm());
const receiptEntryDefinition = ref<BusinessEntrySceneDefinition | null>(null);
const receiptEntryDefinitionError = ref("");
const receiptEntryErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const participatingCompanyOptions = ref<ProjectParticipatingCompanyOption[]>([]);
const participatingCompanyError = ref("");
const upstreamFundReferenceOptions = ref<ProjectUpstreamFundReferenceOptionsReadModel | null>(null);
const upstreamFundFacts = ref<ProjectUpstreamFundFactReadModel[]>([]);
const upstreamFundFactsNextCursor = ref<string | null>(null);
const upstreamFundFactsLoadingMore = ref(false);
const upstreamFundFactsError = ref("");
const upstreamFundReferenceOptionsError = ref("");
const receiptVoucherInput = ref<HTMLInputElement | null>(null);
const selectedUpstreamFundFact = ref<ProjectUpstreamFundFactReadModel | null>(null);
const upstreamFundConfirmationVisible = ref(false);
const upstreamFundConfirmationBusy = ref(false);
const upstreamFundConfirmationError = ref("");
const expenseSubmitting = ref(false);
const expenseMessage = ref("");
const expenseMessageTone = ref<"success" | "danger">("success");
const expenseAttachmentInput = ref<HTMLInputElement | null>(null);
const expenseForm = ref<ProjectExpenseFormState>(createProjectExpenseForm());
const selectedExpenseRow = ref<ProjectExpenseRow | null>(null);
const expenseActionForm = ref<ProjectExpenseActionFormState>(createProjectExpenseActionForm());
const expenseActionBusy = ref("");
const expenseActionMessage = ref("");
const expenseActionMessageTone = ref<"success" | "danger">("success");
const expenseLedgerView = ref<DraftLedgerView>("formal_ledger");
const expenseLedgerLoading = ref(false);
const expenseLedgerPage = ref(1);
const expenseLedgerPageSize = 20;
const expenseFormBaseline = ref(projectExpenseFormSnapshot(expenseForm.value));
const expenseLeaveDialogVisible = ref(false);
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
  value, label: OPERATING_PROJECTION_ROW_STATUS_LABELS[value]
}));
const operatingProjectionExportBusy = ref(false);
const operatingProjectionExportError = ref("");
const operatingProjectionExportMessage = ref("");
const operatingProjectionExportProjectId = ref("");
let resolvePendingExpenseLeave: ((decision: boolean) => void) | null = null;

const operatingProjectionExportOptions: Array<{
  label: string;
  value: OperatingProjectionExportKind;
}> = [
  { label: "项目经营台账明细", value: "project_operating_ledger_detail" },
  { label: "施工企业资金核对", value: "construction_enterprise_funds_reconciliation" },
  { label: "公司项目资金分户账", value: "company_project_funds_subledger" },
  { label: "应收应付现金流明细", value: "receivable_payable_cashflow_detail" },
  { label: "历史接管覆盖与证据缺口", value: "takeover_coverage_evidence_gap" }
];

const expenseFormDirty = computed(
  () => projectExpenseFormSnapshot(expenseForm.value) !== expenseFormBaseline.value
);
const expenseLeaveGuard = useUnsavedChangesGuard({
  isDirty: expenseFormDirty,
  confirmLeave: () => new Promise<boolean>((resolve) => {
    resolvePendingExpenseLeave?.(false);
    resolvePendingExpenseLeave = resolve;
    expenseLeaveDialogVisible.value = true;
  })
});

const summaryItems = computed(() => {
  const counts = overview.value?.counts ?? { contracts: 0, settlements: 0, payments: 0 };
  return [
    { label: "合同", value: String(counts.contracts) },
    { label: "结算", value: String(counts.settlements) },
    { label: "付款", value: String(counts.payments) },
    { label: "可用资金", value: formatCents(overview.value?.cash.availableFundsCents ?? null) }
  ];
});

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

const affiliateCompanyContractSelectOptions = computed(() =>
  (upstreamFundReferenceOptions.value?.affiliateCompanyContracts ?? [])
    .filter(
      (contract) =>
        !receiptForm.value.companyEntityId ||
        contract.companyEntityId === receiptForm.value.companyEntityId
    )
    .map((contract) => ({
      label: `${contract.contractReference} · ${contract.contractName} · ${contract.companyEntityNameSnapshot}`,
      value: contract.id
    }))
);

const affiliateSettlementSelectOptions = computed(() =>
  (upstreamFundReferenceOptions.value?.affiliateSettlements ?? [])
    .filter(
      (settlement) =>
        !receiptForm.value.affiliateCompanyContractId ||
        settlement.affiliateCompanyContractId ===
          receiptForm.value.affiliateCompanyContractId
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
  (upstreamFundReferenceOptions.value?.upstreamSettlements ?? []).map(
    (settlement) => ({
      label: `${settlement.periodLabel} · ${settlement.approvingPartyName} · ${formatCents(settlement.approvedAmountCents)}`,
      value: settlement.id
    })
  )
);

const receiptEntryOptionsByField = computed(() => ({
  companyEntityId: participatingCompanySelectOptions.value,
  affiliateCompanyContractId: affiliateCompanyContractSelectOptions.value,
  affiliateSettlementFactId: affiliateSettlementSelectOptions.value,
  invoiceRecordId: invoiceRecordSelectOptions.value,
  upstreamSettlementId: upstreamSettlementSelectOptions.value
}));

const receiptEntryPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({
    sceneKey: "project_upstream_fund_fact",
    definitionVersion: receiptEntryDefinition.value?.version,
    target: {
      entityType: "project_upstream_fund_fact",
      entityId: selectedProjectId.value
    },
    values: Object.fromEntries(
      Object.entries(receiptForm.value).filter(([key]) => key !== "voucherFile")
    )
  }),
  set: (payload) => {
    const values = payload.values;
    const previousCompany = receiptForm.value.companyEntityId;
    const previousContract = receiptForm.value.affiliateCompanyContractId;
    for (const key of Object.keys(receiptForm.value) as Array<keyof ReceiptFormState>) {
      if (key === "voucherFile" || !(key in values)) continue;
      const value = values[key];
      if (typeof value === "string") {
        (receiptForm.value[key] as string) = value;
      }
    }
    if (receiptForm.value.companyEntityId !== previousCompany) {
      handleRemittanceCompanyChange();
    } else if (receiptForm.value.affiliateCompanyContractId !== previousContract) {
      handleAffiliateCompanyContractChange();
    }
    receiptEntryErrors.value = [];
  }
});

const projectBusinessEntries = computed(() =>
  buildProjectBusinessEntries(overview.value?.project.name ?? selectedProjectName.value, {
    contracts: overview.value?.counts.contracts ?? 0,
    settlements: overview.value?.counts.settlements ?? 0,
    payments: overview.value?.counts.payments ?? 0
  })
);

const projectExpenseRows = computed<ProjectExpenseRow[]>(() => projectExpenses.value?.rows ?? []);
const upstreamFundRows = computed<ProjectUpstreamFundFactReadModel[]>(
  () => upstreamFundFacts.value
);
const upstreamFundConfirmationDescription = computed(() => {
  const fact = selectedUpstreamFundFact.value;
  if (!fact) return "";
  return fact.basisType === "oral"
    ? `该记录只有口头通知。财务主管确认后将冻结本人当前手写签名；${fact.factTypeLabel} ${formatCents(fact.amountCents)}。`
    : `确认后将冻结本人当前手写签名，且该事实只能通过追加更正或反向处理；${fact.factTypeLabel} ${formatCents(fact.amountCents)}。`;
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
  () => auth.user?.globalRoleKeys.some((role) => role === "chairman" || role === "comprehensive_director" || role === "general_manager" || role === "deputy_general_manager") ?? false
);

const canManageProjectEntities = computed(
  () => auth.user?.globalRoleKeys.some((role) => role === "chairman" || role === "comprehensive_director") ?? false
);

const canViewExecutiveOverview = computed(
  () =>
    auth.user?.globalRoleKeys.some((role) => GLOBAL_PROJECT_OVERVIEW_ROLE_KEYS.has(role)) ?? false
);

const ownerSettlementVisible = ref(false);
const ownerSettlementProject = ref("");
const ownerSettlementError = ref("");
const ownerSettlementSubmitting = ref(false);
const ownerSettlementForm = reactive({ ownerName: "", settledAt: "", amountYuan: "", file: null as File | null });
const ownerSettlementAttempts = reactive(new Map<string, RecordProjectOwnerSettlementPayload>());
const pendingOwnerSettlement = computed(() => ownerSettlementAttempts.get(JSON.stringify([auth.user?.id, ownerSettlementProject.value])));
const ownerSettlementFormLocked = computed(() => ownerSettlementSubmitting.value || !!pendingOwnerSettlement.value);
const canOpenOwnerSettlement = computed(() => auth.user?.roleKeys.some(role =>
  role === "comprehensive_director" || role === "finance_accountant" || role === "finance_director"
) ?? false);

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
      ownerName: pending?.ownerName ?? "", settledAt: pending?.settledAt ?? "",
      amountYuan: pending?.amountYuan ?? "", file: null
    });
    ownerSettlementError.value = pending ? "上次结果仍待核对，请重试原登记。" : "";
    ownerSettlementVisible.value = true;
  } catch (error) {
    message.value = formatUnknownApiError(error, "当前项目不能登记业主结算");
  }
}

async function recordOwnerSettlementWithCapability(projectId: string, body: RecordProjectOwnerSettlementPayload) {
  const capability = await fetchProjectOwnerSettlementCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_owner_settlement");
  if (!operationAllowed) throw new Error("当前岗位不能登记该项目的业主结算");
  return recordProjectOwnerSettlement(projectId, body);
}

async function uploadOwnerSettlementFileWithCapability(projectId: string, file: File, idempotencyKey: string) {
  const capability = await fetchProjectOwnerSettlementCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("record_owner_settlement");
  if (!operationAllowed) throw new Error("当前岗位不能上传该项目的业主结算凭证");
  return uploadProjectOwnerSettlementFile(projectId, file, idempotencyKey);
}

function openOwnerPayment() {
  if (!pendingReceiptAttempt.value) {
    receiptForm.value.factType = "owner_payment_to_affiliate";
    receiptForm.value.basisType = "written";
  }
  activeTab.value = "operations";
}

function selectOwnerSettlementVoucher(event: Event) {
  ownerSettlementForm.file = (event.target as HTMLInputElement).files?.[0] ?? null;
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
      const amountYuan = normalizeBusinessAmount(ownerSettlementForm.amountYuan.trim(), { allowNegative: true });
      if (!ownerName || !settledAt || !file || !amountYuan || amountYuan === "0.0000") {
        ownerSettlementError.value = "请填写业主、结算日期和非零金额，并上传凭证。";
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
    ownerSettlementVisible.value = false;
    if (actorId === auth.user?.id && projectId === selectedProjectId.value) await loadOverview();
  } catch (error) {
    if (!previousAttempt && error instanceof Error && "status" in error &&
      (error.status === 400 || error.status === 403 || error.status === 404)) {
      ownerSettlementAttempts.delete(attemptKey);
    }
    ownerSettlementError.value = formatUnknownApiError(error, "业主结算登记失败");
    if (ownerSettlementAttempts.has(attemptKey)) ownerSettlementError.value += " 请重试原登记核对结果。";
  } finally {
    ownerSettlementSubmitting.value = false;
  }
}

const constructionPaymentVisible = ref(false);
const constructionPaidVisible = ref(false);
const constructionDeductionVisible = ref(false);
const canRecordUpstreamFunds = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      ["finance_director", "finance_accountant", "comprehensive_director"].includes(role)
    ) ?? false
);
const canRecordConstructionPayments = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      ["comprehensive_director", "finance_accountant", "finance_director"].includes(role)
    ) ?? false
);
const canConfirmConstructionPayment = computed(
  () => auth.user?.roleKeys.includes("finance_director") ?? false
);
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
const canRequestCostAttribution = computed(
  () =>
    auth.user?.roleKeys.some((role) =>
      ["comprehensive_director", "finance_accountant", "finance_director"].includes(role)
    ) ?? false
);
const canReviewCostAttribution = computed(
  () => auth.user?.roleKeys.includes("finance_director") ?? false
);

function parseCentsBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    const parsed = BigInt(value);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

const cockpitHeroKpis = computed(() => {
  const cur = overview.value;
  if (!cur) return [];
  const cash = cur.cash;
  const business = cur.business;
  const proj = cur.operatingProjection;
  const lockedCents = (
    parseCentsBigInt(proj.restrictions.necessaryExpenseReserveCents) +
    parseCentsBigInt(proj.restrictions.projectDisputedFundsCents) +
    parseCentsBigInt(proj.restrictions.estimatedClearingExpenseCents)
  ).toString();
  const grossProfitText = business.grossProfitYuan
    ? `¥${business.grossProfitYuan}`
    : formatCents(business.grossProfitCents ?? null);
  const incomeText = business.operatingIncomeYuan
    ? `¥${business.operatingIncomeYuan}`
    : formatCents(business.operatingIncomeCents ?? null);
  const nonOpIncomeText = formatNonOperatingIncome(business);
  const hasNonOpIncome =
    parseCentsBigInt(business.nonOperatingIncomeCents ?? proj.operating.nonOperatingIncomeCents ?? "0") !== 0n;
  const costText = business.operatingCostYuan
    ? `¥${business.operatingCostYuan}`
    : formatCents(business.operatingCostCents ?? null);
  return [
    {
      label: "项目可用现金",
      value: formatCents(cash.availableFundsCents ?? null),
      meta: `实际到账 ${formatCents(cash.actualReceiptsCents ?? null)} · 已实付 ${formatCents(cash.actualPaidCents ?? "0")}`,
      tone: "brand"
    },
    {
      label: "当前经营毛利",
      value: grossProfitText,
      meta: hasNonOpIncome
        ? `经营收入 ${incomeText} · 营业外收入 ${nonOpIncomeText} · 经营成本 ${costText}`
        : `经营收入 ${incomeText} · 经营成本 ${costText}`,
      tone: ""
    },
    {
      label: "可分配利润上限",
      value: formatCents(proj.distribution.currentDistributableProfitCents ?? null),
      meta: `预留与争议锁定 ${formatCents(lockedCents)}`,
      tone: ""
    },
    {
      label: "下游应付余额",
      value: formatCents(proj.operating.payableCents ?? null),
      meta: `审批中 ${formatCents(cash.approvalPendingOccupancyCents ?? null)} · 待付 ${formatCents(cash.approvedPendingPaymentCents ?? null)}`,
      tone: ""
    }
  ];
});

const cashWaterfall = computed(() => {
  const cur = overview.value;
  if (!cur) {
    return { total: 0, paidPct: 0, lockedPct: 0, freePct: 0, baseLabel: "—", paidLabel: "—", lockedLabel: "—", freeLabel: "—" };
  }
  const paid = parseCentsBigInt(cur.cash.actualPaidCents);
  const locked =
    parseCentsBigInt(cur.operatingProjection.restrictions.necessaryExpenseReserveCents) +
    parseCentsBigInt(cur.operatingProjection.restrictions.projectDisputedFundsCents) +
    parseCentsBigInt(cur.operatingProjection.restrictions.estimatedClearingExpenseCents);
  const free = parseCentsBigInt(cur.cash.availableFundsCents);
  const sum = paid + locked + free;
  if (sum <= 0n) {
    return { total: 0, paidPct: 0, lockedPct: 0, freePct: 0, baseLabel: "¥0.00", paidLabel: "¥0.00", lockedLabel: "¥0.00", freeLabel: "¥0.00" };
  }
  const paidPct = Number((paid * 100n) / sum);
  const lockedPct = Number((locked * 100n) / sum);
  const freePct = Math.max(0, 100 - paidPct - lockedPct);
  return {
    total: Number(sum),
    paidPct,
    lockedPct,
    freePct,
    baseLabel: formatCents(cur.cash.actualReceiptsCents ?? sum.toString()),
    paidLabel: formatCents(paid.toString()),
    lockedLabel: formatCents(locked.toString()),
    freeLabel: formatCents(free.toString())
  };
});

const OPERATING_LABEL_GLOSSARY_MAP: Record<string, string> = {
  可用资金: "经营净现金流",
  已实付: "实付净额",
  审批中预占: "在途占用",
  已批待付款: "已批待付",
  已批待付: "已批待付",
  生效合同额: "含税合同额",
  "对上合同额（内部往来，不并入下游合同额）": "表外对上合同",
  生效结算额: "累计生效结算",
  结算可付额: "可付余额",
  未结算业主预付款: "暂付款",
  必要费用准备: "必要费用准备",
  垫资本金: "垫资本金",
  应付未付: "应付未付"
};

function glossaryTermForOperatingLabel(label: string): string | undefined {
  return OPERATING_LABEL_GLOSSARY_MAP[label];
}

const VALID_OPERATING_TABS = new Set([
  "overview",
  "contracts",
  "operations",
  "affiliate-business",
  "close-profit",
  "settings"
]);

function syncOperatingRouteQuery(projectId: string, tab: string) {
  const nextQuery = { ...route.query } as Record<string, unknown>;
  if (projectId) nextQuery.projectId = projectId;
  else delete nextQuery.projectId;
  if (tab && tab !== "overview" && VALID_OPERATING_TABS.has(tab)) {
    nextQuery.tab = tab;
  } else {
    delete nextQuery.tab;
  }
  const sameProject = (typeof route.query.projectId === "string" ? route.query.projectId : "") === (projectId || "");
  const sameTab =
    (typeof route.query.tab === "string" ? route.query.tab : "") ===
    (tab && tab !== "overview" && VALID_OPERATING_TABS.has(tab) ? tab : "");
  if (sameProject && sameTab) return;
  void router.replace({ path: route.path, query: nextQuery as Record<string, string>, hash: route.hash });
}

const cashItems = computed(() => {
  const cash = overview.value?.cash;
  return [
    { label: "我方实际到账", value: formatCents(cash?.actualReceiptsCents ?? null) },
    { label: "已确认施工企业拨款", value: formatCents(cash?.affiliateRemittanceCents ?? null) },
    { label: "历史收款口径", value: formatCents(cash?.legacyReceiptsCents ?? null) },
    { label: "供应商退款", value: formatCents(cash?.supplierRefundsCents ?? null) },
    { label: "可用资金", value: formatCents(cash?.availableFundsCents ?? null) },
    { label: "已实付", value: formatCents(cash?.actualPaidCents ?? "0") },
    { label: "审批中预占", value: formatCents(cash?.approvalPendingOccupancyCents ?? null) },
    { label: "已批待付款", value: formatCents(cash?.approvedPendingPaymentCents ?? null) },
    { label: "财务已记出账", value: formatCents(cash?.financeRecordedOutflowCents ?? null) }
  ];
});

const businessItems = computed(() => {
  const business = overview.value?.business;
  const upstream = overview.value?.upstreamFunds;
  const owner = overview.value?.ownerBalance;
  const showUpwardContractAmount = hasUpwardContractCommitment(business);
  return [
    {
      label: "生效合同额",
      value: formatV2ContractAmount({
        amountYuan: business?.effectiveContractAmountYuan,
        knownAmountYuan: business?.knownEffectiveContractAmountYuan,
        unknownCount: business?.unknownContractCount,
        fallbackCents: business?.effectiveContractAmountCents ?? "0"
      })
    },
    ...(showUpwardContractAmount
      ? [
          {
            label: "对上合同额（内部往来，不并入下游合同额）",
            value: formatV2ContractAmount({
              amountYuan: business?.upwardContractAmountYuan,
              knownAmountYuan: business?.upwardKnownContractAmountYuan,
              unknownCount: business?.upwardUnknownContractCount
            })
          }
        ]
      : []),
    { label: "生效结算额", value: formatCents(business?.effectiveSettlementAmountCents ?? null) },
    { label: "结算可付额", value: formatCents(business?.payableSettlementAmountCents ?? null) },
    { label: "业主已结算", value: owner ? `¥${owner.settlementYuan}` : "暂无数据" },
    { label: "业主已付", value: owner ? `¥${owner.receivedYuan}` : formatCents(upstream?.ownerPaymentCents ?? null) },
    { label: "业主未付", value: owner ? `¥${owner.outstandingYuan}` : "暂无数据" },
    { label: "未结算业主预付款", value: owner ? `¥${owner.advanceYuan}` : "暂无数据" },
    { label: "施工企业扣款", value: formatCents(upstream?.affiliateDeductionCents ?? null) },
    { label: "待核对到账差额", value: formatCents(upstream?.unreconciledReceiptDifferenceCents ?? null) },
    { label: "经营收入", value: business?.operatingIncomeYuan ? `¥${business.operatingIncomeYuan}` : formatCents(business?.operatingIncomeCents ?? null) },
    { label: "营业外收入（其他收入）", value: formatNonOperatingIncome(business) },
    {
      label: "施工企业已付金额（与项目对外支付不可相加）",
      value: formatCents(overview.value?.constructionEnterprisePaid?.paidCents ?? null)
    },
    {
      label: "项目对外支付（施工企业直接付下游 + 我方付下游）",
      value: formatCents(business?.projectExternalPaidCents ?? null)
    },
    {
      label: "施工企业超付提示",
      value: formatCents(overview.value?.constructionEnterprisePaid?.overpaidCents ?? "0")
    },
    { label: "经营成本", value: business?.operatingCostYuan ? `¥${business.operatingCostYuan}` : formatCents(business?.operatingCostCents ?? null) },
    { label: "毛利", value: business?.grossProfitYuan ? `¥${business.grossProfitYuan}` : formatCents(business?.grossProfitCents ?? null) }
  ];
});

function formatReceivable(yuan: string | null | undefined, cents: string | null | undefined) {
  if (yuan !== undefined) return yuan === null ? "暂无数据" : `¥${yuan}`;
  return formatCents(cents ?? null);
}

const receivablePayableItems = computed(() => {
  const operating = overview.value?.operatingProjection.operating;
  const attribution = overview.value?.operatingProjection.costAttribution;
  return [
    { label: "已确认收入", value: formatCents(operating?.confirmedIncomeCents ?? null) },
    { label: "营业外收入（其他收入）", value: formatNonOperatingIncome(operating) },
    { label: "已确认成本", value: operating?.confirmedCostYuan ? `¥${operating.confirmedCostYuan}` : formatCents(operating?.confirmedCostCents ?? null) },
    ...(overview.value?.operatingProjection.relationshipTotals ?? []).filter((row) => ["inside", "outside", "unclassified", "non_contract"].includes(row.relationship)).map((row) => ({ label: `${row.label}确认成本`, value: row.confirmedCostYuan != null ? `¥${row.confirmedCostYuan}` : formatCents(row.confirmedCostCents) })),
    { label: "对上内部应收（项目合并抵销）", value: formatReceivable(operating?.internalReceivableYuan, operating?.internalReceivableCents) },
    ...(overview.value?.operatingProjection.costAttribution?.byBearingCompany ?? []).map((row) => ({
      label: `${row.name ?? "成本承担公司"}确认成本`,
      value: row.costYuan != null ? `¥${row.costYuan}` : formatCents(row.costCents)
    })),
    {
      label: "待归属成本（承担公司未明）",
      value: attribution?.unattributedCostYuan != null ? `¥${attribution.unattributedCostYuan}` : formatCents(attribution?.unattributedCostCents ?? null)
    },
    {
      label: "公共现金支付成本",
      value: formatCents(overview.value?.operatingProjection.costAttribution?.publicCashCostCents ?? null)
    },
    { label: "业主及其他应收", value: formatReceivable(operating?.receivableYuan, operating?.receivableCents) },
    { label: "下游及其他应付", value: formatCents(operating?.payableCents ?? null) }
  ];
});

const subjectFundsItems = computed(() => {
  const funds = overview.value?.operatingProjection.actualFunds;
  const restrictions = overview.value?.operatingProjection.restrictions;
  return [
    { label: "施工企业账上项目资金", value: formatCents(funds?.constructionEnterpriseFundsCents ?? null) },
    { label: "我方公司持有项目资金", value: formatCents(funds?.companyProjectFundsCents ?? null) },
    { label: "我方公司为项目垫资", value: formatCents(funds?.companyAdvanceForProjectCents ?? null) },
    { label: "施工企业冻结资金", value: formatCents(restrictions?.constructionEnterpriseFrozenFundsCents ?? null) },
    { label: "必要费用准备", value: formatCents(restrictions?.necessaryExpenseReserveCents ?? null) },
    { label: "一般争议资金", value: formatCents(restrictions?.projectDisputedFundsCents ?? null) }
  ];
});

const profitIncomplete = computed(() => {
  const projection = overview.value?.operatingProjection;
  return (
    projection?.integrity.moneyComplete === false ||
    projection?.profitAndLoss.finalConfirmable === false
  );
});

const profitAndLossItems = computed(() => {
  const profit = overview.value?.operatingProjection.profitAndLoss;
  const distribution = overview.value?.operatingProjection.distribution;
  const currentProfitCents = profit?.currentOperatingProfitCents ?? null;
  const currentProfitYuan = profit?.currentOperatingProfitYuan;
  const knownCurrentProfit = currentProfitCents !== null || currentProfitYuan != null;
  const currentProfit = currentProfitCents === null && currentProfitYuan
    ? `¥${currentProfitYuan}`
    : formatCents(currentProfitCents);
  return [
    {
      label: knownCurrentProfit && profitIncomplete.value
        ? "当前经营盈亏（已知数，资料待补充）"
        : "当前经营盈亏",
      value: !knownCurrentProfit
        ? "暂不可确认（资料待核对）"
        : profitIncomplete.value
          ? `${currentProfit}（已知数，不作为最终利润）`
          : currentProfit
    },
    { label: "预计待清算费用", value: formatCents(profit?.estimatedClearingExpenseCents ?? null) },
    { label: "当前预计盈亏", value: formatCents(profit?.currentEstimatedProfitCents ?? null) },
    {
      label: "最终确认盈亏",
      value: profit?.finalConfirmable === false
        ? "暂不可确认（资料待补充）"
        : formatCents(profit?.finalConfirmedProfitCents ?? null)
    },
    { label: "当前可分配利润", value: formatCents(distribution?.currentDistributableProfitCents ?? null) }
  ];
});

const evidenceItems = computed(() => {
  const projection = overview.value?.operatingProjection;
  const evidence = projection?.evidence;
  const gapFactCount = evidence?.C.factCount ?? 0;
  return [
    { label: "统计截止日", value: projection?.asOf.businessDate ?? "—" },
    { label: "完整性", value: projection?.integrity.statusLabel ?? "—" },
    { label: "对账关系", value: projection?.restrictions.relationshipCompletenessLabel ?? "—" },
    { label: "已入账经营事实", value: formatOperatingEvidenceSummary([evidence?.A, evidence?.B]) },
    ...(gapFactCount > 0
      ? [{ label: "历史待补齐事项", value: formatOperatingEvidenceSummary([evidence?.C]) }]
      : [])
  ];
});

const executiveSummaryItems = computed(() => {
  const summary = executiveOverview.value?.summary;
  return [
    { label: "项目数", value: String(summary?.projectCount ?? 0) },
    {
      label: "生效合同额",
      value: formatV2ContractAmount({
        amountYuan: summary?.contractAmountYuan,
        knownAmountYuan: summary?.knownContractAmountYuan,
        unknownCount: summary?.unknownContractCount,
        fallbackCents: summary?.contractAmountCents ?? null,
        emptyText: "—"
      })
    },
    { label: "生效结算额", value: formatExecutiveMoneyCents(summary?.settlementAmountCents ?? null) },
    { label: "结算可付额", value: formatExecutiveMoneyCents(summary?.payableAmountCents ?? null) },
    { label: "实际收款", value: formatExecutiveMoneyCents(summary?.actualReceiptsCents ?? null) },
    { label: "供应商退款", value: formatExecutiveMoneyCents(summary?.supplierRefundsCents ?? null) },
    { label: "已实付", value: formatExecutiveMoneyCents(summary?.actualPaidCents ?? null) },
    { label: "已批待付", value: formatExecutiveMoneyCents(summary?.approvedPendingPaymentCents ?? null) },
    { label: "可用资金", value: formatExecutiveMoneyCents(summary?.availableFundsCents ?? null) },
    { label: "数据缺口", value: `${summary?.dataGapCount ?? 0} 项` }
  ];
});

function contractDrilldownRowClassName({ row }: { row: Record<string, unknown> }): string {
  return isContractDrilldownUpward(row as unknown as ProjectContractDrilldownRowReadModel)
    ? "drilldown-row--upward"
    : "";
}

const visitedTabs = ref<Set<string>>(new Set(["overview"]));
const operationsLoadedForProject = ref("");
const closeProfitLoadedForProject = ref("");
const relationshipLedgerAnchor = ref<HTMLElement | null>(null);
const relationshipLedgerMounted = ref(
  Boolean(route.query.ledgerSection || route.query.contractHandling)
);
let relationshipLedgerObserver: IntersectionObserver | null = null;
let overviewAbortController: AbortController | null = null;

watch(
  activeTab,
  (tab) => {
    if (!visitedTabs.value.has(tab)) {
      visitedTabs.value = new Set([...visitedTabs.value, tab]);
    }
    const projectId = selectedProjectId.value;
    if (!projectId) return;
    syncOperatingRouteQuery(projectId, tab);
    if (tab === "operations" && operationsLoadedForProject.value !== projectId) {
      void loadOperationsTabData(projectId);
    } else if (tab === "close-profit" && closeProfitLoadedForProject.value !== projectId) {
      void loadCloseProfitTabData(projectId);
    }
  },
  { immediate: true }
);

watch(
  () => [route.query.projectId, route.query.tab] as const,
  ([rawProjectId, rawTab]) => {
    if (loadingProjects.value || projectSwitching.value) return;
    const requestedTab = typeof rawTab === "string" ? rawTab.trim() : "";
    const resolvedTab = requestedTab && VALID_OPERATING_TABS.has(requestedTab) ? requestedTab : "overview";
    if (resolvedTab !== activeTab.value) {
      activeTab.value = resolvedTab;
    }
    const requestedProject = typeof rawProjectId === "string" ? rawProjectId.trim() : "";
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
  if (!relationshipLedgerMounted.value && relationshipLedgerAnchor.value && typeof IntersectionObserver !== "undefined") {
    relationshipLedgerObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          relationshipLedgerMounted.value = true;
          relationshipLedgerObserver?.disconnect();
          relationshipLedgerObserver = null;
        }
      },
      { rootMargin: "240px 0px" }
    );
    relationshipLedgerObserver.observe(relationshipLedgerAnchor.value);
  } else {
    relationshipLedgerMounted.value = true;
  }
});
onBeforeUnmount(() => {
  overviewAbortController?.abort();
  overviewAbortController = null;
  relationshipLedgerObserver?.disconnect();
  relationshipLedgerObserver = null;
  overviewRequestOwner.invalidate();
});

async function loadProjects() {
  loadingProjects.value = true;
  message.value = "";
  try {
    projects.value = await fetchProjects();
    const requestedProject = typeof route.query.projectId === "string" ? route.query.projectId : "";
    selectedProjectId.value = requestedProject
      ? projects.value.find(project => project.id === requestedProject)?.id ?? ""
      : projects.value[0]?.id ?? "";
    const requestedTab = typeof route.query.tab === "string" ? route.query.tab.trim() : "";
    if (requestedTab && VALID_OPERATING_TABS.has(requestedTab)) {
      activeTab.value = requestedTab;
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
      canRecordUpstreamFunds.value
    ) {
      constructionDeductionVisible.value = true;
    }
    loadedProjectId.value = selectedProjectId.value;
    if (!canReadProjectOverview.value && canCreateProjectExpense.value) {
      activeTab.value = "operations";
    }
    if (!selectedProjectId.value && !requestedProject) projectMaintenanceMode.value = "create";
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
    if (!await expenseLeaveGuard.requestClose()) return false;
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
  projectMaintenanceMode.value = "status";
}

async function submitProject(values: Parameters<typeof createProject>[0]) {
  if (!canManageProjects.value) {
    return;
  }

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
    selectedProjectId.value = projects.value.find((project) => project.id === created.id)?.id ?? created.id;
    loadedProjectId.value = selectedProjectId.value;
    projectCreateRevision.value += 1;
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
  if (projectUpdating.value || !canManageProjects.value || !selectedProjectId.value) {
    return;
  }

  projectUpdating.value = true;
  projectMessage.value = "";
  try {
    const updated = await updateProjectWithCapability(selectedProjectId.value, {
      name: requiredText(name, "项目名称")
    });
    projects.value = projects.value.map((project) => (project.id === updated.id ? updated : project));
    selectedProjectName.value = updated.name;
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

async function createProjectWithCapability(
  body: Parameters<typeof createProject>[0]
) {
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

  // t-select updates v-model before emitting change. Restore the loaded project
  // while the user decides so no request can run against the new project early.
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
  const hasProjectionDrift = workbench.stages.some((stage) =>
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
    basis: { summary: "页面刷新检测到新的经营事实", evidenceFileIds: [] }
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
      fetchProjectFinancingQuotaWorkbench(projectId)
        .then((workbench) => ({ workbench, error: "" }))
        .catch((error: unknown) => ({
          workbench: null,
          error:
            error instanceof ProjectFinancingQuotaApiError && error.status === 403
              ? ""
              : formatUnknownApiError(error, "读取项目垫资额度失败")
        })),
      fetchProjectParticipatingCompanyOptions(projectId)
        .then((options) => ({ options, error: "" }))
        .catch((error: unknown) => ({
          options: [],
          error: formatUnknownApiError(error, "读取我方参与公司失败")
        })),
      canRecordUpstreamFunds.value
        ? fetchProjectUpstreamFundReferenceOptions(projectId)
            .then((options) => ({ options, error: "" }))
            .catch((error: unknown) => ({
              options: null,
              error: formatUnknownApiError(error, "读取上游资金业务关联选项失败")
            }))
        : Promise.resolve({ options: null, error: "" }),
      canRecordUpstreamFunds.value
        ? fetchBusinessEntryDefinition(
            "project_upstream_fund_fact",
            { scope: "project", projectId },
            { entityType: "project_upstream_fund_fact", entityId: projectId },
            "edit"
          )
            .then((definition) => ({ definition, error: "" }))
            .catch((error: unknown) => ({
              definition: null,
              error: formatUnknownApiError(error, "读取施工企业资金事实字段失败")
            }))
        : Promise.resolve({ definition: null, error: "" })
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
  selectedProjectName.value = projects.value.find((project) => project.id === selectedProjectId.value)?.name ?? "";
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
      operatingProjectionExportProjectId.value = "";
      operatingProjectionExportMessage.value = "CSV 已生成并开始下载。";
    })
    .catch((error: unknown) => {
      operatingProjectionExportError.value = formatUnknownApiError(
        error,
        "导出经营汇总明细失败"
      );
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
    costAttributionError.value = formatUnknownApiError(
      error,
      "读取成本归属失败"
    );
  }
}

function openCostAttributionDialog(candidate: CostAttributionCandidate) {
  costAttributionCandidate.value = candidate;
  costAttributionCompanyId.value = "";
  costAttributionReason.value = "";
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
      ...(candidate.expenseCashCostLinkId ? { expenseCashCostLinkId: candidate.expenseCashCostLinkId } : {})
    });
    costAttributionDialogVisible.value = false;
    await loadCostAttributions(projectId);
  } catch (error) {
    costAttributionError.value = formatUnknownApiError(
      error,
      "发起成本归属确认失败"
    );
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
  if (selfReview && (!costAttributionReviewReason.value.trim() || !costAttributionReviewPassword.value.trim())) {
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
    costAttributionError.value = formatUnknownApiError(
      error,
      "确认成本归属失败"
    );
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
  receiptEntryDefinition.value = null;
  receiptEntryDefinitionError.value = "";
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
  const costAttributionTask = loadCostAttributions(projectId);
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
          fetchProjectFinancingQuotaWorkbench(projectId)
            .then((workbench) => ({ workbench, error: "" }))
            .catch((error: unknown) => ({
              workbench: null,
              error:
                error instanceof ProjectFinancingQuotaApiError && error.status === 403
                  ? ""
                  : formatUnknownApiError(error, "读取项目垫资额度失败")
            })),
          fetchProjectParticipatingCompanyOptions(projectId)
            .then((options) => ({ options, error: "" }))
            .catch((error: unknown) => ({
              options: [],
              error: formatUnknownApiError(error, "读取我方参与公司失败")
            })),
          canRecordUpstreamFunds.value
            ? fetchProjectUpstreamFundReferenceOptions(projectId)
                .then((options) => ({ options, error: "" }))
                .catch((error: unknown) => ({
                  options: null,
                  error: formatUnknownApiError(error, "读取上游资金业务关联选项失败")
                }))
            : Promise.resolve({ options: null, error: "" }),
          canRecordUpstreamFunds.value
            ? fetchBusinessEntryDefinition(
                "project_upstream_fund_fact",
                { scope: "project", projectId },
                { entityType: "project_upstream_fund_fact", entityId: projectId },
                "edit"
              )
                .then((definition) => ({ definition, error: "" }))
                .catch((error: unknown) => ({
                  definition: null,
                  error: formatUnknownApiError(error, "读取施工企业资金事实字段失败")
                }))
            : Promise.resolve({ definition: null, error: "" })
        ])
      : Promise.resolve([
          { facts: [] as ProjectUpstreamFundFactReadModel[], nextCursor: null as string | null, error: "" },
          null,
          { enabled: false },
          { workbench: null, error: "" },
          { options: [] as ProjectParticipatingCompanyOption[], error: "" },
          { options: null, error: "" },
          { definition: null, error: "" }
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
        upstreamFundReferenceOptionsError.value =
          nextUpstreamFundReferenceOptions.error;
        receiptEntryDefinition.value = nextReceiptEntryDefinition.definition;
        receiptEntryDefinitionError.value = nextReceiptEntryDefinition.error;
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
    ) return;
    const existingIds = new Set(upstreamFundFacts.value.map((fact) => fact.id));
    upstreamFundFacts.value.push(
      ...next.items.filter((fact) => !existingIds.has(fact.id))
    );
    upstreamFundFactsNextCursor.value = next.page.nextCursor;
  } catch (error) {
    if (selectedProjectId.value === projectId) {
      upstreamFundFactsError.value = formatUnknownApiError(
        error,
        "读取更多上游资金明细失败"
      );
    }
  } finally {
    if (selectedProjectId.value === projectId) {
      upstreamFundFactsLoadingMore.value = false;
    }
  }
}

function handleFinancingQuotaUpdated(
  nextWorkbench: ProjectFinancingQuotaWorkbenchReadModel
) {
  if (nextWorkbench.project.id !== selectedProjectId.value) return;
  financingQuotaWorkbench.value = nextWorkbench;
  financingQuotaError.value = "";
}

const expenseSubmitDialogVisible = ref(false);
const expenseSubmitDialogError = ref("");

const expenseSubmitConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const form = expenseForm.value;
  const isSpotPurchase = form.expenseType === "spot_purchase";
  const typeLabel = visibleExpenseTypeOptions.value.find((option) => option.value === form.expenseType)?.label ?? form.expenseType;
  const projectLabel = overview.value?.project.name || projects.value.find((item) => item.id === selectedProjectId.value)?.name || "";
  const facts: SensitiveActionFact[] = [];
  if (projectLabel) facts.push({ label: "所属项目", value: projectLabel });
  if (form.code.trim()) facts.push({ label: "支出单号", value: form.code.trim() });
  facts.push({ label: "支出类型", value: typeLabel });
  if (form.paymentSubject.trim()) {
    facts.push({
      label: isSpotPurchase ? "采购事项" : "付款主体",
      value: form.paymentSubject.trim()
    });
  }
  if (form.amountYuan.trim()) {
    facts.push({
      label: isSpotPurchase ? "预算金额" : "申请金额",
      value: `¥${form.amountYuan.trim()}`,
      emphasis: true
    });
  }
  if (form.counterpartyName.trim()) {
    facts.push({
      label: isSpotPurchase ? "供应商" : "对方名称",
      value: form.counterpartyName.trim()
    });
  }
  if (form.reason.trim()) {
    facts.push({
      label: isSpotPurchase ? "采购用途" : "付款事由",
      value: form.reason.trim()
    });
  }
  return facts;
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
    const requestedAmountCents = parseYuanToCents(form.amountYuan, isSpotPurchase ? "预算金额" : "申请金额");
    if (isSpotPurchase) {
      requiredText(form.counterpartyName, "供应商");
      if (!form.attachmentFile) {
        throw new Error("请上传零星采购附件");
      }
    }
    const attachmentFileId = form.attachmentFile
      ? (
          await uploadProjectExpenseAttachmentWithCapability(
            projectId,
            form.attachmentFile
          )
        ).id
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
    expenseSubmitDialogVisible.value = false;
    expenseForm.value = createProjectExpenseForm(form.expenseType);
    syncExpenseFormBaseline();
    expenseLedgerView.value = "formal_ledger";
    expenseLedgerPage.value = 1;
    if (expenseAttachmentInput.value) {
      expenseAttachmentInput.value.value = "";
    }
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
  if (!matchesRequestedProject) {
    throw new Error("项目已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "create_project_expense_request"
  );
  if (!operationAllowed) throw new Error("当前用户不能提交该项目支出申请");
  return createProjectExpenseRequest(projectId, body);
}

async function uploadProjectExpenseAttachmentWithCapability(
  projectId: string,
  file: File
) {
  const capability = await fetchProjectExpenseCreateCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("项目已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "create_project_expense_request"
  );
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

function changeExpenseLedgerView() {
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
  syncExpenseFormBaseline();
  if (expenseAttachmentInput.value) {
    expenseAttachmentInput.value.value = "";
  }
}

function syncExpenseFormBaseline() {
  expenseFormBaseline.value = projectExpenseFormSnapshot(expenseForm.value);
}

const directUpstreamReceipt = computed(() => receiptForm.value.basisType === "written" &&
  (receiptForm.value.factType === "owner_payment_to_affiliate" || receiptForm.value.factType === "affiliate_remittance_to_company"));
type ReceiptSubmissionBody = Omit<Parameters<typeof recordProjectUpstreamFundFact>[1], "confirmationPassword">;
const upstreamReceiptAttempts = reactive(new Map<string, ReceiptSubmissionBody>());
const pendingReceiptAttempt = computed(() => {
  const actorId = auth.user?.id;
  const projectId = selectedProjectId.value;
  return actorId && projectId ? upstreamReceiptAttempts.get(JSON.stringify([actorId, projectId])) : undefined;
});

async function submitReceipt() {
  if (receiptSubmitting.value) return;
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
  try {
    const form = receiptForm.value;
    const confirmActualReceipt = directUpstreamReceipt.value;
    const password = confirmActualReceipt || previousAttempt
      ? requiredText(upstreamReceiptPassword.value, "本人登录密码")
      : undefined;
    if (previousAttempt) {
      await recordProjectUpstreamFundFactWithCapability(projectId, {
        ...previousAttempt,
        confirmationPassword: password
      });
      upstreamReceiptAttempts.delete(attemptKey);
      finishReceiptSubmission(previousAttempt.factType, true);
      await loadOverview();
      return;
    }
    if (!receiptEntryDefinition.value) {
      throw new Error(receiptEntryDefinitionError.value || "施工企业资金事实字段尚未就绪");
    }
    const validation = await validateProjectUpstreamFundDraftWithDefinition(
      projectId,
      receiptEntryPayload.value,
      receiptEntryDefinition.value.version
    );
    receiptEntryErrors.value = validation.errors;
    if (!validation.valid) {
      throw new Error("请先修正施工企业资金事实中的填写问题");
    }
    if (form.basisType === "written" && !form.voucherFile) {
      throw new Error("书面依据的上游资金事实必须上传依据文件");
    }
    const occurredAt = requiredText(form.occurredAt, "发生日期");
    const amountCents = parseYuanToCents(form.amountYuan, "上游资金金额");
    const counterpartyName = requiredText(form.counterpartyName, "交易对方");
    const evidenceFileId = form.voucherFile
      ? (await uploadProjectUpstreamFundEvidenceWithCapability(projectId, form.voucherFile)).id
      : undefined;
    const body: ReceiptSubmissionBody = {
      factType: form.factType,
      bankObservationReference:form.factType==='affiliate_remittance_to_company'?form.bankObservationReference:undefined,
      basisType: form.basisType,
      occurredAt,
      amountCents,
      counterpartyName,
      ...(form.factType === "owner_payment_to_affiliate" && form.upstreamSettlementId.trim()
        ? { upstreamSettlementId: form.upstreamSettlementId.trim() }
        : {}),
      ...(form.companyEntityId ? { companyEntityId: form.companyEntityId } : {}),
      ...(form.factType === "affiliate_remittance_to_company"
        ? {
            affiliateCompanyContractId: requiredText(
              form.affiliateCompanyContractId,
              "施工企业—我方合同"
            ),
            affiliateSettlementFactId: requiredText(
              form.affiliateSettlementFactId,
              "施工企业—我方结算"
            ),
            invoiceRecordId: requiredText(form.invoiceRecordId, "我方开具发票")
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
    finishReceiptSubmission(form.factType, confirmActualReceipt);
    await loadOverview();
  } catch (error) {
    if (!previousAttempt && error instanceof Error && "status" in error &&
      (error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404)) {
      upstreamReceiptAttempts.delete(attemptKey);
    }
    setReceiptError(formatUnknownApiError(error, "登记上游资金事实失败"));
  } finally {
    receiptSubmitting.value = false;
  }
}

function finishReceiptSubmission(
  factType: Parameters<typeof recordProjectUpstreamFundFact>[1]["factType"],
  confirmed: boolean
) {
  upstreamReceiptPassword.value = "";
  receiptForm.value = createReceiptForm(factType);
  if (receiptVoucherInput.value) receiptVoucherInput.value.value = "";
  receiptMessageTone.value = "success";
  if (factType === "unreconciled_receipt_difference") {
    receiptMessage.value = "到账差额已进入待核对，不会自动生成扣款或成本。";
  } else if (!confirmed) {
    receiptMessage.value = "上游资金事实已保存待独立确认。";
  } else {
    receiptMessage.value = factType === "owner_payment_to_affiliate"
      ? "业主实际付款已登记。未结算部分计为预付款。"
      : "施工企业转入资金已按实收登记。";
  }
}

function handleRemittanceCompanyChange() {
  receiptForm.value.affiliateCompanyContractId = "";
  receiptForm.value.affiliateSettlementFactId = "";
  receiptForm.value.invoiceRecordId = "";
  const company = participatingCompanyOptions.value.find(
    (option) => option.id === receiptForm.value.companyEntityId
  );
  receiptForm.value.counterpartyName = company?.name ?? "";
}

function handleAffiliateCompanyContractChange() {
  receiptForm.value.affiliateSettlementFactId = "";
  receiptForm.value.invoiceRecordId = "";
  const contract = upstreamFundReferenceOptions.value?.affiliateCompanyContracts.find(
    (option) => option.id === receiptForm.value.affiliateCompanyContractId
  );
  if (!contract) return;
  receiptForm.value.companyEntityId = contract.companyEntityId;
  receiptForm.value.counterpartyName = contract.companyEntityNameSnapshot;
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
  if (
    !options.affiliateSettlements.some(
      (settlement) => settlement.id === receiptForm.value.affiliateSettlementFactId
    )
  ) {
    receiptForm.value.affiliateSettlementFactId = "";
  }
  if (!options.invoices.some((invoice) => invoice.id === receiptForm.value.invoiceRecordId)) {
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
  if (!matchesRequestedProject) {
    throw new Error("项目已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_upstream_fund_fact"
  );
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

async function uploadProjectUpstreamFundEvidenceWithCapability(
  projectId: string,
  file: File
) {
  const capability = await fetchProjectUpstreamFundRecordCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("项目已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_upstream_fund_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能上传该上游资金依据");
  return uploadProjectUpstreamFundPrivateFile(projectId, file, file.name);
}

function canConfirmUpstreamFundFact(fact: ProjectUpstreamFundFactReadModel) {
  if (fact.status !== "pending_confirm") return false;
  const roles = auth.user?.roleKeys ?? [];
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
    upstreamFundConfirmationError.value =
      formatUnknownApiError(error, "确认上游资金事实失败");
  } finally {
    upstreamFundConfirmationBusy.value = false;
  }
}

async function confirmProjectUpstreamFundFactWithCapability(
  projectId: string,
  fundFactId: string,
  body: Parameters<typeof confirmProjectUpstreamFundFact>[2]
) {
  const capability = await fetchProjectUpstreamFundConfirmationCapability(
    projectId,
    fundFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) {
    throw new Error("上游资金事实已变化，请刷新后重试");
  }
  const matchesRequestedFact = capability.fundFactId === fundFactId;
  if (!matchesRequestedFact) {
    throw new Error("上游资金事实已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "confirm_upstream_fund_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能确认该上游资金事实");
  return confirmProjectUpstreamFundFact(projectId, fundFactId, body);
}

function createReceiptForm(
  factType: ProjectUpstreamFundFactType = "affiliate_remittance_to_company"
): ReceiptFormState {
  return {
    factType,
    bankObservationReference:"",
    basisType: "written",
    occurredAt: todayText(),
    amountYuan: "",
    counterpartyName: "",
    upstreamSettlementId: "",
    companyEntityId: "",
    affiliateCompanyContractId: "",
    affiliateSettlementFactId: "",
    invoiceRecordId: "",
    deductionCategory: "management_fee",
    description: "",
    voucherFile: null
  };
}

function createProjectExpenseForm(
  expenseType: ProjectExpenseType = "sporadic_payment"
): ProjectExpenseFormState {
  return {
    code: "",
    expenseType,
    expenseSubtype: subtypeOptionsFor(expenseType)[0].value,
    paymentSubject: "",
    reason: "",
    amountYuan: "",
    paymentMethod: "bank_transfer",
    counterpartyName: "",
    counterpartyAccountName: "",
    counterpartyBankName: "",
    counterpartyBankAccount: "",
    attachmentFile: null
  };
}

function projectExpenseFormSnapshot(form: ProjectExpenseFormState) {
  return JSON.stringify({
    code: form.code,
    expenseType: form.expenseType,
    expenseSubtype: form.expenseSubtype,
    paymentSubject: form.paymentSubject,
    reason: form.reason,
    amountYuan: form.amountYuan,
    paymentMethod: form.paymentMethod,
    counterpartyName: form.counterpartyName,
    counterpartyAccountName: form.counterpartyAccountName,
    counterpartyBankName: form.counterpartyBankName,
    counterpartyBankAccount: form.counterpartyBankAccount,
    attachment: form.attachmentFile
      ? {
          name: form.attachmentFile.name,
          size: form.attachmentFile.size,
          type: form.attachmentFile.type,
          lastModified: form.attachmentFile.lastModified
        }
      : null
  });
}

function createProjectExpenseActionForm(): ProjectExpenseActionFormState {
  return {
    purchaseExecutedAt: todayText(),
    purchaseExecutionNote: "",
    purchaseExecutionPassword: ""
  };
}

function selectReceiptVoucher(event: Event) {
  const input = event.target as HTMLInputElement;
  receiptForm.value.voucherFile = input.files?.[0] ?? null;
}

function selectExpenseAttachment(event: Event) {
  const input = event.target as HTMLInputElement;
  expenseForm.value.attachmentFile = input.files?.[0] ?? null;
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
  return row.expenseType === "spot_purchase" && row.status === "approved_pending_payment" && !row.isPurchaseExecuted;
}

function todayText(): string {
  return chinaDateOnly();
}

function requiredText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`请填写${label}`);
  }
  return trimmed;
}

function parseYuanToCents(value: string, label: string): string {
  const trimmed = value.trim();
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(trimmed);
  } catch {
    throw new Error(`${label}必须是大于 0 的数字，最多保留两位小数`);
  }
  if (amountCents === "0") {
    throw new Error(`${label}必须大于 0`);
  }
  return amountCents;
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
  const operationAllowed = capability.availableActions.includes(
    "record_purchase_execution"
  );
  if (!operationAllowed) throw new Error("当前用户不能登记该项目支出的采购执行");
  return recordProjectExpensePurchaseExecution(projectId, expenseRequestId, body);
}

async function downloadExpenseAttachment() {
  await runExpenseAction("download", async (row) => {
    if (!row.hasAttachment) {
      throw new Error("该支出单未上传申请附件");
    }
    const ticket = await downloadProjectExpenseAttachmentWithCapability(selectedProjectId.value, row.id, {
      downloadReason: "项目支出附件下载"
    });
    triggerFileDownload(apiDownloadUrl(ticket.downloadUrl), ticket.fileName);
  });
}

async function downloadProjectExpenseAttachmentWithCapability(
  projectId: string,
  expenseRequestId: string,
  body: Parameters<typeof downloadProjectExpenseAttachment>[2]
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
  const operationAllowed = capability.availableActions.includes("download_attachment");
  if (!operationAllowed) throw new Error("当前用户不能下载该项目支出附件");
  return downloadProjectExpenseAttachment(projectId, expenseRequestId, body);
}

async function downloadExpenseApprovalPdf() {
  await runExpenseAction("approval-pdf", async (row) => {
    if (!row.hasApprovalPdf) {
      throw new Error("该支出单审批单文件尚未生成");
    }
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
  const operationAllowed = capability.availableActions.includes(
    "download_approval_pdf"
  );
  if (!operationAllowed) throw new Error("当前用户不能下载该项目支出审批单");
  return downloadProjectExpenseApprovalPdf(projectId, expenseRequestId, body);
}

function setExpenseActionError(messageText: string) {
  expenseActionMessageTone.value = "danger";
  expenseActionMessage.value = messageText;
}

function apiDownloadUrl(url: string) {
  return url.startsWith("/files/") ? `/api${url}` : url;
}

function triggerFileDownload(url: string, fileName: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function formatCents(value: string | null): string {
  if (value === null) {
    return "暂无数据";
  }
  return `¥${centsTextToYuanText(value)}`;
}

function upstreamFundStatusLabel(status: ProjectUpstreamFundFactReadModel["status"]) {
  if (status === "confirmed") return "已确认";
  if (status === "pending_reconciliation") return "待核对";
  return "待确认";
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(value));
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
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

.cockpit-kpi-card {
  display: grid;
  align-content: start;
  gap: 6px;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  min-width: 0;
}

.cockpit-kpi-card__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cockpit-kpi-card__value {
  font-size: 20px;
  line-height: 1.25;
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.cockpit-kpi-card__value.is-brand {
  color: var(--jg-color-brand);
}

.cockpit-kpi-card__meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.overview-tab-stack {
  display: grid;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-md);
}

.cash-waterfall {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-subtle);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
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
  width: 100%;
  height: 10px;
  border-radius: var(--jg-radius-control);
  overflow: hidden;
  background: var(--jg-color-bg-muted);
}

.cash-waterfall__seg {
  height: 100%;
  min-width: 0;
}

.cash-waterfall__seg--paid { background: var(--jg-color-brand); }
.cash-waterfall__seg--locked { background: var(--jg-color-warning); }
.cash-waterfall__seg--free { background: var(--jg-color-success); }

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
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 2px;
  vertical-align: middle;
}

.cash-waterfall__dot--paid { background: var(--jg-color-brand); }
.cash-waterfall__dot--locked { background: var(--jg-color-warning); }
.cash-waterfall__dot--free { background: var(--jg-color-success); }

h1,
h2,
p {
  margin: 0;
}

h1 {
  font-size: var(--jg-font-page-title);
  line-height: var(--jg-line-height-title);
}

h2 {
  font-size: var(--jg-font-section-title);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.page-head__title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-md);
}

p,
dt,
.project-picker span,
.project-create-form span,
.project-name-form span,
.message,
.gap-panel li {
  color: var(--jg-color-text-secondary);
}

.project-tools {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.project-tools__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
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
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.overview-metrics {
  margin-bottom: 0;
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
  border: 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: 0;
  background: transparent;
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
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.project-maintenance {
  width: 100%;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: 0;
  background: var(--jg-color-bg-subtle);
}

.project-maintenance-forms {
  display: grid;
  gap: var(--jg-space-sm-plus);
}

.project-operating-tabs {
  width: 100%;
  min-width: 0;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: 0 var(--jg-space-lg) var(--jg-space-lg);
}

.project-create-form {
  display: grid;
  grid-template-columns: 120px minmax(220px, 1fr) auto;
  align-items: end;
  gap: 8px;
}

.project-name-form {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) auto;
  align-items: end;
  gap: 8px;
}

.project-create-form label,
.project-name-form label {
  display: grid;
  gap: 6px;
}

select {
  height: 32px;
  border: 1px solid #cfd7e3;
  border-radius: 4px;
  padding: 0 10px;
  background: #fff;
}

input {
  height: 32px;
  min-width: 0;
  border: 1px solid #cfd7e3;
  border-radius: 4px;
  padding: 0 10px;
  background: #fff;
}

button:not(.t-button):not(.project-entry) {
  height: 32px;
  border: 0;
  border-radius: 4px;
  padding: 0 14px;
  color: #fff;
  background: #165dff;
  cursor: pointer;
}

button:not(.t-button):not(.project-entry):disabled {
  cursor: not-allowed;
  background: #a8b1c2;
}

.summary-strip,
.executive-summary-grid,
.overview-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.executive-summary-grid {
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--jg-space-xs);
}

.executive-summary-grid .summary-item {
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-subtle);
  gap: 4px;
}

.executive-summary-grid .summary-item span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.executive-summary-grid .summary-item strong {
  font-size: 15px;
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-primary);
}

.overview-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.summary-item,
.panel,
.gap-panel {
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md);
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.panel-actions,
.expense-ledger-switcher {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}

.expense-ledger-switcher {
  justify-content: space-between;
  color: var(--jg-text-subtle);
  font-size: var(--jg-font-meta);
}

.receipt-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 12px;
}

.executive-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 12px;
}

.executive-loading {
  color: #5f6673;
  font-size: 13px;
}

.executive-table {
  min-width: var(--jg-layout-ledger-table-wide-min-width);
}

.project-entry-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 12px;
}

.project-entry-panel .panel-head {
  align-items: flex-start;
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

.project-entry-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.project-entry {
  height: auto;
  min-height: 80px;
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-primary);
  text-align: left;
}

.project-entry:hover,
.project-entry:focus-visible {
  border-color: var(--jg-color-brand);
  outline: 2px solid rgb(22 93 255 / 16%);
  outline-offset: 1px;
}

.project-entry span {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  font-weight: var(--jg-font-weight-semibold);
}

.project-entry strong {
  min-width: 24px;
  height: 20px;
  padding: 0 6px;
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
  line-height: 1.5;
}

.receipt-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}

.receipt-form :deep(.t-select__wrap),
.receipt-form :deep(.t-date-picker),
.receipt-form :deep(.t-input__wrap) {
  width: 100%;
  min-width: 0;
}

.receipt-form label {
  display: grid;
  min-width: 0;
  gap: 6px;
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
  max-width: 360px;
}

.receipt-form__voucher {
  min-width: 0;
}

.receipt-form span {
  color: #5f6673;
}

.receipt-description {
  grid-column: 1 / -1;
}

.receipt-message {
  padding: 10px 12px;
  border-radius: 6px;
}

.receipt-message.success {
  color: #0f7a3b;
  background: #edf8f0;
}

.receipt-message.danger {
  color: #b42318;
  background: #fff1f0;
}

.expense-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  color: #5f6673;
}

.expense-summary strong {
  color: #1f2733;
}

.expense-table-wrap {
  border: 1px solid #edf0f5;
  border-radius: 6px;
}

table {
  width: 100%;
  min-width: var(--jg-layout-ledger-table-min-width);
  border-collapse: collapse;
  font-size: 13px;
}

th,
td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

th {
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-semibold);
  font-size: var(--jg-font-size-meta);
  background: var(--jg-color-bg-muted);
}

td {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

tbody tr:last-child td {
  border-bottom: 0;
}

.table-action {
  height: 28px;
  padding: 0 10px;
}

.empty-cell {
  color: #5f6673;
  text-align: center;
}

.secondary-button {
  color: #1f2733;
  background: #eef2f8;
}

.danger-button {
  background: #d54941;
}

.expense-action-panel {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid #dce1e8;
  border-radius: 8px;
  background: #f8fbff;
}

.expense-action-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.expense-action-head h3 {
  margin: 0;
  font-size: 14px;
}

.expense-action-head p {
  margin-top: 4px;
}

.expense-action-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.summary-item {
  display: grid;
  gap: 4px;
  padding: var(--jg-space-sm) var(--jg-space-md);
}

.summary-item span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.summary-item strong {
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-primary);
}

.cockpit-header dl.project-as-of {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  margin: 0;
}

.cockpit-header dl.project-as-of dt,
.cockpit-header dl.project-as-of dd {
  font-size: var(--jg-font-size-meta);
}

dl {
  display: grid;
  gap: 10px;
  margin: 14px 0 0;
}

dl div {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 10px;
  border-bottom: 1px solid #edf0f5;
}

dd {
  margin: 0;
  font-weight: 600;
}

.gap-panel ul {
  margin: 12px 0 0;
  padding-left: 18px;
}

.overview-gap-panel {
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-lg);
  padding: var(--jg-space-md-plus);
  background: var(--jg-bg-muted);
}

.overview-gap-panel p {
  margin-top: var(--jg-space-sm);
}

.drilldown-table-wrap {
  margin-top: var(--jg-space-sm);
}

.drilldown-contract-cell,
.drilldown-category-cell,
.drilldown-paid-cell {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.drilldown-contract-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
}

.drilldown-contract-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.drilldown-upward-note {
  font-size: var(--jg-font-size-mini);
  color: var(--jg-status-warning-ink);
  line-height: var(--jg-line-height-body);
}

.drilldown-paid-cell {
  justify-items: end;
}

.drilldown-paid-hint {
  font-size: var(--jg-font-size-mini);
  color: var(--jg-color-text-tertiary);
  white-space: nowrap;
}

.drilldown-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.drilldown-table :deep(.drilldown-row--upward td) {
  background: var(--jg-color-bg-warning-soft);
}

.message {
  padding: 12px 14px;
  background: #fff;
  border: 1px solid #dce1e8;
  border-radius: 8px;
}

@container jg-page (max-width: 1100px) {
  .cockpit-kpi-strip,
  .summary-strip,
  .project-entry-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .executive-summary-grid {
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
  .panel-head {
    display: grid;
  }

  .project-tools,
  .operating-projection-export-actions,
  .project-create-form,
  .project-name-form {
    min-width: 0;
  }

  .project-tools {
    width: 100%;
    align-items: stretch;
  }

  .project-tools__bar {
    justify-content: flex-start;
  }

  .project-picker,
  .project-maintenance {
    width: 100%;
  }

  .operating-projection-export-actions {
    grid-template-columns: 1fr;
    width: 100%;
  }

  .receipt-form {
    grid-template-columns: minmax(0, 1fr);
  }

  .overview-grid:not(.overview-metrics) {
    grid-template-columns: 1fr;
  }
}

@container jg-page (max-width: 620px) {
  .cockpit-kpi-strip {
    grid-template-columns: minmax(0, 1fr);
  }
  .project-operating-tabs {
    padding: 0 var(--jg-space-md) var(--jg-space-md);
  }
  .overview-metrics {
    grid-template-columns: minmax(0, 1fr);
  }

  .panel-actions,
  .expense-ledger-switcher {
    align-items: stretch;
    flex-direction: column;
  }

  .project-create-form,
  .project-name-form,
  .summary-strip,
  .executive-summary-grid,
  .project-entry-grid,
  .receipt-form {
    grid-template-columns: 1fr;
  }

  .expense-action-head,
  dl div {
    display: grid;
  }

  .receipt-description {
    grid-column: auto;
  }
}
</style>
