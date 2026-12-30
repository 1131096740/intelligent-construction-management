<template>
  <main
    ref="rootEl"
    class="takeover-page jg-responsive-workspace"
    aria-label="历史合同接管"
  >
    <template v-if="mode === 'list'">
      <header class="takeover-header">
        <div class="takeover-title">
          <t-button
            variant="text"
            size="small"
            @click="router.push('/合同工作台')"
          >
            ← 返回合同工作台
          </t-button>
          <h1>历史合同接管</h1>
          <p class="takeover-subtitle">
            适用于老项目已签且存在历史结/收付款的合同（支持表内 / 表外 / 对上）· 极简两步录入 · 财务核对期初 · 主管复核归档
          </p>
        </div>
        <div class="takeover-actions">
          <t-select
            v-model="filterProjectId"
            class="filter-select"
            :options="[{ label: '全部项目', value: '' }, ...projects]"
            filterable
            placeholder="筛选项目"
            aria-label="按项目筛选"
            @change="loadList"
          />
          <t-button
            v-if="canCreate"
            theme="primary"
            @click="startCreate()"
          >
            新建历史合同接管
          </t-button>
        </div>
      </header>

      <t-alert
        v-if="error"
        theme="error"
        :message="error"
        role="alert"
      />
      <t-alert
        v-if="routeBatchId"
        theme="info"
        :message="filterProjectId ? '已按该历史接管批次所属项目筛选，请在下方查看并核对对应历史合同。' : '已定位到历史合同接管台账，请在下方按批次核对对应历史合同。'"
      />

      <section class="takeover-panel">
        <div
          class="takeover-view-tabs"
          role="group"
          aria-label="历史合同接管视图"
        >
          <t-button
            v-for="tab in quickViewTabs"
            :key="tab.value"
            variant="text"
            size="small"
            :class="['takeover-view-tab', { 'takeover-view-tab--active': filterStatus === tab.value }]"
            :aria-pressed="filterStatus === tab.value"
            :disabled="listLoading"
            @click="switchQuickView(tab.value)"
          >
            {{ tab.label }}
          </t-button>
        </div>
        <div
          v-if="!isCompact"
          class="jg-table-region jg-table-region--wide jg-desktop-record-list"
          data-jg-scroll-owner="child"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            row-key="takeoverId"
            size="small"
            hover
            :loading="listLoading"
            :preferences="takeoverTablePrefs"
            :data="sortedRecords"
            empty="暂无历史合同接管记录，点击右上角「新建历史合同接管」开始录入。"
            @sort-change="handleTakeoverSortChange"
            @reset-preferences="syncLastTakeoverSort"
          >
            <template #contractNo="{ row }">
              <JgBusinessRecordLink
                :new-tab="false"
                :to="takeoverCodeRoute(row)"
                :label="row.contractNo || '待分配'"
                mono
              />
            </template>
            <template #contractTypeKey="{ row }">
              <t-space size="small" align="center" break-line>
                <span>{{ takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).categoryLabel }}</span>
                <JgStatusTag
                  v-if="takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).settlementBadge"
                  :label="takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).settlementBadge!.shortLabel"
                  :tone="takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).settlementBadge!.tone"
                  size="small"
                />
              </t-space>
            </template>
            <template #contractRelationship="{ row }">
              <t-tag
                size="small"
                variant="light"
                :theme="relationshipTheme(row.contractRelationship)"
              >
                {{ relationshipShortLabel(row.contractRelationship) }}
              </t-tag>
            </template>
            <template #partyAName="{ row }">
              {{ row.partyAName || "—" }}
            </template>
            <template #createdByName="{ row }">
              {{ row.createdByName || "—" }}
            </template>
            <template #createdAt="{ row }">
              {{ formatBeijingDateTime(row.createdAt) }}
            </template>
            <template #updatedAt="{ row }">
              {{ formatBeijingDateTime(row.updatedAt) }}
            </template>
            <template #amountYuan="{ row }">
              <span
                v-if="row.amountNature === 'uncapped' || row.amountYuan === null"
                class="amount-num"
              >无固定总价</span>
              <span
                v-else
                class="amount-num"
              >{{ formatCurrency(row.amountYuan) }}</span>
            </template>
            <template #opening="{ row }">
              <span class="amount-num">已结 {{ formatMoney(row.historicalSettledYuan) }} / {{ row.contractRelationship === "upward" ? "已收" : "已付" }} {{ formatMoney(row.historicalPaidYuan) }}</span>
            </template>
            <template #takeoverStatus="{ row }">
              <div class="status-cell">
                <t-tag
                  size="small"
                  variant="light"
                  :theme="statusTheme(row.takeoverStatus)"
                >
                  {{ statusText(row.takeoverStatus) }}
                </t-tag>
                <t-tag
                  v-if="row.pendingOpeningPaidCorrectionCount && row.pendingOpeningPaidCorrectionCount > 0"
                  size="small"
                  variant="light"
                  theme="warning"
                >
                  待复核已付更正
                </t-tag>
              </div>
            </template>
            <template #currentHandler="{ row }">
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </template>
            <template #operation="{ row }">
              <div class="row-actions">
                <t-button
                  size="small"
                  theme="primary"
                  variant="text"
                  @click="openRecord(row.takeoverId)"
                >
                  {{ row.canCashierFill ? "去填期初已付" : row.canFinanceReview ? "去财务复核" : (row.canContractReview || row.canReview) ? "去复核归档" : row.canReviewOpeningPaidCorrection ? "复核已付更正" : row.canEdit ? "继续编辑" : "查看详情" }}
                </t-button>
                <JgBusinessRecordLink
                  v-if="row.takeoverStatus === 'confirmed'"
                  business-type="contract"
                  :record-id="row.contractId"
                  label="合同台账详情"
                  :new-tab="false"
                />
                <t-button
                  v-if="row.canWithdraw"
                  size="small"
                  theme="warning"
                  variant="text"
                  :disabled="busy"
                  @click="openWithdrawDialogFromList(row)"
                >
                  撤回
                </t-button>
                <t-button
                  v-if="row.canDeleteDraft"
                  size="small"
                  theme="danger"
                  variant="text"
                  :disabled="busy"
                  @click="openAbandonDialog(row.takeoverId, 'delete_pristine_draft', 'list')"
                >
                  删除草稿
                </t-button>
                <t-button
                  v-else-if="row.canAbandon"
                  size="small"
                  theme="danger"
                  variant="text"
                  :disabled="busy"
                  @click="openAbandonDialog(row.takeoverId, 'abandon_application', 'list')"
                >
                  放弃申请
                </t-button>
              </div>
            </template>
          </JgLedgerTable>
        </div>

        <div
          v-else
          class="jg-mobile-record-list takeover-mobile-list"
          :aria-busy="listLoading"
        >
          <p
            v-if="listLoading && !sortedRecords.length"
            class="takeover-mobile-status"
            role="status"
          >
            正在读取历史合同接管记录，请稍候…
          </p>
          <t-empty
            v-else-if="!sortedRecords.length"
            description="暂无历史合同接管记录，点击上方「新建历史合同接管」开始录入。"
          />
          <article
            v-for="row in sortedRecords"
            v-else
            :key="row.takeoverId"
            class="takeover-mobile-card"
          >
            <div class="takeover-mobile-card__head">
              <div class="takeover-mobile-card__title-group">
                <h3>{{ row.contractName || "未命名历史合同" }}</h3>
                <JgBusinessRecordLink
                  :new-tab="false"
                  :to="takeoverCodeRoute(row)"
                  :label="row.contractNo || '待分配'"
                  mono
                />
              </div>
              <div class="takeover-mobile-card__tags">
                <t-tag
                  size="small"
                  variant="light"
                  :theme="statusTheme(row.takeoverStatus)"
                >
                  {{ statusText(row.takeoverStatus) }}
                </t-tag>
                <t-tag
                  v-if="row.pendingOpeningPaidCorrectionCount && row.pendingOpeningPaidCorrectionCount > 0"
                  size="small"
                  variant="light"
                  theme="warning"
                >
                  待复核已付更正
                </t-tag>
              </div>
            </div>
            <strong class="takeover-mobile-card__amount amount-num">
              {{ row.amountNature === 'uncapped' || row.amountYuan === null ? '无固定总价' : formatCurrency(row.amountYuan) }}
            </strong>
            <div class="takeover-mobile-card__chips">
              <t-tag
                size="small"
                variant="light"
                :theme="relationshipTheme(row.contractRelationship)"
              >
                {{ relationshipShortLabel(row.contractRelationship) }}
              </t-tag>
              <span class="takeover-mobile-card__meta">{{ takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).categoryLabel }}</span>
              <JgStatusTag
                v-if="takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).settlementBadge"
                :label="takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).settlementBadge!.shortLabel"
                :tone="takeoverTypeBadges(row.contractTypeKey, row.contractRelationship).settlementBadge!.tone"
                size="small"
              />
            </div>
            <dl class="takeover-mobile-card__facts">
              <div>
                <dt>所属项目</dt>
                <dd>{{ row.projectName || "—" }}</dd>
              </div>
              <div>
                <dt>甲方</dt>
                <dd>{{ row.partyAName || "—" }}</dd>
              </div>
              <div>
                <dt>乙方</dt>
                <dd>{{ row.counterparty || "—" }}</dd>
              </div>
              <div>
                <dt>历史期初</dt>
                <dd class="amount-num">
                  已结 {{ formatMoney(row.historicalSettledYuan) }} / {{ row.contractRelationship === "upward" ? "已收" : "已付" }} {{ formatMoney(row.historicalPaidYuan) }}
                </dd>
              </div>
              <div v-if="hasTakeoverPendingHandler(row)">
                <dt>{{ LEDGER_PENDING_HANDLER_COLUMN_TITLE }}</dt>
                <dd>
                  <JgPendingHandlerCell
                    :names="row.currentHandlerNames"
                    :mode="row.currentHandlerMode"
                    :subtitle="row.currentHandlerSubtitle"
                    :my-approval-turn-state="row.myApprovalTurnState"
                    :nodes-ahead-count="row.nodesAheadCount"
                    :my-upcoming-node-name="row.myUpcomingNodeName"
                  />
                </dd>
              </div>
              <div>
                <dt>录入人</dt>
                <dd>{{ row.createdByName || "—" }}</dd>
              </div>
              <div>
                <dt>创建时间</dt>
                <dd>{{ formatBeijingDateTime(row.createdAt) }}</dd>
              </div>
            </dl>
            <footer class="takeover-mobile-card__actions">
              <t-button
                size="small"
                theme="primary"
                variant="outline"
                @click="openRecord(row.takeoverId)"
              >
                {{ row.canCashierFill ? "去填期初已付" : row.canFinanceReview ? "去财务复核" : (row.canContractReview || row.canReview) ? "去复核归档" : row.canReviewOpeningPaidCorrection ? "复核已付更正" : row.canEdit ? "继续编辑" : "查看详情" }}
              </t-button>
              <JgBusinessRecordLink
                v-if="row.takeoverStatus === 'confirmed'"
                business-type="contract"
                :record-id="row.contractId"
                label="合同台账详情"
                :new-tab="false"
              />
              <t-button
                v-if="row.canWithdraw"
                size="small"
                theme="warning"
                variant="outline"
                :disabled="busy"
                @click="openWithdrawDialogFromList(row)"
              >
                撤回
              </t-button>
              <t-button
                v-if="row.canDeleteDraft"
                size="small"
                theme="danger"
                variant="text"
                :disabled="busy"
                @click="openAbandonDialog(row.takeoverId, 'delete_pristine_draft', 'list')"
              >
                删除草稿
              </t-button>
              <t-button
                v-else-if="row.canAbandon"
                size="small"
                theme="danger"
                variant="text"
                :disabled="busy"
                @click="openAbandonDialog(row.takeoverId, 'abandon_application', 'list')"
              >
                放弃申请
              </t-button>
            </footer>
          </article>
        </div>
      </section>
    </template>

    <template v-else>
      <header class="takeover-header">
        <div class="takeover-title">
          <t-button
            variant="text"
            size="small"
            :disabled="busy"
            @click="backToList"
          >
            ← 返回列表
          </t-button>
          <h1>{{ form.contractName || "新建历史合同接管" }}</h1>
          <t-tag
            class="jg-mono-code"
            variant="light"
            theme="primary"
          >
            {{ snapshot?.contract.code || form.contractNo || "复核后分配编号" }}
          </t-tag>
          <t-tag
            variant="light"
            :theme="statusTheme(currentStatus)"
          >
            {{ statusText(currentStatus) }}
          </t-tag>
        </div>
        <div class="takeover-actions">
          <span
            v-if="savedAt"
            class="save-time"
            role="status"
          >保存于 {{ dateFormat.format(new Date(savedAt)) }}</span>
          <t-button
            v-if="snapshot?.canWithdraw"
            theme="warning"
            variant="outline"
            :disabled="busy"
            :loading="operation === 'withdraw'"
            @click="openWithdrawDialogFromEditor"
          >
            撤回上一步提交
          </t-button>
          <t-button
            v-if="snapshot?.canDeleteDraft"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openAbandonDialog(snapshot.takeover.id, 'delete_pristine_draft', 'editor')"
          >
            删除草稿
          </t-button>
          <t-button
            v-else-if="snapshot?.canAbandon"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openAbandonDialog(snapshot.takeover.id, 'abandon_application', 'editor')"
          >
            放弃申请
          </t-button>
          <t-button
            v-if="editable"
            variant="outline"
            :disabled="!canSave || busy"
            :loading="operation === 'save'"
            @click="saveDraft"
          >
            保存草稿
          </t-button>
          <t-button
            v-if="editable && step === 1"
            theme="primary"
            :disabled="!canSave || busy"
            :loading="operation === 'save'"
            @click="advanceToStep2"
          >
            保存并前往第 2 步
          </t-button>
          <t-button
            v-else-if="editable && step === 2"
            theme="primary"
            :disabled="!canSubmitReview || busy"
            :loading="operation === 'submit'"
            @click="openSubmitConfirmDialog"
          >
            推送财务核对
          </t-button>
          <template v-else-if="canCashierFill">
            <t-button
              theme="primary"
              :disabled="busy"
              :loading="operation === 'cashier_submit'"
              @click="openCashierSubmitDialog"
            >
              提交财务主管复核
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openCashierRejectDialog"
            >
              退回合同员
            </t-button>
          </template>
          <template v-else-if="canFinanceReview">
            <t-button
              theme="primary"
              :disabled="busy"
              :loading="operation === 'finance_confirm'"
              @click="openFinanceConfirmDialog"
            >
              确认期初并转主管
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openFinanceRejectDialog"
            >
              退回修改
            </t-button>
          </template>
          <template v-else-if="canReview">
            <t-button
              theme="primary"
              :disabled="busy"
              :loading="operation === 'approve'"
              @click="approveConfirmVisible = true"
            >
              复核通过并归档
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openRejectDialog"
            >
              退回修改
            </t-button>
          </template>
          <JgBusinessRecordLink
            v-else-if="currentStatus === 'confirmed' && snapshot"
            business-type="contract"
            :record-id="snapshot.contract.id"
            appearance="button-primary"
            label="打开合同详情"
            :new-tab="false"
          />
        </div>

        <nav
          aria-label="历史合同接管步骤"
          class="workbench-steps jg-workspace-scroll"
        >
          <t-button
            v-for="item in steps"
            :key="item.value"
            :theme="step === item.value ? 'primary' : 'default'"
            :variant="step === item.value ? 'base' : 'text'"
            :aria-current="step === item.value ? 'step' : undefined"
            @click="step = item.value"
          >
            <span class="step-number">{{ item.value }}</span>{{ item.label }}
          </t-button>
        </nav>
      </header>

      <t-alert
        v-if="error"
        theme="error"
        :message="error"
        role="alert"
      />
      <t-alert
        v-if="snapshot?.takeover.takeoverStatus === 'abandoned'"
        theme="info"
        :message="`该历史合同接管申请已放弃并移出主台账${snapshot.takeover.abandonReason ? `，原因：${snapshot.takeover.abandonReason}` : ''}。历史资料仅作留痕查看。`"
      />
      <t-alert
        v-if="(snapshot?.takeover.takeoverStatus === 'returned' || snapshot?.takeover.takeoverStatus === 'needs_supplement') && snapshot.takeover.reviewComment"
        theme="warning"
        :message="`已退回修改，原因：${snapshot.takeover.reviewComment}`"
      />
      <t-alert
        v-else-if="snapshot?.takeover.takeoverStatus === 'pending_cashier' || snapshot?.takeover.takeoverStatus === 'pending_finance'"
        theme="info"
        :message="canCashierFill
          ? (isUpwardContract
              ? '当前为出纳填报环节：请核对已签扫描件与对上合同信息，仅填写「接管前历史已收金额」（无历史收款请填 0 确认）后提交财务主管复核；合同金额与历史已结由合同员锁定，不可修改。'
              : '当前为出纳填报环节：请核对已签扫描件与合同信息，仅填写「接管前历史已付金额」（无历史付款请填 0 确认）后提交财务主管复核；合同金额与历史已结由合同员锁定，不可修改。')
          : '已推送出纳填写接管前历史期初已付/已收金额，出纳提交后将自动转财务主管复核。'"
      />
      <t-alert
        v-else-if="snapshot?.takeover.takeoverStatus === 'pending_finance_review'"
        theme="info"
        :message="canFinanceReview
          ? `出纳${snapshot.takeover.cashierFilledByName ? `（${snapshot.takeover.cashierFilledByName}）` : ''}已于 ${snapshot.takeover.cashierFilledAt ? dateFormat.format(new Date(snapshot.takeover.cashierFilledAt)) : '—'} 填报期初${isUpwardContract ? '已收' : '已付'} ${formatCurrency(historicalPaidYuan)}${snapshot.takeover.cashierNote ? `（备注：${snapshot.takeover.cashierNote}）` : ''}。请只读核对合同金额、历史已结与期初${isUpwardContract ? '已收' : '已付'}，无误后转合同部主管复核；如有误可退回出纳或退回合同员。`
          : `出纳${snapshot.takeover.cashierFilledByName ? `（${snapshot.takeover.cashierFilledByName}）` : ''}已填报期初${isUpwardContract ? '已收' : '已付'} ${formatCurrency(historicalPaidYuan)}，当前等待财务主管复核。`"
      />
      <t-alert
        v-else-if="snapshot?.takeover.takeoverStatus === 'pending_review' && (snapshot.takeover.financeReviewedByName || snapshot.takeover.financeConfirmedByName)"
        theme="success"
        :message="`出纳（${snapshot.takeover.cashierFilledByName || '出纳'}）已填报、财务主管（${snapshot.takeover.financeReviewedByName || snapshot.takeover.financeConfirmedByName}）已于 ${(snapshot.takeover.financeReviewedAt || snapshot.takeover.financeConfirmedAt) ? dateFormat.format(new Date((snapshot.takeover.financeReviewedAt || snapshot.takeover.financeConfirmedAt)!)) : ''} 复核确认期初金额（历史已结 ${formatCurrency(historicalSettledYuan)} / ${isUpwardContract ? '历史已收' : '历史已付'} ${formatCurrency(historicalPaidYuan)}），请合同部主管复核后归档生效。`"
      />
      <t-alert
        v-if="isUpwardContract"
        theme="info"
        message="对上合同（施工企业 ↔ 我方公司）历史接管：财务核对期初为「历史已结 / 历史已收（施工企业已付我方）」；归档生效后落入对上合同正式台账，不计入项目下游成本、不写入下游合作单位档案、严禁对外发起付款。"
      />
      <t-alert
        v-if="snapshot?.takeover.takeoverStatus === 'confirmed'"
        theme="success"
        :message="isUpwardContract
          ? `该对上历史合同已复核通过并归档生效（合同编号：${snapshot.contract.code}），已落入对上合同正式台账（不计入下游成本、严禁对外付款）。`
          : `该历史合同已复核通过并归档生效（合同编号：${snapshot.contract.code}），现已在合同台账、结算与付款中可用。`"
      >
        <template #operation>
          <JgBusinessRecordLink
            v-if="snapshot"
            business-type="contract"
            :record-id="snapshot.contract.id"
            label="前往合同详情"
            :new-tab="false"
          />
        </template>
      </t-alert>

      <t-loading
        v-if="detailLoading"
        :delay="200"
        text="正在读取历史合同接管资料"
      />

      <div
        v-else-if="step === 1"
        class="takeover-step"
      >
        <t-alert
          v-if="isSelfOperatedProject && editable"
          theme="info"
          :close="false"
          message="自营总包项目仅办理表内合同，无表外/对上合同"
        />
        <SimpleContractStep1Form
          v-model:form="form"
          v-model:bill="notionBill"
          mode="takeover"
          :project-id="projectId"
          :projects="projects"
          :version-id="snapshot?.version.id ?? ''"
          :project-locked="Boolean(snapshot && snapshot.version.versionNo > 1)"
          :contract-type-locked="false"
          :contract-type-reset-key="contractTypeResetKey"
          :bill-export-disabled="false"
          :party-a-options="partyAOptions"
          :is-self-operated-project="isSelfOperatedProject"
          :files="signedScans"
          :pending="pendingScans"
          :disabled="!editable || busy"
          @scope-change="handleScopeChange"
          @import-bill="requestBillImport"
          @export-bill="handleBillExport"
        >
          <template #takeover-sections>
            <t-card
              title="已签合同扫描件（必填，1~20 份）"
              :bordered="true"
              class="full"
            >
              <SimpleContractAttachments
                :version-id="snapshot?.version.id ?? ''"
                label="上传已签合同扫描件"
                :files="signedScans"
                :pending="pendingScans"
                :disabled="busy"
                :readonly="!editable"
                :fetch-blob="fetchSignedScanBlob"
                empty-text="尚未上传已签合同扫描件"
                @upload="queueSignedScans"
                @remove="handleRemoveScan"
              />
            </t-card>

            <t-card
              title="接管前历史期初金额（合同员仅填历史已结算，期初已付/已收由出纳填写）"
              :bordered="true"
              class="full"
            >
              <div class="opening-fields">
                <label>接管前历史已结算金额（元）{{ isDirectPaymentContractType ? "（直接付款合同不适用）" : "" }}
                  <JgMoneyInput
                    :model-value="isDirectPaymentContractType ? '0' : historicalSettledYuanText"
                    unit="yuan"
                    :disabled="isDirectPaymentContractType || !editable || busy"
                    aria-label="接管前历史已结算金额（元）"
                    @update:model-value="handleHistoricalSettledInput"
                  />
                </label>
                <div class="opening-locked-box">
                  <span class="opening-locked-box__label">{{ isUpwardContract ? "接管前历史已收金额（元，施工企业已付我方）" : "接管前历史已付金额（元）" }}</span>
                  <strong class="opening-locked-box__value">
                    {{ snapshot?.takeover.cashierFilledAt ? `${formatCurrency(historicalPaidYuan)}（出纳 ${snapshot.takeover.cashierFilledByName || ""} 已填报）` : "提交后由出纳填写" }}
                  </strong>
                  <small class="opening-locked-box__hint">合同员不可代填实付/实收金额，推送后由出纳核对流水填写，再经财务主管复核。</small>
                </div>
              </div>
              <p class="opening-hint">
                {{ isUpwardContract
                  ? "合同员请准确填写合同金额与接管前历史已结算金额（精确到分）；提交后由出纳填写对上历史已收金额，经财务主管复核后转合同部主管归档。"
                  : "合同员请准确填写合同金额与接管前历史已结算金额（精确到分）；提交后由出纳填写历史已付金额，经财务主管复核后转合同部主管归档。" }}
              </p>
            </t-card>
          </template>
        </SimpleContractStep1Form>

        <div
          v-if="editable"
          class="bottom-actions"
        >
          <t-button
            variant="outline"
            :disabled="!canSave || busy"
            :loading="operation === 'save'"
            @click="saveDraft"
          >
            保存草稿
          </t-button>
          <t-button
            theme="primary"
            :disabled="!canSave || busy"
            :loading="operation === 'save'"
            @click="advanceToStep2"
          >
            保存并前往第 2 步：提交复核 →
          </t-button>
        </div>
      </div>

      <div
        v-else
        class="takeover-step"
      >
        <t-card
          title="复核归档前核对"
          :bordered="true"
        >
          <ul class="checklist">
            <li
              v-for="item in checks"
              :key="item.label"
            >
              <t-tag
                size="small"
                variant="light"
                :theme="item.ready ? 'success' : 'warning'"
              >
                {{ item.ready ? "已就绪" : "待补充" }}
              </t-tag>
              <span>{{ item.label }}</span>
              <t-button
                v-if="!item.ready && editable"
                size="small"
                variant="text"
                theme="primary"
                @click="step = 1"
              >
                返回第 1 步补充
              </t-button>
            </li>
            <li data-testid="takeover-checklist-contract-type">
              <JgStatusTag
                :label="hasContractType ? '已就绪' : '待补充'"
                :tone="hasContractType ? 'success' : 'warning'"
                size="small"
              />
              <span>合同类型与结算口径：</span>
              <t-space size="small" align="center" break-line>
                <strong>{{ currentTakeoverTypeBadges.categoryLabel }}</strong>
                <JgStatusTag
                  v-if="currentTakeoverTypeBadges.settlementBadge"
                  :label="currentTakeoverTypeBadges.settlementBadge.label"
                  :tone="currentTakeoverTypeBadges.settlementBadge.tone"
                  size="small"
                />
              </t-space>
              <t-button
                v-if="editable"
                size="small"
                variant="text"
                theme="primary"
                @click="step = 1"
              >
                {{ hasContractType ? "返回第 1 步修改" : "返回第 1 步选择" }}
              </t-button>
            </li>
          </ul>
        </t-card>

        <t-card
          v-if="canCashierFill"
          title="出纳填写接管前历史期初已付 / 已收金额"
          :bordered="true"
          data-testid="takeover-cashier-panel"
        >
          <dl class="summary-grid takeover-locked-facts">
            <div>
              <dt>合同金额（合同员已锁定）</dt>
              <dd class="amount-num">
                {{ form.amountNature === 'uncapped' ? '无固定总价' : formatCurrency(form.amountYuan ?? 0) }}
              </dd>
            </div>
            <div>
              <dt>接管前历史已结算金额（合同员已锁定）</dt>
              <dd class="amount-num">
                {{ isDirectPaymentContractType ? "不适用（0.00）" : formatCurrency(historicalSettledYuan) }}
              </dd>
            </div>
          </dl>
          <div class="opening-fields">
            <label>{{ isUpwardContract ? "接管前历史已收金额（元，施工企业已付我方）" : "接管前历史已付金额（元）" }}
              <JgMoneyInput
                :model-value="historicalPaidYuanText"
                unit="yuan"
                :disabled="busy"
                :aria-label="isUpwardContract ? '接管前历史已收金额（元）' : '接管前历史已付金额（元）'"
                @update:model-value="handleHistoricalPaidInput"
              />
            </label>
            <label>出纳填报备注（选填）
              <t-input
                v-model="cashierNote"
                :maxlength="300"
                :disabled="busy"
                placeholder="例如：核对银行流水截至 2026-06 累计实付，若无历史付款可填 0 并备注说明"
              />
            </label>
          </div>
          <p class="opening-hint">
            {{ isUpwardContract
              ? "出纳仅填写对上历史已收（施工企业已付我方）金额，确无历史收款请填 0 并提交确认；合同金额与历史已结不可修改，提交后将流转至财务主管复核。"
              : "出纳仅填写接管前历史已付金额，确无历史付款请填 0 并提交确认；合同金额与历史已结不可修改，提交后将流转至财务主管复核。" }}
          </p>
        </t-card>

        <t-card
          v-else-if="canFinanceReview"
          title="财务主管只读复核期初金额"
          :bordered="true"
          data-testid="takeover-finance-review-panel"
        >
          <dl class="summary-grid takeover-locked-facts">
            <div>
              <dt>合同总金额（含税）</dt>
              <dd class="amount-num">
                {{ form.amountNature === 'uncapped' ? '无固定总价' : formatCurrency(form.amountYuan ?? 0) }}
              </dd>
            </div>
            <div>
              <dt>接管前历史已结算金额</dt>
              <dd class="amount-num">
                {{ isDirectPaymentContractType ? "不适用（0.00）" : formatCurrency(historicalSettledYuan) }}
              </dd>
            </div>
            <div>
              <dt>{{ isUpwardContract ? "出纳填报历史已收金额" : "出纳填报历史已付金额" }}</dt>
              <dd class="amount-num">
                {{ formatCurrency(historicalPaidYuan) }}
              </dd>
            </div>
            <div>
              <dt>出纳填报人 / 填报时间</dt>
              <dd>
                {{ snapshot?.takeover.cashierFilledByName || "—" }}
                <template v-if="snapshot?.takeover.cashierFilledAt">
                  · {{ dateFormat.format(new Date(snapshot.takeover.cashierFilledAt)) }}
                </template>
              </dd>
            </div>
            <div v-if="snapshot?.takeover.cashierNote">
              <dt>出纳填报备注</dt>
              <dd>{{ snapshot.takeover.cashierNote }}</dd>
            </div>
          </dl>
          <div class="opening-fields">
            <label v-if="!isUpwardContract">期初已收票金额（元，选填）
              <JgMoneyInput
                v-model="historicalInvoicedYuanText"
                unit="yuan"
                :disabled="busy"
                placeholder="选填接管前累计已收到发票金额（如无或暂不填可留空，归档后仍可补录）"
                aria-label="期初已收票金额（元，选填）"
                data-testid="takeover-finance-historical-invoiced-input"
              />
            </label>
            <label>财务主管复核备注（选填）
              <t-input
                v-model="financeReviewNote"
                :maxlength="300"
                :disabled="busy"
                placeholder="选填复核意见（复核阶段禁止篡改金额，金额有误请点击退回）"
              />
            </label>
          </div>
          <p class="opening-hint">
            财务主管只读核对合同金额、历史已结与出纳填报的期初已付/已收；核对无误确认后转合同部主管归档，若期初已付有误可退回出纳重填，若合同/结算有误可退回合同员修改。
          </p>
        </t-card>

        <t-card
          title="历史合同核心资料汇总"
          :bordered="true"
        >
          <dl class="summary-grid">
            <div>
              <dt>所属项目</dt>
              <dd>{{ projectName }}</dd>
            </div>
            <div>
              <dt>合同名称</dt>
              <dd>{{ form.contractName || "—" }}</dd>
            </div>
            <div>
              <dt>原合同编号</dt>
              <dd class="jg-mono-code">{{ snapshot?.contract.code || form.contractNo || "复核通过后自动分配" }}</dd>
            </div>
            <div>
              <dt>合同分类</dt>
              <dd>{{ relationshipFullLabel(form.contractRelationship) }}</dd>
            </div>
            <div data-testid="takeover-summary-contract-type">
              <dt>合同类型与结算口径</dt>
              <dd>
                <t-space size="small" align="center" break-line>
                  <span>{{ currentTakeoverTypeBadges.categoryLabel }}</span>
                  <JgStatusTag
                    v-if="currentTakeoverTypeBadges.settlementBadge"
                    :label="currentTakeoverTypeBadges.settlementBadge.label"
                    :tone="currentTakeoverTypeBadges.settlementBadge.tone"
                    size="small"
                  />
                </t-space>
              </dd>
            </div>
            <div>
              <dt>甲方单位</dt>
              <dd>{{ form.partyA.name || "—" }}</dd>
            </div>
            <div>
              <dt>乙方单位</dt>
              <dd>{{ form.partyB.name || "—" }}</dd>
            </div>
            <div>
              <dt>合同总金额（含税）</dt>
              <dd class="amount-num">
                <template v-if="form.amountNature === 'uncapped'">
                  无固定总价<span v-if="form.advanceLimitYuan && form.advanceLimitYuan > 0">（约定预付款上限 {{ formatCurrency(form.advanceLimitYuan) }}）</span>
                </template>
                <template v-else>
                  {{ formatCurrency(form.amountYuan ?? 0) }}
                </template>
              </dd>
            </div>
            <div>
              <dt>发票与税率</dt>
              <dd>{{ formatTaxInvoiceType(form.invoiceType) }} · {{ form.taxRatePercent ? `${form.taxRatePercent}%` : "按清单/默认税率" }}</dd>
            </div>
            <div>
              <dt>{{ isUpwardContract ? "接管前历史已结 / 已收（施工企业已付我方）" : "接管前历史已结 / 已付" }}</dt>
              <dd class="amount-num">
                {{ historicalSettledParsed.valid ? formatCurrency(historicalSettledParsed.yuanNumber) : "待修正" }} / {{ historicalPaidParsed.valid ? formatCurrency(historicalPaidParsed.yuanNumber) : "待修正" }}
                <span
                  v-if="snapshot?.takeover.financeConfirmedByName"
                  class="finance-badge"
                >（财务 {{ snapshot.takeover.financeConfirmedByName }} 已确认）</span>
              </dd>
            </div>
            <div v-if="!isUpwardContract && historicalInvoicedYuan > 0">
              <dt>接管前期初已收票金额</dt>
              <dd class="amount-num">
                {{ formatCurrency(historicalInvoicedYuan) }}
              </dd>
            </div>
            <div>
              <dt>合同清单行数</dt>
              <dd>{{ notionBill.rows.length }} 行</dd>
            </div>
          </dl>
        </t-card>

        <SimpleTakeoverOpeningPaidCorrectionPanel
          v-if="currentStatus === 'confirmed' && snapshot"
          :takeover-id="snapshot.takeover.id"
          :is-upward="isUpwardContract"
          @updated="refreshConfirmedSnapshot"
        />

        <t-card
          v-if="currentStatus === 'confirmed' && snapshot"
          title="历史合同税务资料与修订留痕"
          :bordered="true"
        >
          <template #actions>
            <t-button
              size="small"
              variant="outline"
              :loading="taxFactsLoading"
              @click="reloadTakeoverTaxFacts"
            >
              重新读取
            </t-button>
          </template>

          <t-alert
            v-if="taxFactsError"
            theme="warning"
            class="tax-facts-alert"
            :message="taxFactsError"
          />

          <dl class="summary-grid">
            <div>
              <dt>当前发票类型</dt>
              <dd>{{ takeoverTaxInvoiceLabel }}</dd>
            </div>
            <div>
              <dt>计税方式 / 税率</dt>
              <dd>{{ takeoverTaxModeLabel }} · {{ takeoverTaxRateDisplay }}</dd>
            </div>
            <div>
              <dt>税务记录状态</dt>
              <dd>
                <t-tag
                  size="small"
                  variant="light"
                  :theme="takeoverTaxStatusTheme"
                >
                  {{ takeoverTaxStatusLabel }}
                </t-tag>
              </dd>
            </div>
            <div>
              <dt>冻结与确认记录</dt>
              <dd>{{ takeoverTaxFrozenText }}</dd>
            </div>
          </dl>

          <div
            v-if="taxFactRevisions.length"
            class="tax-facts-revisions"
          >
            <h4>税务修订历史（{{ taxFactRevisions.length }} 条）</h4>
            <ul>
              <li
                v-for="rev in taxFactRevisions"
                :key="rev.id"
              >
                <div class="tax-facts-revision-head">
                  <t-tag
                    size="small"
                    variant="light"
                    :theme="taxRevisionStatusTheme(rev.status)"
                  >
                    {{ taxRevisionStatusLabel(rev.status) }}
                  </t-tag>
                  <strong>第 {{ rev.revisionNo }} 次 · {{ rev.kind === "supplement" ? "补录" : "更正" }}</strong>
                  <span>{{ formatTaxInvoiceType(rev.invoiceType) }} · {{ rev.defaultTaxRatePercent ? `${rev.defaultTaxRatePercent}%` : "税率未变更" }}</span>
                </div>
                <p v-if="rev.confirmationExplanation">
                  说明：{{ rev.confirmationExplanation }}
                </p>
                <p v-if="rev.financeReviewComment">
                  财务复核意见：{{ rev.financeReviewComment }}
                </p>
                <p v-if="rev.contractReviewComment">
                  合同主管确认意见：{{ rev.contractReviewComment }}
                </p>
              </li>
            </ul>
          </div>
          <p
            v-else-if="!taxFactsLoading && !taxFactsError"
            class="opening-hint"
          >
            当前暂无额外税务修订记录，以归档冻结的发票类型与税率为准。
          </p>

          <t-alert
            theme="info"
            class="tax-facts-alert"
            message="如需调整已归档历史合同的发票类型或税率，请前往合同详情页发起变更或补充协议。"
          >
            <template #operation>
              <JgBusinessRecordLink
                business-type="contract"
                :record-id="snapshot.contract.id"
                label="打开合同详情"
                :new-tab="false"
              />
            </template>
          </t-alert>
        </t-card>

        <t-card
          title="已签合同扫描件核验"
          :bordered="true"
        >
          <SimpleContractAttachments
            :version-id="snapshot?.version.id ?? ''"
            label="已签合同扫描件"
            :files="signedScans"
            :pending="pendingScans"
            :fetch-blob="fetchSignedScanBlob"
            readonly
            empty-text="尚未上传已签合同扫描件"
          />
        </t-card>

        <div class="bottom-actions">
          <t-button
            variant="outline"
            :disabled="busy"
            @click="step = 1"
          >
            ← 返回第 1 步查看明细与清单
          </t-button>
          <t-button
            v-if="snapshot?.canWithdraw"
            theme="warning"
            variant="outline"
            :disabled="busy"
            :loading="operation === 'withdraw'"
            @click="openWithdrawDialogFromEditor"
          >
            撤回上一步提交
          </t-button>
          <t-button
            v-if="snapshot?.canDeleteDraft"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openAbandonDialog(snapshot.takeover.id, 'delete_pristine_draft', 'editor')"
          >
            删除草稿
          </t-button>
          <t-button
            v-else-if="snapshot?.canAbandon"
            theme="danger"
            variant="outline"
            :disabled="busy"
            @click="openAbandonDialog(snapshot.takeover.id, 'abandon_application', 'editor')"
          >
            放弃申请
          </t-button>
          <t-button
            v-if="editable"
            theme="primary"
            :disabled="!canSubmitReview || busy"
            :loading="operation === 'submit'"
            @click="openSubmitConfirmDialog"
          >
            推送财务核对
          </t-button>
          <template v-else-if="canCashierFill">
            <t-button
              theme="primary"
              :disabled="busy"
              :loading="operation === 'cashier_submit'"
              @click="openCashierSubmitDialog"
            >
              提交财务主管复核
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openCashierRejectDialog"
            >
              退回合同员
            </t-button>
          </template>
          <template v-else-if="canFinanceReview">
            <t-button
              theme="primary"
              :disabled="busy"
              :loading="operation === 'finance_confirm'"
              @click="openFinanceConfirmDialog"
            >
              确认期初金额并转合同部主管
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openFinanceRejectDialog"
            >
              退回修改
            </t-button>
          </template>
          <template v-else-if="canReview">
            <t-button
              theme="primary"
              :disabled="busy"
              :loading="operation === 'approve'"
              @click="approveConfirmVisible = true"
            >
              复核通过并归档入账
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :disabled="busy"
              @click="openRejectDialog"
            >
              退回修改
            </t-button>
          </template>
        </div>
      </div>

      <ApprovalProgressPanel
        v-if="snapshot?.takeover.id"
        business-type="takeover_review"
        :business-id="snapshot.takeover.id"
        :refresh-key="`${snapshot.takeover.id}:${snapshot.takeover.takeoverStatus}:${snapshot.takeover.updatedAt}`"
      />
    </template>

    <SensitiveActionDialog
      v-model="submitConfirmVisible"
      title="推送财务核对"
      description="确认历史合同信息、历史已结算金额、清单与已签合同扫描件均已核对无误，推送出纳填写接管前历史期初已付/已收金额？"
      confirm-text="确认推送出纳"
      confirm-theme="primary"
      :loading="operation === 'submit'"
      :error="submitConfirmError"
      @confirm="handleSubmitReview"
    />

    <SensitiveActionDialog
      v-model="cashierSubmitVisible"
      title="出纳提交期初已付金额至财务主管复核"
      :description="isUpwardContract
        ? `确认填报对上合同接管前历史已收（施工企业已付我方）${historicalPaidParsed.valid ? formatCurrency(historicalPaidParsed.yuanNumber) : '—'}？提交后将立即推送财务主管只读复核。`
        : `确认填报接管前历史已付 ${historicalPaidParsed.valid ? formatCurrency(historicalPaidParsed.yuanNumber) : '—'}（如无历史付款则为 ¥0.00）？提交后将立即推送财务主管只读复核。`"
      confirm-text="确认提交财务主管复核"
      confirm-theme="primary"
      require-password
      :loading="operation === 'cashier_submit'"
      :error="cashierSubmitError"
      @confirm="handleCashierSubmit"
    />

    <SensitiveActionDialog
      v-model="cashierRejectVisible"
      title="退回合同员修改"
      description="退回后该历史合同将返回给合同员修改合同信息、历史已结算金额或扫描件后重新推送。"
      confirm-text="确认退回合同员"
      confirm-theme="danger"
      require-reason
      reason-label="退回原因"
      :loading="operation === 'cashier_reject'"
      :error="cashierRejectError"
      @confirm="handleCashierReject"
    />

    <SensitiveActionDialog
      v-model="financeConfirmVisible"
      title="确认期初金额并转合同部主管"
      :description="isUpwardContract
        ? `确认核对无误：历史已结算 ${formatCurrency(historicalSettledYuan)}、出纳填报历史已收 ${formatCurrency(historicalPaidYuan)}？确认后将流转至合同部主管复核并归档入对上正式台账。`
        : `确认核对无误：历史已结算 ${formatCurrency(historicalSettledYuan)}、出纳填报历史已付 ${formatCurrency(historicalPaidYuan)}${historicalInvoicedParsed.valid && !historicalInvoicedParsed.empty ? `、期初已收票 ${formatYuanDisplay(historicalInvoicedParsed.normalizedYuanText)}` : ''}？确认后将流转至合同部主管复核并归档入账。`"
      confirm-text="确认并转合同部主管"
      confirm-theme="primary"
      require-password
      :require-reason="Boolean(snapshot?.requiresFinanceSelfReview)"
      reason-label="自审原因"
      :loading="operation === 'finance_confirm'"
      :error="financeConfirmError"
      @confirm="handleFinanceConfirm"
    />

    <SensitiveActionDialog
      v-model="financeRejectVisible"
      title="财务主管定向退回"
      description="请选择退回对象并说明原因：若仅期初已付/已收有误，退回出纳重填即可，无需折腾合同员。"
      confirm-text="确认退回"
      confirm-theme="danger"
      require-reason
      reason-label="退回原因"
      :loading="operation === 'finance_reject'"
      :error="financeRejectError"
      @confirm="handleFinanceReject"
    >
      <div class="takeover-return-target">
        <span>退回对象</span>
        <t-radio-group v-model="financeRejectTarget">
          <t-radio value="cashier">
            退回出纳重新核填期初已付/已收（默认）
          </t-radio>
          <t-radio value="applicant">
            退回合同员修改重提
          </t-radio>
        </t-radio-group>
      </div>
    </SensitiveActionDialog>

    <SensitiveActionDialog
      v-model="approveConfirmVisible"
      title="复核通过并归档入账"
      :description="isUpwardContract
        ? '复核通过后将分配/确认对上合同编号、生效合同版本与清单、归档已签扫描件并落入对上合同正式台账（不计入项目下游成本、不入下游合作单位档案、严禁对外发起付款）。'
        : '复核通过后将立即分配/确认合同编号、生效合同版本与清单、归档已签扫描件并同步进入合同台账、结算与付款流程。'"
      confirm-text="确认复核通过"
      confirm-theme="primary"
      require-password
      :require-reason="Boolean(snapshot?.requiresReviewSelfReview)"
      reason-label="自审原因"
      :loading="operation === 'approve'"
      :error="approveConfirmError"
      @confirm="handleApproveReview"
    />

    <SensitiveActionDialog
      v-model="rejectDialogVisible"
      title="合同部主管定向退回"
      description="请选择退回对象并填写明确退回原因。"
      confirm-text="确认退回"
      confirm-theme="danger"
      require-reason
      reason-label="退回原因"
      :loading="operation === 'reject'"
      :error="rejectDialogError"
      @confirm="handleRejectReview"
    >
      <div class="takeover-return-target">
        <span>退回对象</span>
        <t-radio-group v-model="contractRejectTarget">
          <t-radio value="applicant">
            退回合同员修改重提（默认）
          </t-radio>
          <t-radio value="cashier">
            退回出纳重新核填期初已付/已收
          </t-radio>
        </t-radio-group>
      </div>
    </SensitiveActionDialog>

    <SensitiveActionDialog
      v-model="abandonDialogVisible"
      :title="abandonDialogAction === 'delete_pristine_draft' ? '删除历史合同接管草稿' : '放弃历史合同接管申请（移出主台账）'"
      :description="abandonDialogAction === 'delete_pristine_draft'
        ? '确认彻底删除这份从未提交核对的草稿吗？删除后无法恢复。'
        : '放弃后，本单据将移出主台账与首页待办，原资料与退回留痕仍可在「已结束」视图按权限查看。'"
      :confirm-text="abandonDialogAction === 'delete_pristine_draft' ? '确认删除草稿' : '确认放弃申请'"
      confirm-theme="danger"
      :require-reason="abandonDialogAction === 'abandon_application'"
      reason-label="放弃原因"
      :loading="operation === 'abandon'"
      :error="abandonDialogError"
      @confirm="handleAbandonTakeover"
    />

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      :title="withdrawDialogTitle"
      :facts="withdrawDialogFacts"
      :extra-hint="withdrawDialogHint"
      :loading="operation === 'withdraw'"
      :error="withdrawDialogError"
      confirm-text="确认撤回"
      cancel-text="暂不撤回"
      @confirm="handleWithdrawTakeover"
    />

    <t-dialog
      attach="body"
      :visible="Boolean(pendingImportFile)"
      header="导入历史合同清单"
      body="导入会替换当前清单内容，确定继续导入吗？"
      :confirm-btn="{ content: '确认导入', theme: 'primary' }"
      @close="pendingImportFile = undefined"
      @confirm="confirmBillImport"
    />
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  formatLedgerStatusToken
} from "../../lib/ledger-plain-text";
import { toastSuccess } from "../../lib/feedback-toast";
import {
  canPerform,
  formatNotionBillMoney,
  hasBillPrice,
  isDirectPaymentContract,
  normalizeContractTypeKey,
  notionBillTaxRates,
  type NotionBillDocument
} from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { saveBlob } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode,
  type ProjectContractingMode
} from "../../api/project-operating-profile.api";
import {
  listSimpleContractProjects,
  type SimpleContractFile,
  type SimpleContractForm
} from "../../api/simple-contract-workbench.api";
import { fetchContractCreateCapabilities } from "../../api/contract-workbench.api";
import { formatYuanDisplay, yuanTextToCentsText } from "../../lib/money";
import {
  abandonSimpleTakeover,
  approveSimpleTakeoverReview,
  confirmSimpleTakeoverFinance,
  createSimpleTakeover,
  exportSimpleTakeoverBill,
  fetchSimpleTakeover,
  fetchSimpleTakeoverProjectParties,
  fetchSimpleTakeoverSignedScanBlob,
  fetchSimpleTakeoverTaxFactRevisions,
  importSimpleTakeoverBill,
  listSimpleTakeovers,
  rejectSimpleTakeoverCashier,
  rejectSimpleTakeoverFinance,
  rejectSimpleTakeoverReview,
  removeSimpleTakeoverSignedScan,
  saveSimpleTakeover,
  submitSimpleTakeoverCashier,
  submitSimpleTakeoverReview,
  uploadSimpleTakeoverSignedScan,
  withdrawSimpleTakeover,
  type SimpleTakeoverListItem,
  type SimpleTakeoverReturnTarget,
  type SimpleTakeoverSnapshot,
  type SimpleTakeoverStatus,
  type SimpleTakeoverTaxFactRevisionRow,
  type SimpleTakeoverTaxFactSummary,
  type SimpleTakeoverWithdrawStage
} from "../../api/simple-contract-takeover.api";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import { hasUpcomingApprovalTurn } from "../../components/jg-pending-handler.helpers";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import {
  resolveContractTypeDisplayBadges,
  type ContractPickerRelationship
} from "../../components/contract-type-picker.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { formatBeijingDateTime } from "../../lib/date-display";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { resolveNextDefaultDescTableSort } from "./contract-list.config";
import SimpleContractAttachments from "./workbench/SimpleContractAttachments.vue";
import SimpleContractStep1Form from "./workbench/SimpleContractStep1Form.vue";
import SimpleTakeoverOpeningPaidCorrectionPanel from "./components/SimpleTakeoverOpeningPaidCorrectionPanel.vue";
import { emptyNotionBill } from "./workbench/notion-bill.utils";

function emptyTakeoverForm(): SimpleContractForm {
  return {
    contractName: "",
    contractNo: "",
    contractTypeKey: "",
    contractRelationship: "in_ledger",
    partyA: { name: "" },
    partyB: { name: "" },
    amountYuan: null,
    taxRatePercent: "",
    invoiceType: "",
    pricingMode: "",
    signDate: "",
    startDate: "",
    endDate: "",
    deliveryLocation: "",
    qualityRequirement: "",
    settlementMethod: "",
    paymentTermsText: "",
    extraClausesText: ""
  };
}

async function createTakeoverWithCapability(payload: Parameters<typeof createSimpleTakeover>[0]) {
  const capability = await fetchContractCreateCapabilities(payload.projectId);
  const sameProject = capability.projectId === payload.projectId;
  if (!sameProject) throw new Error("读取的项目与当前项目不一致");
  const operationAllowed = capability.availableActions.includes("create_contract_draft");
  if (!operationAllowed) throw new Error("当前账号不能在此项目新建历史合同接管");
  return createSimpleTakeover(payload);
}

async function saveTakeoverWithCapability(id: string, payload: Parameters<typeof saveSimpleTakeover>[1]) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.readiness.canSaveDraft;
  if (!operationAllowed) throw new Error("当前历史合同不可编辑，请刷新后核对");
  return saveSimpleTakeover(id, payload);
}

async function uploadSignedScanWithCapability(id: string, file: File) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.readiness.canSaveDraft;
  if (!operationAllowed) throw new Error("当前历史合同不可上传扫描件，请刷新后核对");
  return uploadSimpleTakeoverSignedScan(id, file);
}

async function removeSignedScanWithCapability(id: string, fileId: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.readiness.canSaveDraft;
  if (!operationAllowed) throw new Error("当前历史合同不可移除扫描件，请刷新后核对");
  return removeSimpleTakeoverSignedScan(id, fileId);
}

async function importTakeoverBillWithCapability(id: string, file: File) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.readiness.canSaveDraft;
  if (!operationAllowed) throw new Error("当前历史合同不可导入清单，请刷新后核对");
  return importSimpleTakeoverBill(id, file);
}

async function exportTakeoverBillWithCapability(id: string, bill: NotionBillDocument, contractName: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.readiness.canExportBill;
  if (!operationAllowed) throw new Error("当前历史合同不可导出清单，请刷新后核对");
  return exportSimpleTakeoverBill(id, bill, contractName);
}

async function submitTakeoverReviewWithCapability(id: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.readiness.canSubmitReview;
  if (!operationAllowed) throw new Error("当前历史合同尚未满足推送财务核对条件，请补齐资料后重试");
  return submitSimpleTakeoverReview(id);
}

async function submitTakeoverCashierWithCapability(
  id: string,
  payload: Parameters<typeof submitSimpleTakeoverCashier>[1]
) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canCashierFill;
  if (!operationAllowed) throw new Error("当前账号不能填报该历史合同的期初已付金额");
  return submitSimpleTakeoverCashier(id, payload);
}

async function rejectTakeoverCashierWithCapability(id: string, reason: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canCashierFill;
  if (!operationAllowed) throw new Error("当前账号不能退回该历史合同接管记录");
  return rejectSimpleTakeoverCashier(id, reason);
}

async function confirmTakeoverFinanceWithCapability(
  id: string,
  payload: Parameters<typeof confirmSimpleTakeoverFinance>[1]
) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canFinanceReview;
  if (!operationAllowed) throw new Error("当前账号不能确认该历史合同的财务期初金额");
  return confirmSimpleTakeoverFinance(id, payload);
}

async function rejectTakeoverFinanceWithCapability(
  id: string,
  reason: string,
  returnTarget: SimpleTakeoverReturnTarget
) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canFinanceReview;
  if (!operationAllowed) throw new Error("当前账号不能退回该历史合同接管记录");
  return rejectSimpleTakeoverFinance(id, reason, returnTarget);
}

async function rejectTakeoverReviewWithCapability(
  id: string,
  reason: string,
  returnTarget: SimpleTakeoverReturnTarget
) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canReview;
  if (!operationAllowed) throw new Error("当前账号不能退回该历史合同接管记录");
  return rejectSimpleTakeoverReview(id, reason, returnTarget);
}

async function approveTakeoverReviewWithCapability(
  id: string,
  payload?: Parameters<typeof approveSimpleTakeoverReview>[1]
) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canReview;
  if (!operationAllowed) throw new Error("当前账号不能复核通过该历史合同接管记录");
  return approveSimpleTakeoverReview(id, payload);
}

async function deleteTakeoverDraftWithCapability(id: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canDeleteDraft;
  if (!operationAllowed) throw new Error("当前历史合同草稿不可直接删除，请刷新后核对");
  return abandonSimpleTakeover(id, { action: "delete_pristine_draft" });
}

async function abandonTakeoverWithCapability(id: string, reason: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canAbandon;
  if (!operationAllowed) throw new Error("当前历史合同接管记录不可放弃，请刷新后核对");
  return abandonSimpleTakeover(id, { action: "abandon_application", reason });
}

async function withdrawTakeoverWithCapability(id: string, reason: string) {
  const latest = await fetchSimpleTakeover(id);
  const sameTakeover = latest.takeover.id === id;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canWithdraw;
  if (!operationAllowed) throw new Error("当前历史合同接管状态已变更或下一环节已办理，不可撤回");
  return withdrawSimpleTakeover(id, reason);
}

const route = useRoute();
const router = useRouter();
const routeBatchId = computed(() => readSingleRouteQuery(route.query, "batchId"));
const auth = useAuthStore();
const isCompact = useCompactViewport();

const rootEl = ref<HTMLElement>();
const mode = ref<"list" | "editor">("list");
const step = ref(1);
const listLoading = ref(false);
const detailLoading = ref(false);
const error = ref("");
const operation = ref<"" | "save" | "upload" | "submit" | "cashier_submit" | "cashier_reject" | "finance_confirm" | "finance_reject" | "approve" | "reject" | "abandon" | "withdraw" | "import" | "export">("");
const withdrawDialogVisible = ref(false);
const withdrawDialogError = ref("");
const withdrawDialogOrigin = ref<"list" | "editor">("editor");
const withdrawTarget = ref<{
  id: string;
  contractName: string;
  projectName: string;
  status: SimpleTakeoverStatus;
  stage: SimpleTakeoverWithdrawStage | null;
} | null>(null);

const withdrawDialogTitle = computed(() => {
  const stage = withdrawTarget.value?.stage;
  if (stage === "cashier") return "撤回出纳期初核对提交";
  if (stage === "finance_director") return "撤回财务主管复核提交";
  return "撤回历史合同接管提交";
});

const withdrawDialogHint = computed(() => {
  const stage = withdrawTarget.value?.stage;
  if (stage === "cashier") return "撤回后将退回「待出纳填写期初已付」状态，您可重新核对并修改期初已付金额。";
  if (stage === "finance_director") return "撤回后将退回「待财务主管复核」状态，您可重新复核或退回出纳修改。";
  return "撤回后将回到「草稿」状态，您可继续修改全部合同字段并重新推送财务核对，或放弃申请。";
});

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  const target = withdrawTarget.value;
  if (!target) return [];
  return [
    { label: "合同名称", value: target.contractName || "历史合同接管", emphasis: true },
    { label: "所属项目", value: target.projectName || "—" },
    { label: "当前状态", value: statusText(target.status) }
  ];
});

const projects = ref<Array<{ label: string; value: string }>>([]);
const partyAOptions = ref<Array<{ companyId: string; name: string; creditCode?: string | null }>>([]);
const projectConstructionEnterprise = ref<{ companyId: string; name: string; creditCode?: string | null } | null>(null);
let profileLoadSequence = 0;
let openRecordSequence = 0;
const filterProjectId = ref("");
const filterStatus = ref("");
const records = ref<SimpleTakeoverListItem[]>([]);

const takeoverId = ref("");
const projectId = ref("");
const snapshot = ref<SimpleTakeoverSnapshot | null>(null);
const form = ref<SimpleContractForm>(emptyTakeoverForm());
const contractTypeResetKey = ref(0);
const notionBill = ref<NotionBillDocument>(emptyNotionBill());
const signedScans = ref<SimpleContractFile[]>([]);
const pendingScans = ref<Array<{ id: string; file: File }>>([]);
const MAX_SAFE_OPENING_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

type ParsedOpeningYuanResult =
  | { valid: true; empty: boolean; yuanNumber: number; normalizedYuanText: string }
  | { valid: false; error: string };

function parseOptionalNonNegativeOpeningYuan(
  raw: string,
  fieldLabel: string
): ParsedOpeningYuanResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, empty: true, yuanNumber: 0, normalizedYuanText: "" };
  }
  try {
    const cents = BigInt(yuanTextToCentsText(trimmed));
    if (cents < 0n) {
      return { valid: false, error: `${fieldLabel}必须是非负数字，最多保留两位小数` };
    }
    if (cents > MAX_SAFE_OPENING_CENTS) {
      return { valid: false, error: `${fieldLabel}超出系统可保存范围` };
    }
    return {
      valid: true,
      empty: false,
      yuanNumber: Number(cents) / 100,
      normalizedYuanText: trimmed
    };
  } catch {
    return { valid: false, error: `${fieldLabel}必须是非负数字，最多保留两位小数` };
  }
}

function numberToEditableYuanText(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";
  return value.toFixed(2);
}

const historicalSettledYuan = ref(0);
const historicalSettledYuanText = ref("0");
const historicalPaidYuan = ref(0);
const historicalPaidYuanText = ref("0");
const historicalInvoicedYuan = ref(0);
const historicalInvoicedYuanText = ref("");

function handleHistoricalSettledInput(value: string) {
  if (isDirectPaymentContractType.value) {
    historicalSettledYuanText.value = "0";
    historicalSettledYuan.value = 0;
    return;
  }
  historicalSettledYuanText.value = value;
  const parsed = parseOptionalNonNegativeOpeningYuan(value, "接管前历史已结算金额");
  if (parsed.valid) {
    historicalSettledYuan.value = parsed.yuanNumber;
  }
}

function handleHistoricalPaidInput(value: string) {
  historicalPaidYuanText.value = value;
  const parsed = parseOptionalNonNegativeOpeningYuan(
    value,
    isUpwardContract.value ? "接管前历史已收金额" : "接管前历史已付金额"
  );
  if (parsed.valid) {
    historicalPaidYuan.value = parsed.yuanNumber;
  }
}
const cashierNote = ref("");
const financeReviewNote = ref("");
const savedAt = ref("");

const taxFactsLoading = ref(false);
const taxFactsError = ref("");
const taxFactCurrent = ref<SimpleTakeoverTaxFactSummary | null>(null);
const taxFactRevisions = ref<SimpleTakeoverTaxFactRevisionRow[]>([]);
let taxFactsLoadSequence = 0;

function formatTaxInvoiceType(raw: string | null | undefined): string {
  if (raw === "vat_special" || raw === "增值税专用发票") return "增值税专用发票";
  if (raw === "vat_general" || raw === "增值税普通发票") return "增值税普通发票";
  if (raw === "none" || raw === "无需发票") return "暂无需发票";
  return formatLedgerStatusToken(raw, "默认增值税专用发票");
}

function taxRevisionStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    draft: "草稿",
    pending_finance_review: "待财务复核",
    pending_contract_confirmation: "待主管确认",
    confirmed: "已确认生效",
    rejected: "已驳回",
    abandoned: "已放弃"
  };
  return labels[status] ?? formatLedgerStatusToken(status, "处理中");
}

function taxRevisionStatusTheme(status: string): "success" | "warning" | "danger" | "primary" | "default" {
  if (status === "confirmed") return "success";
  if (status === "pending_finance_review" || status === "pending_contract_confirmation") return "primary";
  if (status === "rejected") return "danger";
  if (status === "draft") return "warning";
  return "default";
}

const takeoverTaxInvoiceLabel = computed(() =>
  formatTaxInvoiceType(taxFactCurrent.value?.invoiceType ?? form.value.invoiceType)
);

const takeoverTaxModeLabel = computed(() => {
  const modeValue = taxFactCurrent.value?.taxMode;
  if (modeValue === "multiple_rate") return "特殊多税率";
  if (modeValue === "single_rate") return "单一税率";
  const billRates = notionBillTaxRates(notionBill.value);
  return billRates.length > 1 ? "特殊多税率" : "单一税率";
});

const takeoverTaxRateDisplay = computed(() => {
  const fromServer = taxFactCurrent.value?.defaultTaxRatePercent;
  if (fromServer !== null && fromServer !== undefined && String(fromServer).trim()) {
    return `${String(fromServer).trim()}%`;
  }
  if (form.value.taxRatePercent?.trim()) {
    return `${form.value.taxRatePercent.trim()}%`;
  }
  const billRates = notionBillTaxRates(notionBill.value);
  if (billRates.length === 1) return `${billRates[0]}%`;
  if (billRates.length > 1) return `清单多税率（${billRates.map((rate) => `${rate}%`).join(" / ")}）`;
  return "默认税率（按开票依据核定）";
});

const takeoverTaxStatusLabel = computed(() => {
  const statusValue = taxFactCurrent.value?.status;
  if (statusValue === "confirmed") return "已确认";
  if (statusValue === "pending") return "待核对";
  return snapshot.value?.version.taxFactsFrozenAt ? "已归档冻结" : "待核对";
});

const takeoverTaxStatusTheme = computed<"success" | "warning">(() =>
  taxFactCurrent.value?.status === "confirmed" || Boolean(snapshot.value?.version.taxFactsFrozenAt)
    ? "success"
    : "warning"
);

const takeoverTaxFrozenText = computed(() => {
  const parts: string[] = [];
  const frozenAt = snapshot.value?.version.taxFactsFrozenAt;
  if (frozenAt) {
    parts.push(`冻结于 ${formatBeijingDateTime(frozenAt)}`);
  }
  if (typeof taxFactCurrent.value?.revision === "number") {
    parts.push(`v${taxFactCurrent.value.revision}`);
  }
  return parts.length ? parts.join(" · ") : "以归档版本为准";
});

function reloadTakeoverTaxFacts() {
  const current = snapshot.value;
  if (!current) return;
  void loadTakeoverTaxFacts(current.takeover.id);
}

async function loadTakeoverTaxFacts(targetTakeoverId: string) {
  const sequence = ++taxFactsLoadSequence;
  taxFactsLoading.value = true;
  taxFactsError.value = "";
  try {
    const payload = await fetchSimpleTakeoverTaxFactRevisions(targetTakeoverId);
    if (sequence !== taxFactsLoadSequence) return;
    taxFactCurrent.value = payload.current ?? null;
    taxFactRevisions.value = Array.isArray(payload.revisions) ? payload.revisions : [];
  } catch (failure) {
    if (sequence !== taxFactsLoadSequence) return;
    taxFactsError.value = formatUnknownApiError(failure, "暂未能读取税务修订记录，当前展示归档时保存的税务口径。");
  } finally {
    if (sequence === taxFactsLoadSequence) {
      taxFactsLoading.value = false;
    }
  }
}
const savedTakeoverSignature = ref("");
const currentTakeoverSignature = computed(() =>
  JSON.stringify({
    projectId: projectId.value,
    form: form.value,
    notionBill: notionBill.value,
    historicalSettledYuan: historicalSettledYuan.value,
    historicalSettledYuanText: historicalSettledYuanText.value,
    historicalPaidYuan: historicalPaidYuan.value,
    historicalPaidYuanText: historicalPaidYuanText.value,
    pendingScanCount: pendingScans.value.length
  })
);
const takeoverLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      mode.value === "editor" &&
      !detailLoading.value &&
      Boolean(savedTakeoverSignature.value) &&
      currentTakeoverSignature.value !== savedTakeoverSignature.value
  ),
  discardChanges: () => {
    savedTakeoverSignature.value = currentTakeoverSignature.value;
  },
  message: "当前历史合同接管表单有未保存的修改，离开后将丢失未保存的内容，确定要离开吗？"
});

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyTakeoverContinuousApprovalCompleted(action: string, targetId?: string) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType: "contract_takeover",
      businessId: targetId || takeoverId.value,
      routeFullPath: route.fullPath
    },
    { userId: auth.user?.id }
  );
}

async function checkTakeoverStolenError(failure: unknown, fallbackMessage: string, action: string) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(failure, fallbackMessage)
    };
  }
  return store.handleActionErrorAndCheckStolen(failure, {
    action,
    businessType: "contract_takeover",
    businessId: takeoverId.value,
    routeFullPath: route.fullPath
  });
}

function clearTakeoverDialogState() {
  submitConfirmVisible.value = false;
  submitConfirmError.value = "";
  financeConfirmVisible.value = false;
  financeConfirmError.value = "";
  financeRejectVisible.value = false;
  financeRejectError.value = "";
  approveConfirmVisible.value = false;
  approveConfirmError.value = "";
  rejectDialogVisible.value = false;
  rejectDialogError.value = "";
  cashierSubmitVisible.value = false;
  cashierSubmitError.value = "";
  cashierRejectVisible.value = false;
  cashierRejectError.value = "";
}
watch(
  [mode, detailLoading, savedAt, takeoverId],
  ([nextMode, isDetailLoading]) => {
    if (nextMode === "editor" && !isDetailLoading) {
      savedTakeoverSignature.value = currentTakeoverSignature.value;
      takeoverLeaveGuard.resetSubmitted();
    } else if (nextMode === "list") {
      savedTakeoverSignature.value = "";
    }
  },
  { flush: "post" }
);

const submitConfirmVisible = ref(false);
const submitConfirmError = ref("");
const financeConfirmVisible = ref(false);
const financeConfirmError = ref("");
const financeRejectVisible = ref(false);
const financeRejectError = ref("");
const approveConfirmVisible = ref(false);
const approveConfirmError = ref("");
const rejectDialogVisible = ref(false);
const cashierSubmitVisible = ref(false);
const cashierSubmitError = ref("");
const cashierRejectVisible = ref(false);
const cashierRejectError = ref("");
const financeRejectTarget = ref<SimpleTakeoverReturnTarget>("cashier");
const contractRejectTarget = ref<SimpleTakeoverReturnTarget>("applicant");
const rejectDialogError = ref("");
const abandonDialogVisible = ref(false);
const abandonDialogError = ref("");
watch(submitConfirmVisible, (visible) => { if (visible) submitConfirmError.value = ""; });
watch(cashierSubmitVisible, (visible) => { if (visible) cashierSubmitError.value = ""; });
watch(cashierRejectVisible, (visible) => { if (visible) cashierRejectError.value = ""; });
watch(financeConfirmVisible, (visible) => { if (visible) financeConfirmError.value = ""; });
watch(financeRejectVisible, (visible) => { if (visible) { financeRejectError.value = ""; financeRejectTarget.value = "cashier"; } });
watch(approveConfirmVisible, (visible) => { if (visible) approveConfirmError.value = ""; });
watch(rejectDialogVisible, (visible) => { if (visible) { rejectDialogError.value = ""; contractRejectTarget.value = "applicant"; } });
watch(abandonDialogVisible, (visible) => { if (visible) abandonDialogError.value = ""; });
const abandonDialogTargetId = ref("");
const abandonDialogAction = ref<"delete_pristine_draft" | "abandon_application">("abandon_application");
const abandonDialogOrigin = ref<"list" | "editor">("editor");
const pendingImportFile = ref<File>();

const steps = [
  { value: 1, label: "录入历史合同信息与已签扫描件" },
  { value: 2, label: "财务核对期初与主管归档" }
];

const quickViewTabs = [
  { label: "进行中与已归档", value: "" },
  { label: "草稿", value: "draft" },
  { label: "待出纳填期初", value: "pending_cashier" },
  { label: "待财务复核", value: "pending_finance_review" },
  { label: "待主管复核", value: "pending_review" },
  { label: "已退回修改", value: "returned" },
  { label: "已归档生效", value: "confirmed" },
  { label: "已结束", value: "ended" }
] as const;

const TAKEOVER_DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

type TakeoverTableRow = SimpleTakeoverListItem & Record<string, unknown>;

const listColumns: JgLedgerColumnDefinition<TakeoverTableRow>[] = [
  { key: "contractNo", label: "合同编号", required: true, defaultWidth: 176, minWidth: 150, cellRole: "code", sortable: true },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "projectName", label: "所属项目", defaultWidth: 200, minWidth: 180, cellRole: "full-name", sortable: true },
  { key: "contractRelationship", label: "合同分类", defaultWidth: 100, minWidth: 92, cellRole: "short" },
  { key: "contractTypeKey", label: "合同类型", defaultWidth: 196, minWidth: 168, cellRole: "short" },
  { key: "partyAName", label: "甲方单位", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "counterparty", label: "乙方单位", defaultWidth: 180, minWidth: 150, cellRole: "full-name" },
  { key: "amountYuan", label: "合同金额（含税）", defaultWidth: 156, minWidth: 145, align: "right", cellRole: "money", sortable: true },
  { key: "opening", label: "接管前已结 / 已付（已收）", defaultWidth: 240, minWidth: 210, align: "right", cellRole: "full-name" },
  { key: "signedScanCount", label: "扫描件", defaultVisible: false, defaultWidth: 84, minWidth: 76, align: "center", cellRole: "short" },
  { key: "createdByName", label: "录入人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "takeoverStatus", label: "状态", defaultWidth: 136, minWidth: 120, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultWidth: 176, minWidth: 148, cellRole: "short" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "updatedAt", label: "更新时间", defaultVisible: false, defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 220, minWidth: 200, cellRole: "actions", resizable: false }
];

function hasTakeoverPendingHandler(row: SimpleTakeoverListItem): boolean {
  return Boolean(
    hasUpcomingApprovalTurn(row) ||
      (row.currentHandlerNames ?? []).some((name) => Boolean(name && name.trim())) ||
      row.currentHandlerSubtitle?.trim()
  );
}

const takeoverTablePrefs = useTablePreferences<TakeoverTableRow>({
  pageId: "contract-takeover-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: listColumns,
  newlyAddedDefaultKeys: ["currentHandler"],
  defaultSort: TAKEOVER_DEFAULT_SORT
});

const lastTakeoverSort = ref<PersonalTableSort | null>(
  takeoverTablePrefs.sort.value ? { ...takeoverTablePrefs.sort.value } : { ...TAKEOVER_DEFAULT_SORT }
);

function syncLastTakeoverSort() {
  lastTakeoverSort.value = takeoverTablePrefs.sort.value
    ? { ...takeoverTablePrefs.sort.value }
    : { ...TAKEOVER_DEFAULT_SORT };
}

watch(takeoverTablePrefs.storageKey, syncLastTakeoverSort);

function handleTakeoverSortChange() {
  const resolved = resolveNextDefaultDescTableSort(
    takeoverTablePrefs.sort.value,
    lastTakeoverSort.value,
    TAKEOVER_DEFAULT_SORT
  );
  lastTakeoverSort.value = { ...resolved };
  if (
    takeoverTablePrefs.sort.value?.key !== resolved.key ||
    takeoverTablePrefs.sort.value?.direction !== resolved.direction
  ) {
    takeoverTablePrefs.setSort(resolved);
  }
}

function takeoverCodeRoute(row: SimpleTakeoverListItem) {
  if (row.takeoverStatus === "confirmed" && row.contractId) {
    return { path: `/合同管理/${encodeURIComponent(row.contractId)}` };
  }
  return {
    path: "/历史合同接管",
    query: { projectId: row.projectId, takeoverId: row.takeoverId }
  };
}

function parseTakeoverTimeMs(value?: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

const sortedRecords = computed<TakeoverTableRow[]>(() => {
  const activeSort = takeoverTablePrefs.sort.value ?? TAKEOVER_DEFAULT_SORT;
  const dir = activeSort.direction === "asc" ? 1 : -1;
  return [...(records.value as TakeoverTableRow[])].sort((left, right) => {
    let cmp = 0;
    if (activeSort.key === "contractNo") {
      cmp = (left.contractNo ?? "").localeCompare(right.contractNo ?? "", "zh-CN") * dir;
    } else if (activeSort.key === "projectName") {
      cmp = (left.projectName ?? "").localeCompare(right.projectName ?? "", "zh-CN") * dir;
    } else if (activeSort.key === "amountYuan") {
      const l = left.amountNature === "uncapped" || left.amountYuan === null ? null : left.amountYuan;
      const r = right.amountNature === "uncapped" || right.amountYuan === null ? null : right.amountYuan;
      if (l === null && r === null) cmp = 0;
      else if (l === null) cmp = 1;
      else if (r === null) cmp = -1;
      else cmp = (l - r) * dir;
    } else if (activeSort.key === "updatedAt") {
      cmp = (parseTakeoverTimeMs(left.updatedAt) - parseTakeoverTimeMs(right.updatedAt)) * dir;
    } else {
      cmp = (parseTakeoverTimeMs(left.createdAt) - parseTakeoverTimeMs(right.createdAt)) * dir;
    }
    if (cmp !== 0) return cmp;
    return right.takeoverId.localeCompare(left.takeoverId, "zh-CN");
  });
});

const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai" });

const busy = computed(() => Boolean(operation.value) || detailLoading.value);
const canCreate = computed(() => canPerform("contract.create", auth.user?.roleKeys ?? []));
const currentStatus = computed<SimpleTakeoverStatus>(() => snapshot.value?.takeover.takeoverStatus ?? "draft");
const editable = computed(() => (snapshot.value ? snapshot.value.canEdit : canCreate.value));
const canCashierFill = computed(() => Boolean(snapshot.value?.canCashierFill));
const canFinanceReview = computed(() => Boolean(snapshot.value?.canFinanceReview));
const canContractReview = computed(() => Boolean(snapshot.value?.canContractReview ?? snapshot.value?.canReview));
const canReview = canContractReview;
const isDirectPaymentContractType = computed(() => isDirectPaymentContract(form.value.contractTypeKey));
const isUpwardContract = computed(() => form.value.contractRelationship === "upward");
const historicalSettledParsed = computed<ParsedOpeningYuanResult>(() =>
  isDirectPaymentContractType.value
    ? { valid: true, empty: false, yuanNumber: 0, normalizedYuanText: "0" }
    : parseOptionalNonNegativeOpeningYuan(historicalSettledYuanText.value, "接管前历史已结算金额")
);
const historicalPaidParsed = computed<ParsedOpeningYuanResult>(() =>
  parseOptionalNonNegativeOpeningYuan(
    historicalPaidYuanText.value,
    isUpwardContract.value ? "接管前历史已收金额" : "接管前历史已付金额"
  )
);
const historicalInvoicedParsed = computed<ParsedOpeningYuanResult>(() =>
  isUpwardContract.value
    ? { valid: true, empty: true, yuanNumber: 0, normalizedYuanText: "" }
    : parseOptionalNonNegativeOpeningYuan(historicalInvoicedYuanText.value, "期初已收票金额")
);
const projectContractingMode = ref<ProjectContractingMode>("unconfigured");
const isSelfOperatedProject = computed(() => projectContractingMode.value === "self_operated");
const hasContractType = computed(() => Boolean(form.value.contractTypeKey.trim()));
const canSave = computed(() => Boolean(projectId.value && form.value.contractName.trim() && hasContractType.value));
const hasCore = computed(() => Boolean(
  projectId.value &&
  hasContractType.value &&
  form.value.contractName.trim() &&
  form.value.partyA.name.trim() &&
  form.value.partyB.name.trim() &&
  (form.value.amountNature === "uncapped" || Math.round((form.value.amountYuan ?? 0) * 100) > 0)
));
const hasScans = computed(() => signedScans.value.length > 0 || pendingScans.value.length > 0);
const canSubmitReview = computed(() =>
  editable.value &&
  hasCore.value &&
  signedScans.value.length > 0 &&
  pendingScans.value.length === 0 &&
  historicalSettledParsed.value.valid
);
const projectName = computed(() =>
  snapshot.value?.takeover.projectName ||
  projects.value.find(item => item.value === projectId.value)?.label ||
  "—"
);
const checks = computed(() => [
  { label: "核心信息完整（项目、合同类型、合同名称、甲乙方单位、合同金额或无固定总价）", ready: hasCore.value },
  { label: `已签合同扫描件已上传（当前 ${signedScans.value.length} 份，需 1~20 份）`, ready: hasScans.value && pendingScans.value.length === 0 },
  {
    label: historicalSettledParsed.value.valid
      ? `接管前历史期初金额（已结 ${formatCurrency(historicalSettledParsed.value.yuanNumber)} / ${isUpwardContract.value ? "已收" : "已付"} ${historicalPaidParsed.value.valid ? formatCurrency(historicalPaidParsed.value.yuanNumber) : "待修正"}，合同员可不填，由财务填写或核对确认）`
      : `接管前历史期初金额（${historicalSettledParsed.value.error}，请返回第 1 步修正）`,
    ready: historicalSettledParsed.value.valid
  }
]);

function formatMoney(value: number) {
  return formatNotionBillMoney(value);
}

function formatCurrency(value: number) {
  if (!Number.isFinite(value)) return "—";
  return formatYuanDisplay(value.toFixed(4), { mode: "summary" });
}

function statusText(status: SimpleTakeoverStatus | string) {
  const map: Record<string, string> = {
    draft: "草稿",
    pending_cashier: "待出纳填期初已付",
    pending_finance_review: "待财务主管复核",
    pending_finance: "待财务核对",
    pending_review: "待主管复核并归档",
    needs_supplement: "已退回修改",
    returned: "已退回修改",
    confirmed: "已归档生效",
    voided: "已作废",
    abandoned: "已放弃"
  };
  return map[status] ?? formatLedgerStatusToken(status, "处理中");
}

function statusTheme(status: SimpleTakeoverStatus | string) {
  if (status === "confirmed") return "success";
  if (status === "pending_cashier" || status === "pending_finance_review" || status === "pending_finance" || status === "pending_review") return "primary";
  if (status === "returned" || status === "needs_supplement") return "warning";
  if (status === "voided") return "danger";
  return "default";
}

function mapTakeoverRelationship(
  relationship: string | null | undefined
): ContractPickerRelationship {
  if (relationship === "upward") return "upward";
  if (relationship === "affiliate") return "outside";
  return "inside";
}

function takeoverTypeBadges(
  key: string | null | undefined,
  relationship: string | null | undefined
) {
  return resolveContractTypeDisplayBadges(key, {
    relationship: mapTakeoverRelationship(relationship)
  });
}

const currentTakeoverTypeBadges = computed(() =>
  takeoverTypeBadges(form.value.contractTypeKey, form.value.contractRelationship)
);

function relationshipShortLabel(relationship: string | null | undefined) {
  if (relationship === "upward") return "对上合同";
  if (relationship === "affiliate") return "表外合同";
  return "表内合同";
}

function relationshipFullLabel(relationship: string | null | undefined) {
  if (relationship === "upward") return "对上合同（施工企业 ↔ 我方）";
  if (relationship === "affiliate") return "表外合同（施工企业 ↔ 下游）";
  return "表内合同（我方 ↔ 下游）";
}

function relationshipTheme(relationship: string | null | undefined) {
  if (relationship === "upward") return "warning";
  if (relationship === "affiliate") return "primary";
  return "default";
}

function applySnapshot(next: SimpleTakeoverSnapshot) {
  snapshot.value = next;
  takeoverId.value = next.takeover.id;
  projectId.value = next.takeover.projectId;
  const rel = next.form.contractRelationship === "upward"
    ? "upward"
    : next.form.contractRelationship === "affiliate"
      ? "outside"
      : "inside";
  const normalizedType = normalizeContractTypeKey(next.form.contractTypeKey, { relationship: rel }) ?? "other";
  form.value = {
    ...next.form,
    contractTypeKey: normalizedType,
    partyA: { ...next.form.partyA },
    partyB: { ...next.form.partyB }
  };
  notionBill.value = next.notionBill;
  signedScans.value = next.signedScans;
  historicalSettledYuan.value = next.takeover.historicalSettledYuan;
  historicalSettledYuanText.value = numberToEditableYuanText(next.takeover.historicalSettledYuan);
  historicalPaidYuan.value = next.takeover.historicalPaidYuan;
  historicalPaidYuanText.value = numberToEditableYuanText(next.takeover.historicalPaidYuan);
  const openingInvoicedYuan =
    (next.takeover as { historicalInvoicedYuan?: number }).historicalInvoicedYuan ?? 0;
  historicalInvoicedYuan.value = openingInvoicedYuan;
  historicalInvoicedYuanText.value =
    openingInvoicedYuan > 0 ? openingInvoicedYuan.toFixed(2) : "";
  cashierNote.value = next.takeover.cashierNote ?? "";
  financeReviewNote.value = next.takeover.financeReviewNote ?? "";
  savedAt.value = next.takeover.updatedAt;
}

async function loadProjects() {
  try {
    const items = await listSimpleContractProjects();
    projects.value = items.map(item => ({ label: item.name, value: item.id }));
    if (!projectId.value && projects.value.length === 1) {
      projectId.value = projects.value[0].value;
    }
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "读取项目列表失败");
  }
}

async function loadList() {
  listLoading.value = true;
  error.value = "";
  try {
    records.value = await listSimpleTakeovers({
      projectId: filterProjectId.value || undefined,
      status: filterStatus.value || undefined
    });
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "读取历史合同接管列表失败");
  } finally {
    listLoading.value = false;
  }
}

function switchQuickView(nextStatus: string) {
  filterStatus.value = nextStatus;
  void loadList();
}

function applyDefaultPartyAFromProfile(relationship: SimpleContractForm["contractRelationship"]) {
  if (relationship === "affiliate" || relationship === "upward") {
    const enterprise = projectConstructionEnterprise.value;
    form.value.partyA = enterprise
      ? {
          name: enterprise.name,
          companyId: enterprise.companyId,
          ...(enterprise.creditCode ? { unifiedSocialCreditCode: enterprise.creditCode } : {})
        }
      : { name: "" };
    if (relationship === "upward") {
      const preferred = partyAOptions.value[0];
      form.value.partyB = preferred
        ? {
            name: preferred.name,
            companyId: preferred.companyId,
            ...(preferred.creditCode ? { unifiedSocialCreditCode: preferred.creditCode } : {})
          }
        : { name: "" };
    }
    return;
  }
  const preferred = partyAOptions.value[0];
  form.value.partyA = preferred
    ? {
        name: preferred.name,
        companyId: preferred.companyId,
        ...(preferred.creditCode ? { unifiedSocialCreditCode: preferred.creditCode } : {})
      }
    : { name: "" };
}

async function loadProjectPartyAProfile(targetProjectId: string, resetPartyA: boolean) {
  const sequence = ++profileLoadSequence;
  if (!targetProjectId) {
    partyAOptions.value = [];
    projectConstructionEnterprise.value = null;
    projectContractingMode.value = "unconfigured";
    if (resetPartyA) {
      form.value.partyA = { name: "" };
      if (form.value.contractRelationship === "upward") form.value.partyB = { name: "" };
    }
    return;
  }
  try {
    const [takeoverParties, operatingProfile] = await Promise.all([
      fetchSimpleTakeoverProjectParties(targetProjectId).catch(() => null),
      fetchProjectOperatingProfile(targetProjectId).catch(() => null)
    ]);
    const profile = takeoverParties ?? operatingProfile;
    if (!profile) {
      throw new Error("无法读取项目签约主体");
    }
    if (sequence !== profileLoadSequence || projectId.value !== targetProjectId) return;
    const nextMode = resolveProjectContractingMode(operatingProfile);
    projectContractingMode.value = nextMode;
    const activeCompanies = profile.participatingCompanies
      .filter(row => row.status === "active" || row.status === "scheduled_inactive")
      .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom))
      .map(row => ({
        companyId: row.companyEntityId,
        name: row.companyName,
        creditCode: row.companyCreditCode
      }));
    partyAOptions.value = activeCompanies;
    projectConstructionEnterprise.value = profile.constructionEnterprise
      ? {
          companyId: profile.constructionEnterprise.businessPartyId,
          name: profile.constructionEnterprise.name,
          creditCode: profile.constructionEnterprise.creditCode
        }
      : null;
    const coercedToInLedger =
      nextMode === "self_operated" &&
      editable.value &&
      form.value.contractRelationship !== "in_ledger";
    if (coercedToInLedger) {
      const wasUpward = form.value.contractRelationship === "upward";
      form.value.contractRelationship = "in_ledger";
      if (wasUpward) form.value.partyB = { name: "" };
    }
    if (
      coercedToInLedger ||
      resetPartyA ||
      (editable.value && (!form.value.partyA.name.trim() || (form.value.contractRelationship === "upward" && !form.value.partyB.name.trim())))
    ) {
      applyDefaultPartyAFromProfile(form.value.contractRelationship);
    }
  } catch {
    if (sequence !== profileLoadSequence || projectId.value !== targetProjectId) return;
    partyAOptions.value = [];
    projectConstructionEnterprise.value = null;
    projectContractingMode.value = "unconfigured";
  }
}

function parseRouteRelationship(raw: unknown): SimpleContractForm["contractRelationship"] | undefined {
  if (raw === "in_ledger" || raw === "inside") return "in_ledger";
  if (raw === "affiliate" || raw === "outside") return "affiliate";
  if (raw === "upward") return "upward";
  return undefined;
}

function startCreate(initialRelationship?: SimpleContractForm["contractRelationship"]) {
  error.value = "";
  snapshot.value = null;
  takeoverId.value = "";
  projectId.value = filterProjectId.value || (projects.value.length === 1 ? projects.value[0].value : "");
  form.value = emptyTakeoverForm();
  contractTypeResetKey.value += 1;
  if (initialRelationship === "in_ledger" || initialRelationship === "affiliate" || initialRelationship === "upward") {
    form.value.contractRelationship = initialRelationship;
  }
  notionBill.value = emptyNotionBill();
  signedScans.value = [];
  pendingScans.value = [];
  historicalSettledYuan.value = 0;
  historicalSettledYuanText.value = "0";
  historicalPaidYuan.value = 0;
  historicalPaidYuanText.value = "0";
  historicalInvoicedYuan.value = 0;
  historicalInvoicedYuanText.value = "";
  savedAt.value = "";
  step.value = 1;
  mode.value = "editor";
  void loadProjectPartyAProfile(projectId.value, true);
}

async function openRecord(id: string) {
  const sequence = ++openRecordSequence;
  mode.value = "editor";
  detailLoading.value = true;
  error.value = "";
  try {
    const data = await fetchSimpleTakeover(id);
    if (sequence !== openRecordSequence) return;
    applySnapshot(data);
    pendingScans.value = [];
    step.value =
      data.canCashierFill ||
      data.canFinanceReview ||
      data.canContractReview ||
      data.canReview ||
      data.takeover.takeoverStatus === "confirmed"
        ? 2
        : 1;
    void loadProjectPartyAProfile(data.takeover.projectId, false);
    taxFactCurrent.value = null;
    taxFactRevisions.value = [];
    taxFactsError.value = "";
    if (data.takeover.takeoverStatus === "confirmed") {
      void loadTakeoverTaxFacts(data.takeover.id);
    }
  } catch (failure) {
    if (sequence !== openRecordSequence) return;
    error.value = formatUnknownApiError(failure, "读取历史合同接管详情失败");
  } finally {
    if (sequence === openRecordSequence) detailLoading.value = false;
  }
}

async function refreshConfirmedSnapshot() {
  if (!takeoverId.value) return;
  try {
    const data = await fetchSimpleTakeover(takeoverId.value);
    if (data.takeover.id === takeoverId.value) {
      applySnapshot(data);
      if (data.takeover.takeoverStatus === "confirmed") {
        void loadTakeoverTaxFacts(data.takeover.id);
      }
    }
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "刷新历史合同接管详情失败");
  }
}

async function backToList() {
  openRecordSequence++;
  mode.value = "list";
  error.value = "";
  clearTakeoverDialogState();
  if (route.query.takeoverId) {
    const nextQuery = { ...route.query };
    delete nextQuery.takeoverId;
    await router.replace({ path: route.path, query: nextQuery });
  }
  await loadList();
}

function handleScopeChange(nextProjectId: string, nextRelationship: SimpleContractForm["contractRelationship"]) {
  const previousRelationship = form.value.contractRelationship;
  const effectiveRelationship =
    nextProjectId === projectId.value && isSelfOperatedProject.value
      ? "in_ledger"
      : nextRelationship;
  const scopeChanged = nextProjectId !== projectId.value || effectiveRelationship !== previousRelationship;
  projectId.value = nextProjectId;
  form.value.contractRelationship = effectiveRelationship;
  if (scopeChanged) {
    if (effectiveRelationship === "upward" && isDirectPaymentContract(form.value.contractTypeKey)) {
      form.value.contractTypeKey = "other";
    }
    form.value.partyA = { name: "" };
    if (effectiveRelationship === "upward" || previousRelationship === "upward") {
      form.value.partyB = { name: "" };
    }
    void loadProjectPartyAProfile(nextProjectId, true);
  }
}

watch(notionBill, bill => {
  if (!editable.value) return;
  if (form.value.amountNature !== "uncapped" && bill.rows.some(hasBillPrice)) {
    form.value.amountYuan = bill.totalAmountInclTaxYuan;
  }
  const rates = notionBillTaxRates(bill);
  if (rates.length === 1) {
    form.value.taxRatePercent = String(rates[0]);
  }
}, { flush: "sync" });

watch(() => form.value.contractTypeKey, nextType => {
  if (!editable.value) return;
  if (isDirectPaymentContract(nextType)) {
    historicalSettledYuan.value = 0;
    historicalSettledYuanText.value = "0";
  }
});

watch(() => route.query.takeoverId, rawNext => {
  const nextId = typeof rawNext === "string" ? rawNext.trim() : "";
  if (nextId) {
    if (mode.value !== "editor" || takeoverId.value !== nextId) {
      clearTakeoverDialogState();
      void openRecord(nextId);
    }
  } else if (mode.value === "editor" && takeoverId.value) {
    clearTakeoverDialogState();
    mode.value = "list";
    void loadList();
  }
});

async function ensureSavedDraft(): Promise<string | null> {
  if (!hasContractType.value) {
    error.value = "请先选择合同类型；若已选「其他合同」，请明确下方结算与付款方式";
    return null;
  }
  if (!canSave.value) {
    error.value = "请先选择所属项目并填写合同名称";
    return null;
  }
  if (isSelfOperatedProject.value && form.value.contractRelationship !== "in_ledger") {
    error.value = "自营总包项目仅办理表内合同，无表外/对上合同";
    return null;
  }
  if (!historicalSettledParsed.value.valid) {
    error.value = historicalSettledParsed.value.error;
    return null;
  }
  historicalSettledYuan.value = historicalSettledParsed.value.yuanNumber;
  error.value = "";
  operation.value = "save";
  try {
    const settledToSave = isDirectPaymentContractType.value ? 0 : historicalSettledYuan.value;
    const data = takeoverId.value
      ? await saveTakeoverWithCapability(takeoverId.value, {
          projectId: projectId.value,
          form: form.value,
          notionBill: notionBill.value,
          historicalSettledYuan: settledToSave,
          historicalPaidYuan: 0
        })
      : await createTakeoverWithCapability({
          projectId: projectId.value,
          form: form.value,
          notionBill: notionBill.value,
          historicalSettledYuan: settledToSave,
          historicalPaidYuan: 0
        });
    applySnapshot(data);
    return data.takeover.id;
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "保存历史合同草稿失败");
    return null;
  } finally {
    operation.value = "";
  }
}

const ALLOWED_SCAN_PATTERN = /\.(pdf|jpe?g|png|webp)$/iu;
const MAX_SCAN_FILE_BYTES = 100 * 1024 * 1024;

async function flushPendingScans(id: string) {
  if (!pendingScans.value.length) return true;
  operation.value = "upload";
  let allSucceeded = true;
  try {
    const queue = [...pendingScans.value];
    for (const item of queue) {
      try {
        const uploaded = await uploadSignedScanWithCapability(id, item.file);
        signedScans.value = uploaded.signedScans;
        pendingScans.value = pendingScans.value.filter(entry => entry.id !== item.id);
      } catch (failure) {
        pendingScans.value = pendingScans.value.filter(entry => entry.id !== item.id);
        error.value = `${item.file.name}：${formatUnknownApiError(failure, "上传已签合同扫描件失败")}`;
        allSucceeded = false;
      }
    }
    return allSucceeded;
  } finally {
    operation.value = "";
  }
}

async function saveDraft() {
  const id = await ensureSavedDraft();
  if (!id) return false;
  const uploaded = await flushPendingScans(id);
  if (uploaded) toastSuccess("历史合同草稿已保存");
  return uploaded;
}

async function advanceToStep2() {
  const ok = await saveDraft();
  if (ok) step.value = 2;
}

async function queueSignedScans(files: File[]) {
  error.value = "";
  const validFiles: File[] = [];
  const rejectedMessages: string[] = [];
  for (const file of files) {
    if (!ALLOWED_SCAN_PATTERN.test(file.name)) {
      rejectedMessages.push(`${file.name} 格式不支持（仅支持 PDF、JPG、PNG 或 WebP）`);
      continue;
    }
    if (file.size <= 0 || file.size > MAX_SCAN_FILE_BYTES) {
      rejectedMessages.push(`${file.name} 大小无效或超过 100MB 限制`);
      continue;
    }
    validFiles.push(file);
  }
  if (rejectedMessages.length) {
    error.value = rejectedMessages.join("；");
  }
  if (!validFiles.length) return;
  if (signedScans.value.length + pendingScans.value.length + validFiles.length > 20) {
    error.value = "已签合同扫描件最多可上传 20 份";
    return;
  }
  const items = validFiles.map(file => ({ id: crypto.randomUUID(), file }));
  pendingScans.value = [...pendingScans.value, ...items];
  const id = takeoverId.value || (canSave.value ? await ensureSavedDraft() : null);
  if (id) await flushPendingScans(id);
}

async function handleRemoveScan(fileId: string) {
  if (pendingScans.value.some(item => item.id === fileId)) {
    pendingScans.value = pendingScans.value.filter(item => item.id !== fileId);
    return;
  }
  if (!takeoverId.value) return;
  operation.value = "upload";
  error.value = "";
  try {
    const updated = await removeSignedScanWithCapability(takeoverId.value, fileId);
    signedScans.value = updated.signedScans;
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "删除已签合同扫描件失败");
  } finally {
    operation.value = "";
  }
}

function fetchSignedScanBlob(fileId: string) {
  if (!takeoverId.value) return Promise.reject(new Error("请先保存历史合同草稿"));
  return fetchSimpleTakeoverSignedScanBlob(takeoverId.value, fileId);
}

function requestBillImport(file: File) {
  if (notionBill.value.rows.length) {
    pendingImportFile.value = file;
  } else {
    void runBillImport(file);
  }
}

async function confirmBillImport() {
  const file = pendingImportFile.value;
  pendingImportFile.value = undefined;
  if (file) await runBillImport(file);
}

async function runBillImport(file: File) {
  const id = takeoverId.value || await ensureSavedDraft();
  if (!id) return;
  operation.value = "import";
  error.value = "";
  try {
    const result = await importTakeoverBillWithCapability(id, file);
    notionBill.value = result.notionBill;
    toastSuccess("历史合同清单已导入");
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "导入历史合同清单失败");
  } finally {
    operation.value = "";
  }
}

async function handleBillExport() {
  const id = takeoverId.value || await ensureSavedDraft();
  if (!id) return;
  operation.value = "export";
  error.value = "";
  try {
    const fileBlob = await exportTakeoverBillWithCapability(id, notionBill.value, form.value.contractName || "历史合同");
    saveBlob(fileBlob, `${form.value.contractName || "历史合同"}-合同清单.xlsx`);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "导出历史合同清单失败");
  } finally {
    operation.value = "";
  }
}

function openSubmitConfirmDialog() {
  if (!historicalSettledParsed.value.valid) {
    error.value = historicalSettledParsed.value.error;
    return;
  }
  error.value = "";
  historicalSettledYuan.value = historicalSettledParsed.value.yuanNumber;
  submitConfirmVisible.value = true;
}

async function handleSubmitReview() {
  submitConfirmError.value = "";
  const saved = await saveDraft();
  if (!saved || !takeoverId.value) {
    submitConfirmError.value = error.value || "草稿尚未保存完成，请检查必填项后重试";
    return;
  }
  operation.value = "submit";
  error.value = "";
  try {
    const updated = await submitTakeoverReviewWithCapability(takeoverId.value);
    applySnapshot(updated);
    submitConfirmVisible.value = false;
    takeoverLeaveGuard.markSubmitted();
    toastSuccess("已推送出纳填写期初已付/已收金额");
  } catch (failure) {
    submitConfirmError.value = formatUnknownApiError(failure, "推送出纳核对失败");
  } finally {
    operation.value = "";
  }
}

function openCashierSubmitDialog() {
  if (!historicalPaidParsed.value.valid) {
    error.value = historicalPaidParsed.value.error;
    return;
  }
  error.value = "";
  historicalPaidYuan.value = historicalPaidParsed.value.yuanNumber;
  cashierSubmitVisible.value = true;
}

function openCashierRejectDialog() {
  cashierRejectVisible.value = true;
}

async function handleCashierSubmit(payload: { password: string }) {
  if (!takeoverId.value) return;
  if (!historicalPaidParsed.value.valid) {
    cashierSubmitError.value = historicalPaidParsed.value.error;
    return;
  }
  historicalPaidYuan.value = historicalPaidParsed.value.yuanNumber;
  const currentId = takeoverId.value;
  operation.value = "cashier_submit";
  cashierSubmitError.value = "";
  try {
    const updated = await submitTakeoverCashierWithCapability(currentId, {
      historicalPaidYuan: historicalPaidYuan.value,
      note: cashierNote.value.trim() || undefined,
      password: payload.password,
      confirmationPassword: payload.password
    });
    applySnapshot(updated);
    cashierSubmitVisible.value = false;
    toastSuccess("期初已付金额已提交，已自动推送财务主管复核");
    await notifyTakeoverContinuousApprovalCompleted("cashier_submit", currentId);
  } catch (failure) {
    const stolenCheck = await checkTakeoverStolenError(failure, "出纳提交期初已付金额失败", "cashier_submit");
    if (stolenCheck.handledAsStolen) {
      cashierSubmitVisible.value = false;
      cashierSubmitError.value = "";
      return;
    }
    cashierSubmitError.value = stolenCheck.errorMessage;
  } finally {
    operation.value = "";
  }
}

async function handleCashierReject(payload: { reason: string }) {
  const reason = payload.reason.trim();
  if (!takeoverId.value || !reason) return;
  const currentId = takeoverId.value;
  operation.value = "cashier_reject";
  cashierRejectError.value = "";
  try {
    const updated = await rejectTakeoverCashierWithCapability(currentId, reason);
    applySnapshot(updated);
    cashierRejectVisible.value = false;
    toastSuccess("已退回合同员修改");
    await notifyTakeoverContinuousApprovalCompleted("cashier_reject", currentId);
  } catch (failure) {
    const stolenCheck = await checkTakeoverStolenError(failure, "退回合同员失败", "cashier_reject");
    if (stolenCheck.handledAsStolen) {
      cashierRejectVisible.value = false;
      cashierRejectError.value = "";
      return;
    }
    cashierRejectError.value = stolenCheck.errorMessage;
  } finally {
    operation.value = "";
  }
}

function openFinanceConfirmDialog() {
  if (!historicalInvoicedParsed.value.valid) {
    error.value = historicalInvoicedParsed.value.error;
    return;
  }
  error.value = "";
  financeConfirmVisible.value = true;
}

function openFinanceRejectDialog() {
  financeRejectVisible.value = true;
}

async function handleFinanceConfirm(payload: { reason: string; password: string }) {
  if (!takeoverId.value) return;
  const currentId = takeoverId.value;
  if (!historicalInvoicedParsed.value.valid) {
    financeConfirmError.value = historicalInvoicedParsed.value.error;
    return;
  }
  const trimmedInvoicedYuan =
    !isUpwardContract.value && !historicalInvoicedParsed.value.empty
      ? historicalInvoicedParsed.value.normalizedYuanText
      : undefined;
  operation.value = "finance_confirm";
  financeConfirmError.value = "";
  try {
    const updated = await confirmTakeoverFinanceWithCapability(currentId, {
      note: financeReviewNote.value.trim() || undefined,
      password: payload.password,
      confirmationPassword: payload.password,
      ...(payload.reason ? { selfReviewReason: payload.reason } : {}),
      ...(trimmedInvoicedYuan !== undefined ? { historicalInvoicedYuan: trimmedInvoicedYuan } : {})
    });
    applySnapshot(updated);
    financeConfirmVisible.value = false;
    toastSuccess("财务主管复核通过，已自动转合同部主管复核归档");
    await notifyTakeoverContinuousApprovalCompleted("finance_confirm", currentId);
  } catch (failure) {
    const stolenCheck = await checkTakeoverStolenError(failure, "财务主管复核确认失败", "finance_confirm");
    if (stolenCheck.handledAsStolen) {
      financeConfirmVisible.value = false;
      financeConfirmError.value = "";
      return;
    }
    financeConfirmError.value = stolenCheck.errorMessage;
  } finally {
    operation.value = "";
  }
}

async function handleFinanceReject(payload: { reason: string }) {
  const reason = payload.reason.trim();
  if (!takeoverId.value || !reason) return;
  const currentId = takeoverId.value;
  operation.value = "finance_reject";
  financeRejectError.value = "";
  const target = financeRejectTarget.value;
  try {
    const updated = await rejectTakeoverFinanceWithCapability(currentId, reason, target);
    applySnapshot(updated);
    financeRejectVisible.value = false;
    toastSuccess(target === "cashier" ? "已退回出纳重新核填期初已付/已收" : "已退回合同员修改重提");
    await notifyTakeoverContinuousApprovalCompleted("finance_reject", currentId);
  } catch (failure) {
    const stolenCheck = await checkTakeoverStolenError(failure, "退回修改失败", "finance_reject");
    if (stolenCheck.handledAsStolen) {
      financeRejectVisible.value = false;
      financeRejectError.value = "";
      return;
    }
    financeRejectError.value = stolenCheck.errorMessage;
  } finally {
    operation.value = "";
  }
}

function openRejectDialog() {
  rejectDialogVisible.value = true;
}

async function handleRejectReview(payload: { reason: string }) {
  const reason = payload.reason.trim();
  if (!takeoverId.value || !reason) return;
  const currentId = takeoverId.value;
  operation.value = "reject";
  rejectDialogError.value = "";
  const target = contractRejectTarget.value;
  try {
    const updated = await rejectTakeoverReviewWithCapability(currentId, reason, target);
    applySnapshot(updated);
    rejectDialogVisible.value = false;
    toastSuccess(target === "cashier" ? "已退回出纳重新核填期初已付/已收" : "已退回合同员修改重提");
    await notifyTakeoverContinuousApprovalCompleted("reject_review", currentId);
  } catch (failure) {
    const stolenCheck = await checkTakeoverStolenError(failure, "退回修改失败", "reject_review");
    if (stolenCheck.handledAsStolen) {
      rejectDialogVisible.value = false;
      rejectDialogError.value = "";
      return;
    }
    rejectDialogError.value = stolenCheck.errorMessage;
  } finally {
    operation.value = "";
  }
}

async function handleApproveReview(payload: { reason: string; password: string }) {
  if (!takeoverId.value) return;
  const currentId = takeoverId.value;
  operation.value = "approve";
  approveConfirmError.value = "";
  try {
    const updated = await approveTakeoverReviewWithCapability(currentId, {
      confirmationPassword: payload.password,
      ...(payload.reason ? { selfReviewReason: payload.reason } : {})
    });
    applySnapshot(updated);
    approveConfirmVisible.value = false;
    toastSuccess("复核通过，历史合同已归档生效并进入合同台账");
    await notifyTakeoverContinuousApprovalCompleted("approve_review", currentId);
  } catch (failure) {
    const stolenCheck = await checkTakeoverStolenError(failure, "复核通过失败", "approve_review");
    if (stolenCheck.handledAsStolen) {
      approveConfirmVisible.value = false;
      approveConfirmError.value = "";
      return;
    }
    approveConfirmError.value = stolenCheck.errorMessage;
  } finally {
    operation.value = "";
  }
}

function openWithdrawDialogFromList(row: SimpleTakeoverListItem) {
  withdrawTarget.value = {
    id: row.takeoverId,
    contractName: row.contractName,
    projectName: row.projectName,
    status: row.takeoverStatus,
    stage: row.withdrawStage ?? null
  };
  withdrawDialogOrigin.value = "list";
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

function openWithdrawDialogFromEditor() {
  if (!snapshot.value?.canWithdraw) return;
  withdrawTarget.value = {
    id: snapshot.value.takeover.id,
    contractName: snapshot.value.contract.name || form.value.contractName,
    projectName: snapshot.value.takeover.projectName,
    status: snapshot.value.takeover.takeoverStatus,
    stage: snapshot.value.withdrawStage ?? null
  };
  withdrawDialogOrigin.value = "editor";
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

async function handleWithdrawTakeover(reason: string) {
  const target = withdrawTarget.value;
  if (!target) return;
  operation.value = "withdraw";
  withdrawDialogError.value = "";
  try {
    const updated = await withdrawTakeoverWithCapability(target.id, reason);
    withdrawDialogVisible.value = false;
    toastSuccess("已撤回上一步提交，可继续修改后重新提交");
    if (withdrawDialogOrigin.value === "editor") {
      applySnapshot(updated);
    }
    await loadList();
  } catch (failure) {
    withdrawDialogError.value = formatUnknownApiError(failure, "撤回历史合同接管失败");
  } finally {
    operation.value = "";
  }
}

function openAbandonDialog(
  id: string,
  action: "delete_pristine_draft" | "abandon_application",
  origin: "list" | "editor"
) {
  abandonDialogTargetId.value = id;
  abandonDialogAction.value = action;
  abandonDialogOrigin.value = origin;
  abandonDialogVisible.value = true;
}

async function handleAbandonTakeover(payload: { reason: string }) {
  const id = abandonDialogTargetId.value;
  if (!id) return;
  const action = abandonDialogAction.value;
  const reason = payload.reason.trim();
  if (action === "abandon_application" && !reason) return;
  operation.value = "abandon";
  abandonDialogError.value = "";
  try {
    if (action === "delete_pristine_draft") {
      await deleteTakeoverDraftWithCapability(id);
    } else {
      await abandonTakeoverWithCapability(id, reason);
    }
    abandonDialogVisible.value = false;
    toastSuccess(
      action === "delete_pristine_draft"
        ? "历史合同接管草稿已删除"
        : "历史合同接管申请已放弃，原资料已移至「已结束」视图保留留痕"
    );
    if (abandonDialogOrigin.value === "editor") {
      await backToList();
    } else {
      await loadList();
    }
  } catch (failure) {
    abandonDialogError.value = formatUnknownApiError(
      failure,
      action === "delete_pristine_draft" ? "删除草稿失败" : "放弃历史合同接管失败"
    );
  } finally {
    operation.value = "";
  }
}

onMounted(async () => {
  await loadProjects();
  const queryProjectId = typeof route.query.projectId === "string" ? route.query.projectId.trim() : "";
  if (queryProjectId && projects.value.some(item => item.value === queryProjectId)) {
    filterProjectId.value = queryProjectId;
  }
  const queryTakeoverId = typeof route.query.takeoverId === "string" ? route.query.takeoverId.trim() : "";
  const queryRelationship = parseRouteRelationship(route.query.relationship);
  if (queryTakeoverId) {
    await openRecord(queryTakeoverId);
  } else if (queryRelationship && canCreate.value) {
    startCreate(queryRelationship);
  } else {
    await loadList();
  }
});
</script>

<style scoped>
.takeover-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-md); max-width: var(--jg-layout-detail-max-width); margin-inline: auto; min-width: 0; }
.takeover-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: var(--jg-space-md); padding: var(--jg-space-md-plus) var(--jg-space-lg);
  background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.takeover-title, .takeover-actions, .row-actions, .bottom-actions, .status-cell { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.takeover-title { flex: 1 1 280px; min-width: 0; }
.takeover-subtitle { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-body); overflow-wrap: anywhere; }
.takeover-title h1 { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-page-title); font-weight: var(--jg-font-weight-semibold); line-height: var(--jg-line-height-title); overflow-wrap: anywhere; }
@container jg-page (max-width: 960px) {
  .takeover-header { flex-direction: column; align-items: stretch; }
  .takeover-title { flex: 0 0 auto; }
  .takeover-actions { width: 100%; }
}
.filter-select { width: var(--jg-layout-form-field-min-width-wide); }
.save-time { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); font-variant-numeric: tabular-nums; }
.takeover-panel { padding: var(--jg-space-md); background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); min-width: 0; }
.takeover-view-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); margin-bottom: var(--jg-space-sm); border-bottom: 1px solid var(--jg-color-border-subtle); }
.takeover-view-tab { position: relative; height: 40px; padding-inline: var(--jg-space-sm); border-radius: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); }
.takeover-view-tab--active { color: var(--jg-color-brand); font-weight: var(--jg-font-weight-semibold); }
.takeover-view-tab--active::after { content: ""; position: absolute; left: var(--jg-space-sm); right: var(--jg-space-sm); bottom: 0; height: 2px; background: var(--jg-color-brand); }
.workbench-steps { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs);
  padding: var(--jg-space-xs); background: var(--jg-color-bg-muted); border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-panel); }
.workbench-steps :deep(.t-button) { border-radius: var(--jg-radius-control); font-weight: var(--jg-font-weight-medium); }
.step-number { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px;
  margin-inline-end: var(--jg-space-xs); border-radius: var(--jg-radius-pill); background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-mini); font-weight: var(--jg-font-weight-semibold); font-variant-numeric: tabular-nums; }
.workbench-steps :deep(.t-button--variant-base) .step-number { background: var(--jg-color-bg-brand-soft); color: var(--jg-color-brand); }
.takeover-step { display: grid; gap: var(--jg-space-md); min-width: 0; }
.takeover-step :deep(.t-card) { border-color: var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.takeover-step :deep(.t-card__header) { padding: var(--jg-space-md) var(--jg-space-lg); border-bottom: 1px solid var(--jg-color-border-subtle); }
.takeover-step :deep(.t-card__title) { font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.takeover-step :deep(.t-card__body) { padding: var(--jg-space-lg); }
.opening-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-md); }
.opening-fields label, .reject-label { display: grid; gap: var(--jg-space-xs); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.opening-locked-box { display: grid; gap: var(--jg-space-xs); padding: var(--jg-space-sm-plus) var(--jg-space-md); background: var(--jg-color-bg-muted); border: 1px dashed var(--jg-color-border); border-radius: var(--jg-radius-control); }
.opening-locked-box strong { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); }
.opening-locked-box span { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-body); }
.takeover-locked-facts { margin-bottom: var(--jg-space-md); padding: var(--jg-space-sm-plus) var(--jg-space-md); background: var(--jg-color-bg-muted); border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control); }
.takeover-return-target { display: grid; gap: var(--jg-space-xs); margin-bottom: var(--jg-space-sm); color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.opening-hint { margin: var(--jg-space-sm) 0 0; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.checklist { display: grid; gap: var(--jg-space-sm); padding: 0; margin: 0; list-style: none; }
.checklist li { display: flex; align-items: center; flex-wrap: wrap; gap: var(--jg-space-sm);
  padding: var(--jg-space-sm-plus) var(--jg-space-md); background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control); }
.summary-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-md); margin: 0; }
.summary-grid dt { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); margin-bottom: var(--jg-space-xs); }
.summary-grid dd { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-medium); }
.amount-num { font-variant-numeric: tabular-nums; }
.tax-facts-alert { margin-block: var(--jg-space-sm); }
.tax-facts-revisions { display: grid; gap: var(--jg-space-sm); margin-top: var(--jg-space-md); }
.tax-facts-revisions h4 { margin: 0; font-size: var(--jg-font-size-body); color: var(--jg-color-text-primary); }
.tax-facts-revisions ul { display: grid; gap: var(--jg-space-sm); margin: 0; padding: 0; list-style: none; }
.tax-facts-revisions li { display: grid; gap: var(--jg-space-xs); padding: var(--jg-space-sm-plus) var(--jg-space-md); background: var(--jg-color-bg-muted); border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control); }
.tax-facts-revisions p { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); overflow-wrap: anywhere; }
.tax-facts-revision-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs) var(--jg-space-sm); font-size: var(--jg-font-size-body); color: var(--jg-color-text-primary); }
.finance-badge { margin-inline-start: var(--jg-space-xs); color: var(--jg-color-success); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-regular); }
.bottom-actions { justify-content: flex-end; padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
@media (max-width: 767px) {
  .opening-fields, .summary-grid { grid-template-columns: minmax(0, 1fr); }
  .takeover-header { flex-direction: column; align-items: stretch; padding: var(--jg-space-sm); }
  .takeover-title { flex: 0 0 auto; }
  .takeover-actions { width: 100%; }
  .takeover-step :deep(.t-card__header) { flex-wrap: wrap; align-items: flex-start; gap: var(--jg-space-sm); padding: var(--jg-space-md); }
  .takeover-step :deep(.t-card__header-wrapper) { flex: 1 1 100%; min-width: 0; }
  .takeover-step :deep(.t-card__title) { margin-right: 0; word-break: normal; overflow-wrap: anywhere; }
  .takeover-step :deep(.t-card__actions) { width: 100%; }
  .filter-select { width: 100%; }
  .takeover-mobile-list { display: grid; gap: var(--jg-space-md); }
  .takeover-mobile-status { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
  .takeover-mobile-card { display: grid; gap: var(--jg-space-sm); min-width: 0; padding: var(--jg-space-md); background: var(--jg-color-bg-surface); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
  .takeover-mobile-card__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--jg-space-xs) var(--jg-space-sm); }
  .takeover-mobile-card__title-group { display: grid; gap: var(--jg-space-xs); min-width: 0; flex: 1 1 180px; }
  .takeover-mobile-card__title-group h3 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); overflow-wrap: anywhere; }
  .takeover-mobile-card__tags { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--jg-space-xs); }
  .takeover-mobile-card__amount { font-size: var(--jg-font-size-summary-value); font-weight: var(--jg-font-weight-bold); color: var(--jg-color-brand); line-height: var(--jg-line-height-tight); }
  .takeover-mobile-card__chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs); }
  .takeover-mobile-card__meta { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
  .takeover-mobile-card__facts { display: grid; gap: var(--jg-space-xs); margin: 0; }
  .takeover-mobile-card__facts > div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: var(--jg-space-sm); font-size: var(--jg-font-size-meta); }
  .takeover-mobile-card__facts dt { color: var(--jg-color-text-tertiary); }
  .takeover-mobile-card__facts dd { margin: 0; color: var(--jg-color-text-primary); overflow-wrap: anywhere; }
  .takeover-mobile-card__actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--jg-space-sm); padding-top: var(--jg-space-xs); border-top: 1px solid var(--jg-color-border-subtle); }
}
</style>
