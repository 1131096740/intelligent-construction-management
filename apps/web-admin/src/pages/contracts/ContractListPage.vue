<template>
  <section class="contract-list-page jg-responsive-ledger">
    <FullContractLedgerPanel
      v-if="showFullFormalLedger"
      :can-export-ledger="canExportLedger"
    />

    <template v-else>
      <JgPageHeader :title="formalLedgerOnly ? '合同台账' : '合同工作台'">
        <template
          v-if="!formalLedgerOnly"
          #actions
        >
          <div class="contract-header-actions">
            <template v-if="canManageContracts">
              <t-dropdown
                :options="newContractDropdownOptions"
                trigger="click"
                placement="bottom-left"
                :min-column-width="260"
                :max-column-width="380"
                @click="handleNewContractOption"
              >
                <t-button
                  theme="primary"
                  size="medium"
                >
                  新建合同（送审）
                  <template #suffix>
                    <svg
                      class="contract-dropdown-chevron"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M6.5 9.5L12 15L17.5 9.5"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="square"
                      />
                    </svg>
                  </template>
                </t-button>
              </t-dropdown>
              <t-dropdown
                :options="signedRecordDropdownOptions"
                trigger="click"
                placement="bottom-left"
                :min-column-width="260"
                :max-column-width="400"
                @click="handleSignedRecordOption"
              >
                <t-button
                  variant="outline"
                  size="medium"
                >
                  已签合同补录
                </t-button>
              </t-dropdown>
              <t-dropdown
                :options="takeoverDropdownOptions"
                trigger="click"
                placement="bottom-left"
                :min-column-width="260"
                :max-column-width="400"
                @click="handleTakeoverOption"
              >
                <t-button
                  variant="outline"
                  size="medium"
                >
                  历史合同接管
                </t-button>
              </t-dropdown>
            </template>
            <t-dropdown
              v-if="moreActionDropdownOptions.length"
              :options="moreActionDropdownOptions"
              trigger="click"
              placement="bottom-right"
              :min-column-width="240"
              :max-column-width="360"
              @click="handleMoreActionOption"
            >
              <t-button
                variant="outline"
                size="medium"
                data-testid="contract-list-more-btn"
              >
                更多
                <template #suffix>
                  <svg
                    class="contract-dropdown-chevron"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M6.5 9.5L12 15L17.5 9.5"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="square"
                    />
                  </svg>
                </template>
              </t-button>
            </t-dropdown>
          </div>
        </template>
      </JgPageHeader>

      <div
        v-if="!formalLedgerOnly"
        class="contract-cross-link-bar"
        role="status"
        data-testid="contract-workbench-cross-bar"
      >
        <span class="contract-cross-link-bar__text">
          管理新签送审、已签补录、历史接管与补充变更的办理进度；已归档生效的 {{ effectiveCrossCount.effectiveTotal }} 份正式合同 →
        </span>
        <JgBusinessRecordLink
          :to="formalLedgerRouteLocation"
          size="small"
          label="查看合同台账"
          :new-tab="false"
          data-testid="contract-workbench-to-ledger-link"
        />
      </div>

      <t-alert
        v-if="!formalLedgerOnly && canAccessLegacyDebtOffsets && pendingLegacyDebtCount > 0"
        theme="warning"
        class="legacy-deduct-reminder"
        :message="`当前有 ${pendingLegacyDebtCount} 笔老项目旧欠抵扣核销待财务主管复核。`"
      >
        <template #operation>
          <t-button
            size="small"
            variant="text"
            theme="primary"
            @click="router.push('/合同管理/老项目旧欠抵扣')"
          >
            前往处理
          </t-button>
        </template>
      </t-alert>

      <t-alert
        v-if="!formalLedgerOnly && isSelectedProjectSelfOperated"
        theme="info"
        :close="false"
        message="当前所选项目为我方自营总包项目，仅包含表内合同与业主主合同，无表外/对上合同。"
      />

      <div
        v-if="!formalLedgerOnly"
        class="contract-stage-strip"
        role="group"
        aria-label="合同办理进度快捷筛选"
        data-testid="contract-workbench-stage-strip"
      >
        <t-button
          v-for="pill in stageSummaryPills"
          :key="pill.key"
          size="small"
          :variant="pill.active ? 'base' : 'outline'"
          :theme="pill.active ? 'primary' : 'default'"
          :aria-pressed="pill.active"
          :data-stage-pill="pill.key"
          @click="handleStagePillClick(pill.key)"
        >
          {{ pill.label }} {{ pill.count }}
        </t-button>
      </div>

      <JgLedgerCard
        v-if="!formalLedgerOnly"
        :active-tab="activeTab"
        class="data-section"
        :tabs="workbenchTabs"
        :title="activeWorkbenchTitle"
        :count-text="contractCountText"
        table-width-mode="standard"
        :aria-label="activeWorkbenchTitle"
        :aria-description="activeWorkbenchDescription"
        @update:active-tab="(value) => { activeTab = routeWorkbenchView(value); }"
      >
        <template #toolbar>
          <JgFilterBar
            v-model:keyword="serverFilters.keyword"
            v-model:expanded="showFilters"
            filter-mode="server"
            embedded
            mobile-drawer
            mobile-drawer-title="筛选合同记录"
            :mobile-result-count="workbenchMeta.total"
            :mobile-active-filter-count="mobileActiveContractFilterCount"
            keyword-placeholder="搜索合同编号、名称、项目或甲乙方"
            keyword-aria-label="搜索合同编号、名称、项目或甲乙方"
            :active-filter-count="activeAdvancedFilterCount"
            :active-chips="activeFilterChips"
            :has-active-filters="hasActiveFilters"
            :show-search-button="true"
            :show-reset="true"
            :loading="ledgerLoading"
            @search="applyServerFilters"
            @reset="resetContractFilters"
            @remove-chip="removeFilterChip"
          >
            <template #mobile-quick>
              <t-space
                size="small"
                break-line
                class="contract-quick-chips"
                role="group"
                aria-label="合同快捷筛选"
              >
                <t-button
                  size="small"
                  :variant="isContractDatePresetActive('this_month') ? 'base' : 'outline'"
                  :theme="isContractDatePresetActive('this_month') ? 'primary' : 'default'"
                  @click="applyContractDatePreset('this_month')"
                >
                  本月
                </t-button>
                <t-button
                  size="small"
                  :variant="isContractDatePresetActive('last_30_days') ? 'base' : 'outline'"
                  :theme="isContractDatePresetActive('last_30_days') ? 'primary' : 'default'"
                  @click="applyContractDatePreset('last_30_days')"
                >
                  近30天
                </t-button>
              </t-space>
            </template>

            <template #primary>
              <div class="contract-filter-select contract-filter-select--relationship">
                <t-select
                  v-model="serverFilters.relationship"
                  :options="relationshipSelectOptions"
                  size="medium"
                  clearable
                  placeholder="全部合同分类"
                  aria-label="按合同分类筛选"
                  @change="applyServerFilters"
                />
              </div>
              <div class="contract-filter-select contract-filter-select--project">
                <t-select
                  v-model="serverFilters.projectId"
                  :options="projectSelectOptions"
                  size="medium"
                  filterable
                  clearable
                  placeholder="全部项目"
                  aria-label="按所属项目筛选"
                  @change="applyServerFilters"
                />
              </div>
            </template>

            <template #advanced>
              <div class="contract-advanced-field">
                <span class="contract-advanced-field__label">入账来源</span>
                <t-select
                  v-model="serverFilters.sourceMode"
                  :options="sourceModeSelectOptions"
                  size="medium"
                  clearable
                  placeholder="全部来源"
                  aria-label="按入账来源筛选"
                  @change="applyServerFilters"
                />
              </div>
              <div class="contract-advanced-field">
                <span class="contract-advanced-field__label">创建开始日期</span>
                <t-date-picker
                  v-model="serverFilters.dateFrom"
                  value-type="YYYY-MM-DD"
                  size="medium"
                  clearable
                  placeholder="选择开始日期"
                  aria-label="筛选创建开始日期"
                  @change="applyServerFilters"
                />
              </div>
              <div class="contract-advanced-field">
                <span class="contract-advanced-field__label">创建结束日期</span>
                <t-date-picker
                  v-model="serverFilters.dateTo"
                  value-type="YYYY-MM-DD"
                  size="medium"
                  clearable
                  placeholder="选择结束日期"
                  aria-label="筛选创建结束日期"
                  @change="applyServerFilters"
                />
              </div>
              <div class="contract-advanced-field">
                <span class="contract-advanced-field__label">排序</span>
                <t-select
                  v-model="serverFilters.sort"
                  :options="workbenchSortSelectOptions"
                  size="medium"
                  aria-label="选择合同工作台排序方式"
                  @change="applyServerFilters"
                />
              </div>
            </template>
          </JgFilterBar>
        </template>

        <template
          v-if="noticeMessage || (activeTab === 'ended' && canManageEndedRetention)"
          #banners
        >
          <ContractEndedRetentionPanel v-if="activeTab === 'ended' && canManageEndedRetention" />
          <BusinessFeedback
            v-if="noticeMessage"
            class="data-feedback"
            state="error"
            title="合同工作台记录暂时无法读取"
            :description="noticeMessage"
            action-label="重新加载"
            @action="loadUnifiedWorkbench"
          />
        </template>

        <div
          v-if="!compactRecords && !noticeMessage"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            v-if="ledgerLoading || unifiedRows.length"
            scroll-mode="viewport"
            row-key="rowKey"
            size="small"
            :preferences="unifiedTablePrefs"
            :data="unifiedRows"
            :foot-data="workbenchPageFootData"
            :loading="ledgerLoading"
            table-width-mode="standard"
            column-settings-label="列设置"
            @sort-change="handleUnifiedTableSortChange"
            @reset-preferences="handleUnifiedPreferencesReset"
          >
            <template #relationship="{ row }">
              <JgStatusTag
                :label="row.relationshipLabel || resolveUnifiedRelationshipLabel(row.relationship)"
                :tone="relationshipTone(row.relationship)"
                size="small"
                :dot="false"
              />
            </template>
            <template #sourceMode="{ row }">
              <JgStatusTag
                :label="row.sourceModeLabel || unifiedSourceModeLabel(row.sourceMode)"
                :tone="unifiedSourceModeTone(row.sourceMode)"
                size="small"
                :dot="false"
              />
            </template>
            <template #code="{ row }">
              <JgBusinessRecordLink
                v-if="hasUnifiedTargetPath(row)"
                :new-tab="false"
                :to="safeUnifiedTargetPath(row)"
                :label="row.code || '待编号'"
                mono
              />
              <t-button
                v-else
                variant="text"
                theme="primary"
                size="small"
                class="jg-mono-code"
                @click="openUnifiedReadonlySummary(row)"
              >
                {{ row.code || "待编号" }}
              </t-button>
            </template>
            <template #name="{ row }">
              <div class="contract-name-cell">
                <span>{{ row.name || "—" }}</span>
                <JgStatusTag
                  v-if="row.isSupplementOrChange"
                  label="补充/变更"
                  tone="warning"
                  size="small"
                  :dot="false"
                />
              </div>
            </template>
            <template #partyAName="{ row }">
              {{ row.partyAName || "待确定" }}
            </template>
            <template #partyBName="{ row }">
              {{ row.partyBName || "待确定" }}
            </template>
            <template #amountDisplay="{ row }">
              <strong class="contract-amount jg-money">{{ formatContractRowAmount(row.amountDisplay) }}</strong>
            </template>
            <template #statusLabel="{ row }">
              <div class="contract-handler-cell">
                <JgStatusTag
                  :label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :tone="unifiedStatusTone(row)"
                  size="small"
                />
                <JgPendingHandlerCell
                  v-if="hasUnifiedPendingHandlerInfo(row)"
                  :names="row.currentHandlerNames"
                  :mode="row.currentHandlerMode"
                  :subtitle="row.currentHandlerSubtitle"
                  :fallback="row.currentHandlerLabel || undefined"
                  :my-approval-turn-state="row.myApprovalTurnState"
                  :nodes-ahead-count="row.nodesAheadCount"
                  :my-upcoming-node-name="row.myUpcomingNodeName"
                />
                <JgLedgerSummaryCell
                  v-if="(row.bucket === 'returned_for_revision' || row.bucket === 'ended') && row.returnReason"
                  :text="row.returnReason"
                />
              </div>
            </template>
            <template #ownerName="{ row }">
              {{ row.ownerName || "—" }}
            </template>
            <template #returnReason="{ row }">
              <JgLedgerSummaryCell :text="row.returnReason || '—'" />
            </template>
            <template #createdAt="{ row }">
              {{ formatContractTimestamp(row.createdAt) }}
            </template>
            <template #updatedAt="{ row }">
              {{ formatContractTimestamp(row.updatedAt) }}
            </template>
            <template #operation="{ row }">
              <div class="record-actions">
                <JgBusinessRecordLink
                  v-if="hasUnifiedTargetPath(row)"
                  :to="safeUnifiedTargetPath(row)"
                  size="small"
                  :label="resolvedUnifiedActionLabel(row)"
                  :new-tab="false"
                />
                <t-button
                  v-else
                  variant="text"
                  theme="primary"
                  size="small"
                  data-testid="workbench-readonly-summary-btn"
                  @click="openUnifiedReadonlySummary(row)"
                >
                  {{ resolvedUnifiedActionLabel(row) }}
                </t-button>
                <JgBusinessRecordLink
                  v-if="showDeleteDraftAction(row)"
                  :to="safeUnifiedTargetPath(row)"
                  size="small"
                  label="进入工作台删除草稿"
                  :new-tab="false"
                  data-testid="workbench-delete-draft-link"
                />
              </div>
            </template>
          </JgLedgerTable>

          <JgResultState
            v-else
            :empty-title="`${activeWorkbenchTitle}暂无记录`"
            :empty-description="canManageContracts ? '可调整筛选条件，或点击下方按钮新建合同送审；已归档生效的正式合同请前往「合同台账」查看。' : '当前筛选条件下暂无可查阅的办理记录；已归档生效的正式合同请前往「合同台账」查看。'"
            :empty-actions="canManageContracts ? [{ label: '新建合同', to: '/合同工作台/新建', primary: true }] : [{ label: '查看合同台账', to: '/合同台账' }]"
          />
        </div>

        <template #mobile>
          <div
            v-if="compactRecords && !noticeMessage"
            :aria-busy="ledgerLoading"
          >
            <t-loading
              v-if="ledgerLoading && !unifiedRows.length"
              class="data-feedback"
              :delay="200"
              text="正在读取合同工作台记录"
            />
            <ul
              v-else-if="unifiedRows.length"
              class="record-list"
              aria-label="合同工作台记录"
              role="list"
            >
              <li
                v-for="row in unifiedRows"
                :key="row.rowKey"
                class="contract-record"
              >
                <JgMobileRecordCard
                  :title="row.name || row.code || '待命名合同'"
                  :code="row.code || undefined"
                  :subtitle="mobileUnifiedSubtitle(row)"
                  :status-label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
                  :status-tone="unifiedStatusTone(row)"
                  status-variant="dot"
                  :amount="formatContractRowAmount(row.amountDisplay)"
                  amount-label="合同金额"
                  :parties="mobileUnifiedParties(row)"
                  :facts="mobileUnifiedFacts(row)"
                  :footer-meta="mobileUnifiedFooterMeta(row)"
                >
                  <template
                    v-if="hasUnifiedPendingHandlerInfo(row)"
                    #extra
                  >
                    <div class="contract-mobile-handler">
                      <span class="contract-mobile-handler__label">当前待办人</span>
                      <JgPendingHandlerCell
                        :names="row.currentHandlerNames"
                        :mode="row.currentHandlerMode"
                        :subtitle="row.currentHandlerSubtitle"
                        :fallback="row.currentHandlerLabel || undefined"
                        :my-approval-turn-state="row.myApprovalTurnState"
                        :nodes-ahead-count="row.nodesAheadCount"
                        :my-upcoming-node-name="row.myUpcomingNodeName"
                      />
                    </div>
                  </template>
                  <template #actions>
                    <JgBusinessRecordLink
                      v-if="showDeleteDraftAction(row)"
                      :to="safeUnifiedTargetPath(row)"
                      size="small"
                      label="进入工作台删除草稿"
                      :new-tab="false"
                    />
                    <JgBusinessRecordLink
                      v-if="hasUnifiedTargetPath(row)"
                      :to="safeUnifiedTargetPath(row)"
                      appearance="mobile-primary"
                      size="small"
                      :label="resolvedUnifiedActionLabel(row)"
                      :new-tab="false"
                    />
                    <t-button
                      v-else
                      theme="primary"
                      variant="outline"
                      size="small"
                      data-testid="workbench-readonly-summary-btn"
                      @click="openUnifiedReadonlySummary(row)"
                    >
                      {{ resolvedUnifiedActionLabel(row) }}
                    </t-button>
                  </template>
                </JgMobileRecordCard>
              </li>
            </ul>
            <JgResultState
              v-else
              :empty-title="`${activeWorkbenchTitle}暂无记录`"
              :empty-description="canManageContracts ? '可调整筛选条件，或点击下方按钮新建合同送审；已归档生效的正式合同请前往「合同台账」查看。' : '当前筛选条件下暂无可查阅的办理记录；已归档生效的正式合同请前往「合同台账」查看。'"
              :empty-actions="canManageContracts ? [{ label: '新建合同', to: '/合同工作台/新建', primary: true }] : [{ label: '查看合同台账', to: '/合同台账' }]"
            />
          </div>
        </template>

        <template
          v-if="!noticeMessage && hasWorkbenchRecords"
          #footer
        >
          <span class="contract-footer-range">
            {{ contractFooterRangeText }}
          </span>
          <t-pagination
            v-if="hasMultipleWorkbenchPages"
            :current="workbenchMeta.page"
            :page-size="workbenchMeta.pageSize"
            :total="workbenchMeta.total"
            :total-content="false"
            :show-page-size="false"
            @current-change="changeWorkbenchPage"
          />
        </template>
      </JgLedgerCard>

      <!-- 普通员工（employee）脱敏 7 项摘要合同台账兜底视图 -->
      <JgLedgerCard
        v-else
        class="data-section"
        title="已生效合同摘要"
        table-width-mode="standard"
        aria-label="合同台账"
      >
        <template #toolbar>
          <JgFilterBar
            v-model:keyword="employeeFilters.keyword"
            filter-mode="server"
            embedded
            mobile-drawer
            mobile-drawer-title="筛选合同摘要"
            :mobile-result-count="employeeMeta.total"
            keyword-placeholder="搜索合同编号、名称、项目或相对方"
            keyword-aria-label="搜索合同编号、名称、项目或相对方"
            :has-active-filters="Boolean(employeeFilters.keyword.trim() || employeeFilters.projectId)"
            :show-search-button="true"
            :show-reset="true"
            :loading="employeeLoading"
            @search="applyEmployeeFilters"
            @reset="resetEmployeeFilters"
          >
            <template #primary>
              <div class="contract-filter-select contract-filter-select--project">
                <t-select
                  v-model="employeeFilters.projectId"
                  :options="projectSelectOptions"
                  size="medium"
                  filterable
                  clearable
                  placeholder="全部项目"
                  aria-label="按所属项目筛选"
                  @change="applyEmployeeFilters"
                />
              </div>
            </template>
          </JgFilterBar>
        </template>

        <template
          v-if="employeeNotice"
          #banners
        >
          <BusinessFeedback
            class="data-feedback"
            state="error"
            title="合同摘要暂时无法读取"
            :description="employeeNotice"
            action-label="重新加载"
            @action="loadEmployeeFormalSummary"
          />
        </template>

        <div
          v-if="!compactRecords && !employeeNotice"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            v-if="employeeLoading || employeeRows.length"
            scroll-mode="viewport"
            row-key="id"
            size="small"
            :preferences="employeeTablePrefs"
            :data="employeeRows"
            :loading="employeeLoading"
            table-width-mode="standard"
            column-settings-label="列设置"
          >
            <template #contractNo="{ row }">
              <JgBusinessRecordLink
                :new-tab="false"
                :to="`/合同管理/${encodeURIComponent(row.id)}`"
                :label="row.contractNo"
                mono
              />
            </template>
            <template #contractRelationshipLabel="{ row }">
              {{ resolveContractRowRelationshipLabel(row) }}
            </template>
            <template #currentNode="{ row }">
              <JgStatusTag
                :label="sanitizeLedgerDisplayText(row.currentNode, '已生效')"
                tone="success"
                size="small"
              />
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :new-tab="false"
                :to="`/合同管理/${encodeURIComponent(row.id)}`"
                size="small"
                label="查看详情"
              />
            </template>
          </JgLedgerTable>
          <JgResultState
            v-else
            empty-title="当前条件下暂无已生效合同摘要"
            empty-description="仅展示本人活跃项目内已归档生效的合同非敏感摘要。"
          />
        </div>

        <template #mobile>
          <div
            v-if="compactRecords && !employeeNotice"
            :aria-busy="employeeLoading"
          >
            <ul
              v-if="employeeRows.length"
              class="record-list"
              aria-label="已生效合同摘要"
              role="list"
            >
              <li
                v-for="row in employeeRows"
                :key="row.id"
                class="contract-record"
              >
                <JgMobileRecordCard
                  :title="row.name"
                  :code="row.contractNo || undefined"
                  :subtitle="row.project"
                  :status-label="sanitizeLedgerDisplayText(row.currentNode, '已生效')"
                  status-tone="success"
                  status-variant="dot"
                  :parties="{ payerName: row.partyA || row.signingParty || '—', payeeName: row.partyB || row.counterparty || '—', payerLabel: '甲方', payeeLabel: '乙方' }"
                >
                  <template #actions>
                    <JgBusinessRecordLink
                      :new-tab="false"
                      :to="`/合同管理/${encodeURIComponent(row.id)}`"
                      appearance="mobile-primary"
                      size="small"
                      label="查看详情"
                    />
                  </template>
                </JgMobileRecordCard>
              </li>
            </ul>
            <JgResultState
              v-else-if="!employeeLoading"
              empty-title="当前条件下暂无已生效合同摘要"
              empty-description="仅展示本人活跃项目内已归档生效的合同非敏感摘要。"
            />
          </div>
        </template>

        <template
          v-if="!employeeNotice && employeeMeta.total > 0"
          #footer
        >
          <span class="contract-footer-range">
            {{ employeeFooterRangeText }}
          </span>
          <t-pagination
            v-if="employeeMeta.total > employeeMeta.pageSize"
            :current="employeeMeta.page"
            :page-size="employeeMeta.pageSize"
            :total="employeeMeta.total"
            :total-content="false"
            :show-page-size="false"
            @current-change="changeEmployeePage"
          />
        </template>
      </JgLedgerCard>
    </template>

    <t-dialog
      v-model:visible="readonlySummaryVisible"
      attach="body"
      header="合同办理只读摘要"
      width="560px"
      :cancel-btn="null"
      confirm-btn="关闭"
      @confirm="readonlySummaryVisible = false"
    >
      <t-descriptions
        v-if="readonlySummaryRow"
        :column="2"
        bordered
        size="small"
        data-testid="workbench-readonly-summary-dialog"
      >
        <t-descriptions-item label="合同分类">
          {{ readonlySummaryRow.relationshipLabel || resolveUnifiedRelationshipLabel(readonlySummaryRow.relationship) }}
        </t-descriptions-item>
        <t-descriptions-item label="入账来源">
          {{ readonlySummaryRow.sourceModeLabel || unifiedSourceModeLabel(readonlySummaryRow.sourceMode) }}
        </t-descriptions-item>
        <t-descriptions-item label="合同编号">
          {{ readonlySummaryRow.code || "待编号" }}
        </t-descriptions-item>
        <t-descriptions-item label="当前状态">
          {{ sanitizeLedgerDisplayText(readonlySummaryRow.statusLabel, "—") }}
        </t-descriptions-item>
        <t-descriptions-item
          label="合同名称"
          :span="2"
        >
          {{ readonlySummaryRow.name || "—" }}
        </t-descriptions-item>
        <t-descriptions-item label="所属项目">
          {{ readonlySummaryRow.projectName || "—" }}
        </t-descriptions-item>
        <t-descriptions-item label="合同金额">
          {{ formatContractRowAmount(readonlySummaryRow.amountDisplay) }}
        </t-descriptions-item>
        <t-descriptions-item label="甲方">
          {{ readonlySummaryRow.partyAName || "待确定" }}
        </t-descriptions-item>
        <t-descriptions-item label="乙方">
          {{ readonlySummaryRow.partyBName || "待确定" }}
        </t-descriptions-item>
        <t-descriptions-item label="当前待办人">
          {{ readonlySummaryRow.currentHandlerLabel || "—" }}
        </t-descriptions-item>
        <t-descriptions-item label="经办人">
          {{ readonlySummaryRow.ownerName || "—" }}
        </t-descriptions-item>
        <t-descriptions-item
          label="最近更新"
          :span="2"
        >
          {{ formatContractTimestamp(readonlySummaryRow.updatedAt) }}
        </t-descriptions-item>
      </t-descriptions>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import type { DropdownOption } from "tdesign-vue-next";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  hasNavigationEntryAccess
} from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import {
  exportContractWorkbenchUnified,
  fetchContractLegacyDebtOffsets,
  fetchContractLifecycleLedger,
  fetchContractWorkbenchUnified,
  fetchProjects,
  type ContractEffectiveCrossCount,
  type ContractLifecycleLedgerRow,
  type ContractWorkbenchStageCounts,
  type ContractWorkbenchUnifiedRelationship,
  type ContractWorkbenchUnifiedRow,
  type ContractWorkbenchUnifiedSourceMode,
  type ContractWorkbenchUnifiedStageFilter,
  type ContractWorkbenchUnifiedView,
  type ContractWorkbenchViewCounts
} from "../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../components/JgMobileRecordCard.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../components/jg-pending-handler.helpers";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { formatBeijingDateTime } from "../../lib/date-display";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { formatYuanDisplay } from "../../lib/money";
import {
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUrlQuerySync } from "../../lib/url-query-sync";
import {
  buildDateRangePreset,
  isDateRangePresetActive,
  useUrlTableQuery,
  type DateRangePresetKey
} from "../../lib/use-url-table-query";
import ContractEndedRetentionPanel from "./components/ContractEndedRetentionPanel.vue";
import FullContractLedgerPanel from "./components/FullContractLedgerPanel.vue";
import {
  canExportContractSettlementLedger,
  canManageContractRecords
} from "../business-readonly-access";
import {
  CONTRACT_WORKBENCH_UNIFIED_DEFAULT_SORT,
  contractWorkbenchSortOptions,
  contractWorkbenchSourceModeOptions,
  contractWorkbenchStageFilterOptions,
  contractWorkbenchUnifiedColumnDefs,
  isHistoricalTakeoverLedgerRow,
  mapWorkbenchUnifiedSortToServerParam,
  parseServerSortToWorkbenchUnifiedSort,
  resolveNextDefaultDescTableSort,
  type ContractLedgerRow,
  type ContractStatusTone
} from "./contract-list.config";

const props = defineProps<{ formalLedgerOnly?: boolean }>();
const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const globalRoleKeys = computed(() => auth.user?.globalRoleKeys ?? []);
const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
const canReadOperatingProfile = computed(() =>
  [...roleKeys.value, ...globalRoleKeys.value].some((role) =>
    OPERATING_PROFILE_READ_ROLES.has(role)
  )
);
const canManageContracts = computed(() => canManageContractRecords(roleKeys.value));
const canAccessLegacyDebtOffsets = computed(() =>
  hasNavigationEntryAccess("contract_legacy_debt_offset", roleKeys.value, globalRoleKeys.value)
);
const SPECIAL_REVIEW_READ_ROLE_KEYS = new Set<string>([
  "contract_staff",
  "contract_director",
  "budget_staff",
  "budget_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "project_manager",
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);
const canOpenSpecialReview = computed(() =>
  [...roleKeys.value, ...globalRoleKeys.value].some((role) =>
    SPECIAL_REVIEW_READ_ROLE_KEYS.has(role)
  )
);
const canManageEndedRetention = computed(() => roleKeys.value.includes("contract_director"));
const canExportLedger = computed(() =>
  canExportContractSettlementLedger(roleKeys.value)
);
const fullContractViewRoles = new Set<string>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);
const showFullFormalLedger = computed(
  () => Boolean(props.formalLedgerOnly) && roleKeys.value.some((role) => fullContractViewRoles.has(role))
);
const isEmployeeFormalSummary = computed(
  () => Boolean(props.formalLedgerOnly) && !showFullFormalLedger.value
);

function redirectLegacySpecialReviewLink(): boolean {
  if (props.formalLedgerOnly) return false;
  const reviewId = readSingleRouteQuery(route.query, "reviewId");
  if (!reviewId) return false;
  const projectId =
    readSingleRouteQuery(route.query, "projectId") ||
    readSingleRouteQuery(route.query, "project");
  void router.replace({
    path: "/合同工作台/专项核对",
    query: {
      ...(projectId ? { projectId } : {}),
      reviewId
    }
  });
  return true;
}

const WORKBENCH_VIEWS = new Set<ContractWorkbenchUnifiedView>([
  "in_progress",
  "my_drafts",
  "returned_for_revision",
  "ended"
]);
const LEGACY_WORKBENCH_VIEW_MAP: Record<string, ContractWorkbenchUnifiedView> = {
  formal_ledger: "in_progress",
  pending_action: "returned_for_revision",
  in_approval: "in_progress",
  pending_seal: "in_progress",
  pending_archive: "in_progress",
  effective: "in_progress",
  all: "in_progress"
};

function routeWorkbenchView(value: unknown): ContractWorkbenchUnifiedView {
  const requested = typeof value === "string"
    ? (WORKBENCH_VIEWS.has(value as ContractWorkbenchUnifiedView)
      ? value as ContractWorkbenchUnifiedView
      : LEGACY_WORKBENCH_VIEW_MAP[value] ?? "in_progress")
    : "in_progress";
  return !canManageContracts.value && requested === "my_drafts"
    ? "in_progress"
    : requested;
}

const activeTab = ref<ContractWorkbenchUnifiedView>(routeWorkbenchView(route.query.view));
const isSelectedProjectSelfOperated = ref(false);
let selectedProjectProfileSeq = 0;

const noticeMessage = ref("");
const ledgerLoading = ref(false);
const exportLoading = ref(false);
const showFilters = ref(false);
const compactRecords = useCompactViewport();
const pendingLegacyDebtCount = ref(0);

const serverFilters = reactive<{
  projectId: string;
  relationship: "" | ContractWorkbenchUnifiedRelationship;
  stage: "" | ContractWorkbenchUnifiedStageFilter;
  sourceMode: "" | ContractWorkbenchUnifiedSourceMode;
  dateFrom: string;
  dateTo: string;
  keyword: string;
  sort: string;
}>({
  projectId: "",
  relationship: "",
  stage: "",
  sourceMode: "",
  dateFrom: "",
  dateTo: "",
  keyword: "",
  sort: ""
});
const appliedServerFilters = ref({ ...serverFilters });

const formalProjectOptions = ref<Array<{ label: string; value: string }>>([]);
const projectSelectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...formalProjectOptions.value
]);

const relationshipSelectOptions = computed(() => {
  const base = [
    { label: "全部合同分类", value: "" },
    { label: "表内合同", value: "inside" },
    { label: "表外合同", value: "outside" },
    { label: "对上合同", value: "upward" },
    { label: "业主主合同", value: "owner" }
  ];
  return isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value !== "outside" && item.value !== "upward")
    : base;
});

const stageSelectOptions = computed(() =>
  contractWorkbenchStageFilterOptions.map((item) => ({ label: item.label, value: item.value }))
);
const sourceModeSelectOptions = computed(() =>
  contractWorkbenchSourceModeOptions.map((item) => ({ label: item.label, value: item.value }))
);
const workbenchSortSelectOptions = computed(() =>
  contractWorkbenchSortOptions.map((item) => ({ label: item.label, value: item.value }))
);

const newContractDropdownOptions = computed<DropdownOption[]>(() => {
  const base: DropdownOption[] = [
    { content: "表内合同（我方公司 ↔ 下游单位）", value: "inside" },
    { content: "表外合同（施工企业 ↔ 下游单位）", value: "outside" },
    { content: "对上合同（施工企业 ↔ 我方公司）", value: "upward" }
  ];
  return isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value === "inside")
    : base;
});

const signedRecordDropdownOptions = computed<DropdownOption[]>(() => {
  const base: DropdownOption[] = [
    { content: "表外合同补录（施工企业 ↔ 下游单位）", value: "outside" },
    { content: "对上合同补录（施工企业 ↔ 我方公司）", value: "upward" },
    { content: "— 业主总包主合同（不属对上合同）—", value: "group_owner", disabled: true, divider: true },
    { content: "业主主合同登记（业主单位 ↔ 施工企业）", value: "owner" }
  ];
  if (!isSelectedProjectSelfOperated.value) return base;
  return [{ content: "业主主合同登记（业主单位 ↔ 我方总包公司）", value: "owner" }];
});

const takeoverDropdownOptions = computed<DropdownOption[]>(() => {
  const base: DropdownOption[] = [
    { content: "表内历史合同接管（我方公司 ↔ 下游单位）", value: "in_ledger" },
    { content: "表外历史合同接管（施工企业 ↔ 下游单位）", value: "affiliate" },
    { content: "对上历史合同接管（施工企业 ↔ 我方公司）", value: "upward" }
  ];
  return isSelectedProjectSelfOperated.value
    ? base.filter((item) => item.value === "in_ledger")
    : base;
});

const moreActionDropdownOptions = computed<DropdownOption[]>(() => {
  const options: DropdownOption[] = [];
  if (canAccessLegacyDebtOffsets.value) {
    options.push({
      value: "legacy_debt_offsets",
      content:
        pendingLegacyDebtCount.value > 0
          ? `老项目旧欠抵扣台账（${pendingLegacyDebtCount.value} 待复核）`
          : "老项目旧欠抵扣台账"
    });
  }
  if (canOpenSpecialReview.value) {
    options.push({
      value: "special_review",
      content: "专项核对（疑似重复复核与历史预检）"
    });
  }
  if (canExportLedger.value) {
    options.push({
      value: "export_current",
      content: exportLoading.value ? "正在导出当前筛选..." : "导出当前筛选",
      disabled: ledgerLoading.value || Boolean(noticeMessage.value) || exportLoading.value
    });
  }
  return options;
});

const unifiedRows = ref<ContractWorkbenchUnifiedRow[]>([]);
const viewCounts = ref<ContractWorkbenchViewCounts>({
  in_progress: 0,
  my_drafts: 0,
  returned_for_revision: 0,
  ended: 0
});
const stageCounts = ref<ContractWorkbenchStageCounts>({
  in_approval: 0,
  pending_seal: 0,
  pending_archive_upload: 0,
  pending_archive_confirm_or_confirm: 0,
  returned_for_revision: 0
});
const effectiveCrossCount = ref<ContractEffectiveCrossCount>({
  effectiveTotal: 0,
  effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 },
  unclassifiedCount: 0
});
const workbenchMeta = ref({
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 0
});

const formalLedgerRouteLocation = computed<RouteLocationRaw>(() => ({
  path: "/合同台账",
  ...(serverFilters.projectId ? { query: { projectId: serverFilters.projectId } } : {})
}));

const stageSummaryPills = computed(() => [
  {
    key: "in_approval" as const,
    label: "审批中",
    count: stageCounts.value.in_approval,
    active: activeTab.value === "in_progress" && serverFilters.stage === "in_approval"
  },
  {
    key: "pending_seal" as const,
    label: "待盖章",
    count: stageCounts.value.pending_seal,
    active: activeTab.value === "in_progress" && serverFilters.stage === "pending_seal"
  },
  {
    key: "pending_archive_upload" as const,
    label: "待传双签件",
    count: stageCounts.value.pending_archive_upload,
    active: activeTab.value === "in_progress" && serverFilters.stage === "pending_archive_upload"
  },
  {
    key: "pending_archive_confirm_or_confirm" as const,
    label: "待归档/待确认",
    count: stageCounts.value.pending_archive_confirm_or_confirm,
    active: activeTab.value === "in_progress" && serverFilters.stage === "pending_archive_confirm_or_confirm"
  }
]);

const workbenchTabs = computed<JgLedgerCardTab[]>(() => {
  const tabs: JgLedgerCardTab[] = [
    { value: "in_progress", label: "办理中", count: viewCounts.value.in_progress }
  ];
  if (canManageContracts.value) {
    tabs.push({ value: "my_drafts", label: "我的草稿", count: viewCounts.value.my_drafts });
  }
  tabs.push(
    { value: "returned_for_revision", label: "退回待修改", count: viewCounts.value.returned_for_revision },
    { value: "ended", label: "已结束/已作废", count: viewCounts.value.ended }
  );
  return tabs;
});

const activeWorkbenchTitle = computed(() => ({
  in_progress: "办理中",
  my_drafts: "我的草稿",
  returned_for_revision: "退回待修改",
  ended: "已结束/已作废"
})[activeTab.value]);

const activeWorkbenchDescription = computed(() => ({
  in_progress: "统一收口四类合同的新签送审、已签补录待确认、历史接管在办及在途补充变更；归档生效后自动迁入「合同台账」。",
  my_drafts: "仅显示当前账号可继续编辑或删除的未提交合同草稿；合同部主管可查看全部未提交草稿。",
  returned_for_revision: "显示审批退回或撤回待修改重提的合同及补充变更单。",
  ended: "展示已放弃、最终驳回或已作废的合同申请记录；仅保留查看详情能力。"
})[activeTab.value]);

const activeUnifiedColumns = computed(() =>
  contractWorkbenchUnifiedColumnDefs.map((column) =>
    column.key === "returnReason" && activeTab.value === "returned_for_revision"
      ? { ...column, required: true, defaultVisible: true }
      : column
  )
);

const unifiedTablePrefs = useTablePreferences<ContractWorkbenchUnifiedRow>({
  pageId: "contract-workbench-unified",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: activeUnifiedColumns,
  defaultSort: CONTRACT_WORKBENCH_UNIFIED_DEFAULT_SORT
});
const visibleWorkbenchColumnKeys = computed(() => unifiedTablePrefs.visibleColumnKeys.value);

function formatContractRowAmount(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "—";
  const cleaned = trimmed
    .replace(/[,，\s]/gu, "")
    .replace(/^([+-]?)[¥￥]/u, "$1")
    .replace(/元$/u, "");
  if (/^[+-]?\d+(?:\.\d+)?$/u.test(cleaned)) {
    return formatYuanDisplay(cleaned, { mode: "summary" });
  }
  return trimmed;
}

function resolveContractRowRelationshipLabel(row: ContractLedgerRow & ContractLifecycleLedgerRow): string {
  const raw = row.contractRelationshipLabel?.trim() ?? "";
  if (raw && raw !== "待确认分类") {
    return raw;
  }
  if (row.takeoverId || isHistoricalTakeoverLedgerRow(row)) {
    const hint = `${row.name ?? ""} ${row.contractNo ?? ""}`;
    if (hint.includes("对上")) return "对上（施工企业—我方）";
    if (hint.includes("表外")) return "表外（施工企业签约）";
  }
  return "待确认分类";
}

function resolveUnifiedRelationshipLabel(rel: ContractWorkbenchUnifiedRelationship): string {
  if (rel === "inside") return "表内合同";
  if (rel === "outside") return "表外合同";
  if (rel === "upward") return "对上合同";
  if (rel === "owner") return "业主主合同";
  return "待确认分类";
}

function relationshipTone(rel: ContractWorkbenchUnifiedRelationship): ContractStatusTone {
  if (rel === "inside") return "primary";
  if (rel === "upward") return "warning";
  if (rel === "owner") return "success";
  if (rel === "unclassified") return "danger";
  return "default";
}

function unifiedSourceModeLabel(mode: ContractWorkbenchUnifiedSourceMode): string {
  if (mode === "new_approval") return "新签送审";
  if (mode === "signed_record") return "已签补录";
  if (mode === "legacy_takeover") return "历史接管";
  if (mode === "supplement_change") return "补充变更";
  return "—";
}

function unifiedSourceModeTone(mode: ContractWorkbenchUnifiedSourceMode): ContractStatusTone {
  if (mode === "new_approval") return "primary";
  if (mode === "signed_record") return "warning";
  if (mode === "supplement_change") return "warning";
  return "default";
}

function unifiedStatusTone(row: ContractWorkbenchUnifiedRow): ContractStatusTone {
  if (row.bucket === "returned_for_revision" || row.stage === "returned" || row.stage === "returned_for_revision") {
    return "warning";
  }
  if (row.bucket === "ended" || row.stage === "ended") {
    return "danger";
  }
  if (row.stage === "draft" || row.bucket === "my_drafts") {
    return "default";
  }
  return "primary";
}

function hasUnifiedPendingHandlerInfo(row: ContractWorkbenchUnifiedRow): boolean {
  if (row.bucket === "ended") return false;
  if (hasUpcomingApprovalTurn(row)) return true;
  if (Array.isArray(row.currentHandlerNames) && row.currentHandlerNames.length > 0) return true;
  const label = (row.currentHandlerLabel ?? "").trim();
  return Boolean(label && label !== "-" && label !== "—" && label !== "无");
}

const readonlySummaryVisible = ref(false);
const readonlySummaryRow = ref<ContractWorkbenchUnifiedRow | null>(null);

function hasUnifiedTargetPath(row: ContractWorkbenchUnifiedRow): boolean {
  if (row.targetPath?.trim()) return true;
  return Boolean(row.contractId?.trim());
}

function openUnifiedReadonlySummary(row: ContractWorkbenchUnifiedRow) {
  readonlySummaryRow.value = row;
  readonlySummaryVisible.value = true;
}

function safeUnifiedTargetPath(row: ContractWorkbenchUnifiedRow): string {
  const path = row.targetPath?.trim();
  if (path) return path;
  if (row.contractId?.trim()) {
    return `/合同管理/${encodeURIComponent(row.contractId.trim())}`;
  }
  return "/合同工作台";
}

function resolvedUnifiedActionLabel(row: ContractWorkbenchUnifiedRow): string {
  const label = row.primaryActionLabel?.trim();
  return label || "查看详情";
}

function showDeleteDraftAction(row: ContractWorkbenchUnifiedRow): boolean {
  return (
    activeTab.value === "my_drafts" &&
    row.canDeleteDraft === true &&
    !resolvedUnifiedActionLabel(row).includes("删除草稿")
  );
}

const workbenchPageFootData = computed(() => {
  if (!unifiedRows.value.length) return [];
  const firstColKey = String(unifiedTablePrefs.resolvedColumns.value[0]?.colKey ?? "code");
  const isEndedTab = activeTab.value === "ended";
  const groups = new Map<string, { label: string; amounts: string[]; count: number }>();
  for (const row of unifiedRows.value) {
    const key = row.relationship || "unclassified";
    const label = resolveUnifiedRelationshipLabel(row.relationship);
    const bucket = groups.get(key) ?? { label, amounts: [], count: 0 };
    bucket.count += 1;
    if (!isEndedTab) {
      bucket.amounts.push(formatContractRowAmount(row.amountDisplay));
    }
    groups.set(key, bucket);
  }
  const formatBucketFoot = (
    bucket: { label: string; amounts: string[]; count: number },
    multiGroup: boolean
  ) => {
    if (isEndedTab) {
      return {
        [firstColKey]: `本页已结束/作废·${bucket.label}（${bucket.count} 笔，驳回/作废原始金额不计入有效合计）`,
        amountDisplay: "—"
      };
    }
    const { totalTenThousandths, count } = sumDisplayAmountsScaled(bucket.amounts);
    const unpricedCount = Math.max(0, bucket.count - count);
    const prefix = multiGroup ? "本页小计" : "本页合计";
    const countPart =
      unpricedCount === 0
        ? `${bucket.count} 笔`
        : count > 0
          ? `${count} 笔固定额，另 ${unpricedCount} 笔无固定总价`
          : `共 ${bucket.count} 笔无固定总价`;
    const suffix = multiGroup ? "，不同分类不混加" : "";
    return {
      [firstColKey]: `${prefix}·${bucket.label}（${countPart}${suffix}）`,
      amountDisplay: count > 0 ? formatTenThousandthsBigIntYuan(totalTenThousandths) : "—"
    };
  };
  if (groups.size === 1) {
    const [only] = groups.values();
    return [formatBucketFoot(only, false)];
  }
  const order: ContractWorkbenchUnifiedRelationship[] = ["inside", "outside", "upward", "owner", "unclassified"];
  return order
    .filter((key) => groups.has(key))
    .map((key) => formatBucketFoot(groups.get(key)!, true));
});

const syncedKeyword = computed({
  get: () => serverFilters.keyword,
  set: (value: string) => {
    serverFilters.keyword = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedProjectId = computed({
  get: () => serverFilters.projectId,
  set: (value: string) => {
    serverFilters.projectId = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedRelationship = computed({
  get: () => serverFilters.relationship,
  set: (value: string) => {
    serverFilters.relationship = value as typeof serverFilters.relationship;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedStage = computed({
  get: () => serverFilters.stage,
  set: (value: string) => {
    serverFilters.stage = value as typeof serverFilters.stage;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedSourceMode = computed({
  get: () => serverFilters.sourceMode,
  set: (value: string) => {
    serverFilters.sourceMode = value as typeof serverFilters.sourceMode;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedDateFrom = computed({
  get: () => serverFilters.dateFrom,
  set: (value: string) => {
    serverFilters.dateFrom = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedDateTo = computed({
  get: () => serverFilters.dateTo,
  set: (value: string) => {
    serverFilters.dateTo = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedSort = computed({
  get: () => serverFilters.sort,
  set: (value: string) => {
    serverFilters.sort = value;
    appliedServerFilters.value = { ...serverFilters };
  }
});
const syncedPage = computed({
  get: () => workbenchMeta.value.page,
  set: (value: number) => {
    workbenchMeta.value.page = value;
  }
});

const pendingLegacyProjectAlias = ref(
  typeof route.query.project === "string" ? route.query.project.trim() : ""
);
let syncingExternalContractQuery = false;

const contractUrlSync = useUrlTableQuery({
  route,
  router,
  syncFn: useUrlQuerySync,
  keyword: syncedKeyword,
  projectId: syncedProjectId,
  page: syncedPage,
  stripLegacyProjectAlias: false,
  normalizeLegacyProject: (raw) => {
    const matched = formalProjectOptions.value.find(
      (option) => option.value === raw || option.label === raw
    );
    if (matched) {
      pendingLegacyProjectAlias.value = "";
      return matched.value;
    }
    if (!formalProjectOptions.value.length) {
      pendingLegacyProjectAlias.value = raw;
      return /[\u4e00-\u9fff]/u.test(raw) ? "" : raw;
    }
    pendingLegacyProjectAlias.value = "";
    return "";
  },
  fields: {
    ...(props.formalLedgerOnly
      ? {}
      : {
          view: {
            type: "enum",
            state: activeTab,
            allowed: ["in_progress", "my_drafts", "returned_for_revision", "ended"],
            defaultValue: "in_progress",
            parse: routeWorkbenchView,
            keepDefault: true,
            debounceMs: 0
          },
          relationship: { type: "string", state: syncedRelationship, debounceMs: 0 },
          stage: { type: "string", state: syncedStage, debounceMs: 0 },
          sourceMode: { type: "string", state: syncedSourceMode, debounceMs: 0 }
        }),
    dateFrom: { type: "string", state: syncedDateFrom, debounceMs: 0 },
    dateTo: { type: "string", state: syncedDateTo, debounceMs: 0 },
    sort: { type: "string", state: syncedSort, debounceMs: 0 }
  },
  onExternalSync: () => {
    if (redirectLegacySpecialReviewLink()) return;
    syncingExternalContractQuery = true;
    if (!props.formalLedgerOnly) {
      void loadUnifiedWorkbench();
    }
    queueMicrotask(() => {
      syncingExternalContractQuery = false;
    });
  }
});

const activeAdvancedFilterCount = computed(() =>
  [serverFilters.sourceMode, serverFilters.dateFrom, serverFilters.dateTo, serverFilters.sort].filter((value) =>
    Boolean(value.trim())
  ).length
);

const mobileActiveContractFilterCount = computed(() =>
  [
    serverFilters.relationship,
    serverFilters.projectId,
    serverFilters.stage,
    serverFilters.sourceMode,
    serverFilters.dateFrom,
    serverFilters.dateTo,
    serverFilters.sort
  ].filter((value) => Boolean(value.trim())).length
);

const hasActiveFilters = computed(() =>
  Boolean(
    serverFilters.keyword.trim() ||
    serverFilters.relationship ||
    serverFilters.projectId ||
    serverFilters.stage ||
    activeAdvancedFilterCount.value > 0
  )
);

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (appliedServerFilters.value.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: appliedServerFilters.value.keyword.trim() });
  }
  if (appliedServerFilters.value.relationship) {
    chips.push({
      key: "relationship",
      label: "合同分类",
      valueLabel: resolveUnifiedRelationshipLabel(appliedServerFilters.value.relationship)
    });
  }
  if (appliedServerFilters.value.projectId) {
    const projectLabel =
      formalProjectOptions.value.find((item) => item.value === appliedServerFilters.value.projectId)?.label ??
      "已选项目";
    chips.push({ key: "projectId", label: "项目", valueLabel: projectLabel });
  }
  if (appliedServerFilters.value.stage) {
    const stageLabel =
      stageSelectOptions.value.find((item) => item.value === appliedServerFilters.value.stage)?.label ??
      appliedServerFilters.value.stage;
    chips.push({ key: "stage", label: "阶段", valueLabel: stageLabel });
  }
  if (appliedServerFilters.value.sourceMode) {
    chips.push({
      key: "sourceMode",
      label: "入账来源",
      valueLabel: unifiedSourceModeLabel(appliedServerFilters.value.sourceMode)
    });
  }
  if (appliedServerFilters.value.dateFrom) {
    chips.push({ key: "dateFrom", label: "开始日期", valueLabel: appliedServerFilters.value.dateFrom });
  }
  if (appliedServerFilters.value.dateTo) {
    chips.push({ key: "dateTo", label: "结束日期", valueLabel: appliedServerFilters.value.dateTo });
  }
  if (appliedServerFilters.value.sort) {
    const sortLabel =
      workbenchSortSelectOptions.value.find((item) => item.value === appliedServerFilters.value.sort)?.label ??
      "自定义排序";
    chips.push({ key: "sort", label: "排序", valueLabel: sortLabel });
  }
  return chips;
});

const hasWorkbenchRecords = computed(() => workbenchMeta.value.total > 0);
const hasMultipleWorkbenchPages = computed(() => workbenchMeta.value.total > workbenchMeta.value.pageSize);
const contractFooterRangeText = computed(() => {
  const count = workbenchMeta.value.total;
  const page = workbenchMeta.value.page;
  const pages = Math.max(1, workbenchMeta.value.totalPages);
  return `共 ${count} 条（第 ${page} / ${pages} 页）`;
});
const contractCountText = computed(() => {
  if (noticeMessage.value) return "当前记录暂不可用";
  const count = workbenchMeta.value.total;
  return hasActiveFilters.value ? `筛选命中 ${count} 条` : "";
});

function formatContractTimestamp(value?: string | null): string {
  const raw = value?.trim();
  if (!raw) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return raw;
  return formatBeijingDateTime(raw);
}

function mobileUnifiedSubtitle(row: ContractWorkbenchUnifiedRow): string {
  return [
    row.projectName,
    resolveUnifiedRelationshipLabel(row.relationship),
    unifiedSourceModeLabel(row.sourceMode),
    row.isSupplementOrChange ? "补充/变更" : ""
  ]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function mobileUnifiedParties(row: ContractWorkbenchUnifiedRow): JgMobileRecordParties {
  return {
    payerName: row.partyAName || "待确定",
    payeeName: row.partyBName || "待确定",
    payerLabel: "甲方",
    payeeLabel: "乙方"
  };
}

function mobileUnifiedFooterMeta(row: ContractWorkbenchUnifiedRow): string {
  return [
    row.ownerName || "",
    row.updatedAt ? formatContractTimestamp(row.updatedAt) : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

function mobileUnifiedFacts(row: ContractWorkbenchUnifiedRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (activeTab.value === "returned_for_revision" || activeTab.value === "ended") {
    const reason = sanitizeLedgerDisplayText(row.returnReason?.trim() ?? "", "");
    if (reason && reason !== "—" && reason !== "-") {
      facts.push({
        key: "returnReason",
        label: activeTab.value === "ended" ? "结束/退回原因" : "退回原因",
        value: reason,
        fullWidth: true
      });
    }
  }
  return facts;
}

let workbenchRequestId = 0;
async function loadUnifiedWorkbench() {
  if (props.formalLedgerOnly) return;
  const requestId = ++workbenchRequestId;
  ledgerLoading.value = true;
  noticeMessage.value = "";
  try {
    const result = await fetchContractWorkbenchUnified({
      view: activeTab.value,
      ...(appliedServerFilters.value.relationship ? { relationship: appliedServerFilters.value.relationship } : {}),
      ...(activeTab.value === "in_progress" && appliedServerFilters.value.stage
        ? { stage: appliedServerFilters.value.stage }
        : {}),
      ...(appliedServerFilters.value.sourceMode ? { sourceMode: appliedServerFilters.value.sourceMode } : {}),
      ...(appliedServerFilters.value.projectId ? { projectId: appliedServerFilters.value.projectId } : {}),
      ...(appliedServerFilters.value.keyword ? { keyword: appliedServerFilters.value.keyword } : {}),
      ...(appliedServerFilters.value.dateFrom ? { dateFrom: appliedServerFilters.value.dateFrom } : {}),
      ...(appliedServerFilters.value.dateTo ? { dateTo: appliedServerFilters.value.dateTo } : {}),
      ...(appliedServerFilters.value.sort ? { sort: appliedServerFilters.value.sort } : {}),
      page: workbenchMeta.value.page,
      pageSize: workbenchMeta.value.pageSize
    });
    if (requestId !== workbenchRequestId) return;
    const safeItems = Array.isArray(result?.items) ? result.items : [];
    const safeMeta = result?.meta;
    const safeViewCounts = result?.viewCounts;
    const safeStageCounts = result?.stageCounts;
    const safeEffectiveCrossCount = result?.effectiveCrossCount;
    unifiedRows.value = safeItems;
    workbenchMeta.value = {
      page: typeof safeMeta?.page === "number" ? safeMeta.page : workbenchMeta.value.page,
      pageSize: typeof safeMeta?.pageSize === "number" ? safeMeta.pageSize : workbenchMeta.value.pageSize,
      total: typeof safeMeta?.total === "number" ? safeMeta.total : safeItems.length,
      totalPages: typeof safeMeta?.totalPages === "number" ? safeMeta.totalPages : (safeItems.length ? 1 : 0)
    };
    viewCounts.value = {
      in_progress: safeViewCounts?.in_progress ?? 0,
      my_drafts: safeViewCounts?.my_drafts ?? 0,
      returned_for_revision: safeViewCounts?.returned_for_revision ?? 0,
      ended: safeViewCounts?.ended ?? 0
    };
    stageCounts.value = {
      in_approval: safeStageCounts?.in_approval ?? 0,
      pending_seal: safeStageCounts?.pending_seal ?? 0,
      pending_archive_upload: safeStageCounts?.pending_archive_upload ?? 0,
      pending_archive_confirm_or_confirm: safeStageCounts?.pending_archive_confirm_or_confirm ?? 0,
      returned_for_revision: safeStageCounts?.returned_for_revision ?? 0
    };
    effectiveCrossCount.value = {
      effectiveTotal: safeEffectiveCrossCount?.effectiveTotal ?? 0,
      effectiveByCategory: {
        inside: safeEffectiveCrossCount?.effectiveByCategory?.inside ?? 0,
        outside: safeEffectiveCrossCount?.effectiveByCategory?.outside ?? 0,
        upward: safeEffectiveCrossCount?.effectiveByCategory?.upward ?? 0,
        owner: safeEffectiveCrossCount?.effectiveByCategory?.owner ?? 0
      },
      unclassifiedCount: safeEffectiveCrossCount?.unclassifiedCount ?? 0
    };
  } catch (error) {
    if (requestId !== workbenchRequestId) return;
    const reason = formatUnknownApiError(error, "未知错误");
    noticeMessage.value = `合同工作台记录读取失败：${reason}。请检查网络与权限后重试。`;
  } finally {
    if (requestId === workbenchRequestId) ledgerLoading.value = false;
  }
}

function applyServerFilters() {
  const normalizedSort = serverFilters.sort.trim();
  const mappedSort = parseServerSortToWorkbenchUnifiedSort(normalizedSort);
  if (
    (unifiedTablePrefs.sort.value?.key ?? null) !== (mappedSort?.key ?? null) ||
    (unifiedTablePrefs.sort.value?.direction ?? null) !== (mappedSort?.direction ?? null)
  ) {
    unifiedTablePrefs.setSort(mappedSort);
  }
  appliedServerFilters.value = {
    projectId: serverFilters.projectId.trim(),
    relationship: serverFilters.relationship,
    stage: activeTab.value === "in_progress" ? serverFilters.stage : "",
    sourceMode: serverFilters.sourceMode,
    dateFrom: serverFilters.dateFrom.trim(),
    dateTo: serverFilters.dateTo.trim(),
    keyword: serverFilters.keyword.trim(),
    sort: normalizedSort
  };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function handleUnifiedTableSortChange() {
  const previousSort = parseServerSortToWorkbenchUnifiedSort(appliedServerFilters.value.sort);
  const resolvedSort = resolveNextDefaultDescTableSort(
    unifiedTablePrefs.sort.value,
    previousSort,
    CONTRACT_WORKBENCH_UNIFIED_DEFAULT_SORT
  );
  if (
    unifiedTablePrefs.sort.value?.key !== resolvedSort.key ||
    unifiedTablePrefs.sort.value?.direction !== resolvedSort.direction
  ) {
    unifiedTablePrefs.setSort(resolvedSort);
  }
  const nextServerSort = mapWorkbenchUnifiedSortToServerParam(resolvedSort);
  if (serverFilters.sort === nextServerSort && appliedServerFilters.value.sort === nextServerSort) {
    return;
  }
  serverFilters.sort = nextServerSort;
  appliedServerFilters.value = {
    ...appliedServerFilters.value,
    sort: nextServerSort
  };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function handleUnifiedPreferencesReset() {
  if (!serverFilters.sort && !appliedServerFilters.value.sort) return;
  serverFilters.sort = "";
  appliedServerFilters.value = {
    ...appliedServerFilters.value,
    sort: ""
  };
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
}

function removeFilterChip(key: string) {
  if (key === "keyword") serverFilters.keyword = "";
  else if (key === "relationship") serverFilters.relationship = "";
  else if (key === "projectId") serverFilters.projectId = "";
  else if (key === "stage") serverFilters.stage = "";
  else if (key === "sourceMode") serverFilters.sourceMode = "";
  else if (key === "dateFrom") serverFilters.dateFrom = "";
  else if (key === "dateTo") serverFilters.dateTo = "";
  else if (key === "sort") serverFilters.sort = "";
  applyServerFilters();
}

function changeWorkbenchPage(page: number) {
  workbenchMeta.value.page = page;
  void loadUnifiedWorkbench();
}

function resetContractFilters() {
  contractUrlSync.resetFilters(
    () => {
      serverFilters.projectId = "";
      serverFilters.relationship = "";
      serverFilters.stage = "";
      serverFilters.sourceMode = "";
      serverFilters.dateFrom = "";
      serverFilters.dateTo = "";
      serverFilters.keyword = "";
      serverFilters.sort = "";
      unifiedTablePrefs.setSort({ ...CONTRACT_WORKBENCH_UNIFIED_DEFAULT_SORT });
    },
    { preserveKeys: ["view"], afterReset: () => applyServerFilters() }
  );
}

function handleStagePillClick(stageKey: ContractWorkbenchUnifiedStageFilter) {
  if (stageKey === "returned_for_revision") {
    serverFilters.stage = "";
    appliedServerFilters.value = { ...appliedServerFilters.value, stage: "" };
    activeTab.value = activeTab.value === "returned_for_revision" ? "in_progress" : "returned_for_revision";
    return;
  }
  const nextStage = activeTab.value === "in_progress" && serverFilters.stage === stageKey ? "" : stageKey;
  const switchingTab = activeTab.value !== "in_progress";
  serverFilters.stage = nextStage;
  appliedServerFilters.value = { ...appliedServerFilters.value, stage: nextStage };
  if (switchingTab) {
    activeTab.value = "in_progress";
    return;
  }
  applyServerFilters();
}

function isContractDatePresetActive(preset: DateRangePresetKey) {
  return isDateRangePresetActive(preset, serverFilters.dateFrom, serverFilters.dateTo);
}

function applyContractDatePreset(preset: DateRangePresetKey) {
  const active = isContractDatePresetActive(preset);
  contractUrlSync.applyPreset(
    () => {
      if (active) {
        serverFilters.dateFrom = "";
        serverFilters.dateTo = "";
      } else {
        const range = buildDateRangePreset(preset);
        serverFilters.dateFrom = range.dateFrom;
        serverFilters.dateTo = range.dateTo;
      }
      appliedServerFilters.value = { ...serverFilters };
    },
    { afterApply: () => applyServerFilters() }
  );
}

async function exportContractWorkbench() {
  exportLoading.value = true;
  try {
    await exportContractWorkbenchUnified({
      view: activeTab.value,
      ...(appliedServerFilters.value.relationship ? { relationship: appliedServerFilters.value.relationship } : {}),
      ...(activeTab.value === "in_progress" && appliedServerFilters.value.stage
        ? { stage: appliedServerFilters.value.stage }
        : {}),
      ...(appliedServerFilters.value.sourceMode ? { sourceMode: appliedServerFilters.value.sourceMode } : {}),
      ...(appliedServerFilters.value.projectId ? { projectId: appliedServerFilters.value.projectId } : {}),
      ...(appliedServerFilters.value.keyword ? { keyword: appliedServerFilters.value.keyword } : {}),
      ...(appliedServerFilters.value.dateFrom ? { dateFrom: appliedServerFilters.value.dateFrom } : {}),
      ...(appliedServerFilters.value.dateTo ? { dateTo: appliedServerFilters.value.dateTo } : {}),
      ...(appliedServerFilters.value.sort ? { sort: appliedServerFilters.value.sort } : {}),
      columns: visibleWorkbenchColumnKeys.value.filter((key) => key !== "operation")
    });
    toastSuccess("合同工作台记录已按当前页签与筛选条件导出。");
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出合同工作台失败，请检查网络与权限后重试。"));
  } finally {
    exportLoading.value = false;
  }
}

function goNewContract() {
  void router.push("/合同工作台/新建");
}

function handleNewContractOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "inside") {
    goNewContract();
    return;
  }
  if ((value === "outside" || value === "upward") && !isSelectedProjectSelfOperated.value) {
    void router.push({
      path: "/合同工作台/表外对上新建",
      query: {
        type: value,
        ...(serverFilters.projectId ? { projectId: serverFilters.projectId } : {})
      }
    });
  }
}

function handleSignedRecordOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "owner" || ((value === "outside" || value === "upward") && !isSelectedProjectSelfOperated.value)) {
    const effectiveTarget = isSelectedProjectSelfOperated.value ? "owner" : value;
    void router.push({
      path: "/合同工作台/已签补录",
      query: {
        type: effectiveTarget,
        ...(serverFilters.projectId ? { projectId: serverFilters.projectId } : {})
      }
    });
  }
}

function handleTakeoverOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "in_ledger" || ((value === "affiliate" || value === "upward") && !isSelectedProjectSelfOperated.value)) {
    void router.push({
      path: "/历史合同接管",
      query: {
        relationship: value,
        ...(serverFilters.projectId ? { projectId: serverFilters.projectId } : {})
      }
    });
  }
}

function handleMoreActionOption(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "legacy_debt_offsets" && canAccessLegacyDebtOffsets.value) {
    void router.push("/合同管理/老项目旧欠抵扣");
    return;
  }
  if (value === "special_review" && canOpenSpecialReview.value) {
    void router.push({
      path: "/合同工作台/专项核对",
      ...(serverFilters.projectId ? { query: { projectId: serverFilters.projectId } } : {})
    });
    return;
  }
  if (value === "export_current" && canExportLedger.value) {
    void exportContractWorkbench();
  }
}

// 普通员工（employee）脱敏 7 项摘要台账状态
const employeeFilters = reactive({ projectId: "", keyword: "" });
const employeeRows = ref<Array<ContractLedgerRow & ContractLifecycleLedgerRow>>([]);
const employeeLoading = ref(false);
const employeeNotice = ref("");
const employeeMeta = ref({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
const employeeColumns: JgLedgerColumnDefinition<ContractLedgerRow & ContractLifecycleLedgerRow>[] = [
  { key: "contractNo", label: "合同编号", required: true, defaultWidth: 184, minWidth: 164, cellRole: "code" },
  { key: "name", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "typePricing", label: "合同类型", defaultWidth: 140, minWidth: 120, cellRole: "short" },
  { key: "project", label: "所属项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name" },
  { key: "counterparty", label: "相对方", defaultWidth: 180, minWidth: 148, cellRole: "full-name" },
  { key: "contractRelationshipLabel", label: "合同分类", defaultWidth: 120, minWidth: 108, cellRole: "short" },
  { key: "currentNode", label: "状态", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 112, minWidth: 96, cellRole: "actions", resizable: false }
];
const employeeTablePrefs = useTablePreferences<ContractLedgerRow & ContractLifecycleLedgerRow>({
  pageId: "contract-employee-summary",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: employeeColumns
});
const employeeFooterRangeText = computed(() => {
  const count = employeeMeta.value.total;
  const page = employeeMeta.value.page;
  const pages = Math.max(1, employeeMeta.value.totalPages);
  return `共 ${count} 条（第 ${page} / ${pages} 页）`;
});

let employeeRequestId = 0;
async function loadEmployeeFormalSummary() {
  if (!isEmployeeFormalSummary.value) return;
  const requestId = ++employeeRequestId;
  employeeLoading.value = true;
  employeeNotice.value = "";
  try {
    const result = await fetchContractLifecycleLedger(
      "formal_ledger",
      employeeMeta.value.page,
      employeeMeta.value.pageSize,
      {
        scope: "formal_ledger",
        ...(employeeFilters.projectId ? { projectId: employeeFilters.projectId } : {}),
        ...(employeeFilters.keyword.trim() ? { keyword: employeeFilters.keyword.trim() } : {})
      }
    );
    if (requestId !== employeeRequestId) return;
    employeeRows.value = result.rows;
    employeeMeta.value = result.meta;
  } catch (error) {
    if (requestId !== employeeRequestId) return;
    employeeNotice.value = formatUnknownApiError(error, "合同摘要读取失败，请稍后重试");
  } finally {
    if (requestId === employeeRequestId) employeeLoading.value = false;
  }
}

function applyEmployeeFilters() {
  employeeMeta.value.page = 1;
  void loadEmployeeFormalSummary();
}

function resetEmployeeFilters() {
  employeeFilters.projectId = "";
  employeeFilters.keyword = "";
  applyEmployeeFilters();
}

function changeEmployeePage(page: number) {
  employeeMeta.value.page = page;
  void loadEmployeeFormalSummary();
}

function syncPersistedSortIntoServerFilters() {
  const rawRouteSort = Array.isArray(route.query.sort) ? route.query.sort[0] : route.query.sort;
  const urlSort = typeof rawRouteSort === "string" ? rawRouteSort.trim() : "";
  if (urlSort) {
    const mappedSort = parseServerSortToWorkbenchUnifiedSort(urlSort);
    if (
      (unifiedTablePrefs.sort.value?.key ?? null) !== (mappedSort?.key ?? null) ||
      (unifiedTablePrefs.sort.value?.direction ?? null) !== (mappedSort?.direction ?? null)
    ) {
      unifiedTablePrefs.setSort(mappedSort);
    }
    serverFilters.sort = urlSort;
    appliedServerFilters.value = {
      ...appliedServerFilters.value,
      sort: urlSort
    };
    return;
  }
  const persistedSort = mapWorkbenchUnifiedSortToServerParam(unifiedTablePrefs.sort.value);
  serverFilters.sort = persistedSort;
  appliedServerFilters.value = {
    ...appliedServerFilters.value,
    sort: persistedSort
  };
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return;
  const trimmed = value.trim();
  const matched = formalProjectOptions.value.find(
    (option) => option.value === trimmed || option.label === trimmed
  );
  if (matched) {
    serverFilters.projectId = matched.value;
    appliedServerFilters.value = { ...serverFilters };
  } else if (!formalProjectOptions.value.length && !/[\u4e00-\u9fff]/u.test(trimmed)) {
    serverFilters.projectId = trimmed;
    appliedServerFilters.value = { ...serverFilters };
  }
}

async function loadFormalProjects() {
  try {
    formalProjectOptions.value = (await fetchProjects()).map((project) => ({
      label: project.name,
      value: project.id
    }));
    const rawAlias =
      pendingLegacyProjectAlias.value ||
      (typeof route.query.project === "string" ? route.query.project.trim() : "");
    if (rawAlias) {
      applyRouteProjectFilter(rawAlias);
      pendingLegacyProjectAlias.value = "";
      if (serverFilters.projectId) {
        const nextQuery = { ...route.query } as Record<string, unknown>;
        delete nextQuery.project;
        nextQuery.projectId = serverFilters.projectId;
        void router.replace({ path: route.path, query: nextQuery as Record<string, string>, hash: route.hash });
      }
    }
  } catch (error) {
    if (props.formalLedgerOnly) toastError(formatUnknownApiError(error, "读取授权项目失败"));
  }
}

watch(
  () => serverFilters.projectId,
  async (nextProjectId) => {
    const seq = ++selectedProjectProfileSeq;
    if (!nextProjectId || !canReadOperatingProfile.value) {
      isSelectedProjectSelfOperated.value = false;
      return;
    }
    try {
      const profile = await fetchProjectOperatingProfile(nextProjectId);
      if (seq !== selectedProjectProfileSeq) return;
      const selfOperated = resolveProjectContractingMode(profile) === "self_operated";
      isSelectedProjectSelfOperated.value = selfOperated;
      if (selfOperated && (serverFilters.relationship === "outside" || serverFilters.relationship === "upward")) {
        serverFilters.relationship = "";
        appliedServerFilters.value = { ...appliedServerFilters.value, relationship: "" };
        workbenchMeta.value.page = 1;
        void loadUnifiedWorkbench();
      }
    } catch {
      if (seq !== selectedProjectProfileSeq) return;
      isSelectedProjectSelfOperated.value = false;
    }
  },
  { immediate: true }
);

watch(() => route.query.reviewId, () => {
  redirectLegacySpecialReviewLink();
});
watch(() => route.query.project, applyRouteProjectFilter, { immediate: true });
watch(unifiedTablePrefs.storageKey, syncPersistedSortIntoServerFilters, { immediate: true });
watch(activeTab, (nextTab) => {
  if (syncingExternalContractQuery) return;
  if (nextTab !== "in_progress" && serverFilters.stage) {
    serverFilters.stage = "";
    appliedServerFilters.value = { ...appliedServerFilters.value, stage: "" };
  }
  workbenchMeta.value.page = 1;
  void loadUnifiedWorkbench();
});
watch(canManageContracts, (allowed) => {
  if (allowed || activeTab.value !== "my_drafts") return;
  activeTab.value = "in_progress";
});
watch(
  () => props.formalLedgerOnly,
  (formal, previousFormal) => {
    if (formal === previousFormal) return;
    if (!formal) {
      if (redirectLegacySpecialReviewLink()) return;
      workbenchMeta.value.page = 1;
      void loadUnifiedWorkbench();
    } else if (isEmployeeFormalSummary.value) {
      employeeMeta.value.page = 1;
      void loadEmployeeFormalSummary();
    }
  }
);

onMounted(() => {
  if (redirectLegacySpecialReviewLink()) return;
  if (!props.formalLedgerOnly && canAccessLegacyDebtOffsets.value) {
    void fetchContractLegacyDebtOffsets({ status: "pending_review", includeReversed: false })
      .then((res) => {
        pendingLegacyDebtCount.value = res?.summary?.pendingCount ?? res?.items?.length ?? 0;
      })
      .catch(() => {
        pendingLegacyDebtCount.value = 0;
      });
  }
  if (!props.formalLedgerOnly && route.query.view !== activeTab.value) {
    contractUrlSync.flush();
  }
  if (!props.formalLedgerOnly) {
    void loadUnifiedWorkbench();
    void loadFormalProjects();
  } else if (isEmployeeFormalSummary.value) {
    void loadEmployeeFormalSummary();
    void loadFormalProjects();
  }
});
</script>

<style scoped>
.contract-list-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.contract-header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-dropdown-chevron {
  display: block;
  flex-shrink: 0;
}

.contract-cross-link-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.contract-cross-link-bar__text {
  color: var(--jg-color-text-secondary);
}

.contract-stage-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.contract-quick-chips {
  flex-wrap: wrap;
}

.contract-filter-select {
  min-width: 150px;
}

.contract-filter-select--relationship {
  flex: 0 1 168px;
}

.contract-filter-select--project {
  flex: 0 1 196px;
}

.contract-advanced-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 170px;
}

.contract-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.contract-name-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.contract-handler-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.contract-amount {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.contract-footer-range {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.data-section {
  min-width: 0;
}

.data-feedback {
  margin: var(--jg-space-md);
}

.data-section :deep(.t-table th.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-muted);
}

.data-section :deep(.t-table tbody > tr > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-surface);
}

.data-section :deep(.t-table tbody > tr:nth-child(even) > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-zebra);
}

.data-section :deep(.t-table tbody > tr:hover > td.t-table__cell--fixed-right),
.data-section :deep(.t-table tbody > tr.t-table__row--hover > td.t-table__cell--fixed-right) {
  background: var(--jg-color-bg-table-hover);
}

.data-section :deep(.t-table__content--scrollable-to-right .t-table__cell--fixed-right-first) {
  border-left: var(--jg-border-width-base) solid var(--jg-color-border);
}

.data-section :deep(.t-table th) {
  height: 40px;
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.data-section :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums;
}

.record-list {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.contract-record {
  min-width: 0;
}

.contract-mobile-handler {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.contract-mobile-handler__label {
  color: var(--jg-color-text-tertiary);
}

.record-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-record .record-actions {
  justify-content: flex-end;
}

:deep(.t-button:focus-visible),
:deep(.t-link:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select-input:focus-within) {
  outline: 2px solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

@media (max-width: 767px) {
  .contract-filter-select--relationship,
  .contract-filter-select--project,
  .contract-advanced-field {
    flex: 1 1 100%;
    min-width: 0;
    width: 100%;
  }
}
</style>
