<template>
  <section
    class="takeover-page jg-responsive-workspace"
    :class="{ 'takeover-page--editing': showCreateForm }"
    data-jg-scroll-owner="child"
  >
    <div class="page-head">
      <div>
        <h1>历史合同接管</h1>
      </div>
      <t-space v-if="!showCreateForm" break-line>
        <t-button
          v-if="canExportTakeovers"
          variant="outline"
          size="small"
          :loading="ledgerExporting"
          :disabled="!selectedProjectId"
          @click="exportTakeoverLedger"
        >
          导出接管台账
        </t-button>
        <t-button
          v-if="canManageTakeovers && entryRelationship === 'inside'"
          variant="outline"
          size="small"
          @click="showPrecheckPanel = !showPrecheckPanel"
        >
          导入预检
        </t-button>
        <t-button
          v-if="canManageTakeovers"
          theme="primary"
          size="small"
          @click="startCreate"
        >
          新增接管合同
        </t-button>
      </t-space>
    </div>

    <nav
      v-if="showCreateForm"
      class="takeover-view-nav"
      aria-label="历史合同接管工作区"
    >
      <t-button
        variant="text"
        :aria-pressed="takeoverView === 'form'"
        @click="takeoverView = 'form'"
      >
        填写信息
      </t-button>
      <t-button
        variant="text"
        :aria-pressed="takeoverView === 'progress'"
        :disabled="creating"
        @click="takeoverView = 'progress'"
      >
        办理进度
      </t-button>
    </nav>
    <div
      v-if="message"
      :class="['list-message', messageTone]"
      :role="messageTone === 'danger' ? 'alert' : 'status'"
    >
      {{ message }}
    </div>

    <template v-if="!showCreateForm || takeoverView === 'progress'">
    <section class="jg-ledger-card takeover-control-card">
      <div class="jg-ledger-card__tabs takeover-control-card__head">
        <div
          class="jg-ledger-card__tab-list"
          role="group"
          aria-label="接管视图"
        >
          <t-button
            variant="text"
            :aria-pressed="takeoverMainTab === 'ledger'"
            @click="takeoverMainTab = 'ledger'"
          >
            接管台账 {{ takeovers.length }}
          </t-button>
          <t-button
            v-if="canManageTakeovers"
            variant="text"
            :aria-pressed="takeoverMainTab === 'batches'"
            @click="takeoverMainTab = 'batches'"
          >
            导入批次 {{ importBatches.length }}
          </t-button>
        </div>
        <div class="takeover-metrics-inline">
          <span
            v-for="item in summaryValues"
            :key="item.label"
            class="takeover-metric-chip"
          >
            <span>{{ item.label }}</span>
            <strong :class="`tone-${item.tone}`">{{ item.value }}</strong>
          </span>
        </div>
      </div>

      <div class="jg-ledger-card__toolbar takeover-control-card__toolbar">
        <label class="project-picker">
          <span class="sr-only">项目</span>
          <select
            v-model="selectedProjectId"
            aria-label="项目"
            :disabled="loadingProjects || projects.length === 0"
            @change="changeProject"
          >
            <option
              v-for="project in projects"
              :key="project.id"
              :value="project.id"
            >
              {{ project.code }} · {{ project.name }}
            </option>
          </select>
        </label>
        <ContractEntryChoice
          v-if="canManageTakeovers && !editingTakeoverId"
          v-model="entryRelationship"
          class="takeover-entry-inline"
          :project-id="selectedProjectId"
          mode="takeover"
        />
      </div>

      <div class="takeover-stepper">
        <strong class="takeover-stepper__label">接管进度概览（只读）</strong>
        <ol class="takeover-stepper__list">
          <li
            v-for="(step, idx) in takeoverWorkbenchStepsView"
            :key="step.label"
            class="takeover-stepper__item"
            @click="onClickTakeoverStep(idx)"
          >
            <span :class="['flow-dot', `dot-${step.tone}`]" />
            <span class="takeover-stepper__name">{{ idx + 1 }}. {{ step.label }}</span>
            <span class="takeover-stepper__status">{{ step.status }}</span>
          </li>
        </ol>
        <span class="takeover-stepper__current">
          {{ selectedRow ? `${selectedRow.contractNo} · ${selectedRow.takeoverStatusLabel}` : "选择合同后查看进度" }}
        </span>
      </div>
    </section>

    <t-card
      v-if="canManageTakeovers && showPrecheckPanel && entryRelationship === 'inside'"
      id="takeover-step-precheck"
      class="panel import-panel jg-table-region jg-table-region--wide"
      :bordered="true"
    >
      <div class="operation-section-title">
        <span>导入预检</span>
        <small>可使用系统 Excel 模板或直接粘贴少量台账；先定位错误行和风险说明，再生成接管草稿。</small>
      </div>
      <div class="form-section">
        <div class="form-grid">
          <label>
            <span>接管截止日</span>
            <input
              v-model="importBatchForm.takeoverCutoffDate"
              type="date"
            >
          </label>
          <label>
            <span>接管责任人</span>
            <t-select
              v-model="importBatchForm.responsibleUserId"
              :options="responsibleUserOptions"
              filterable
              placeholder="选择负责复核跟进的人员"
            />
          </label>
          <label>
            <span>批次复核意见</span>
            <t-input
              v-model="importBatchForm.reviewComment"
              placeholder="说明本批次已核对范围"
            />
          </label>
          <label>
            <span>批次验收结论</span>
            <t-input
              v-model="importBatchForm.acceptanceConclusion"
              placeholder="说明生成草稿后的验收口径"
            />
          </label>
        </div>
        <div class="excel-import-section">
          <div>
            <strong>Excel 批量导入</strong>
            <p>适合合同较多或需要同时补录历史计价清单的场景，文件仅支持系统模板 XLSX，最大 10 MB。</p>
          </div>
          <div class="excel-import-actions">
            <t-button
              variant="outline"
              :loading="templateDownloading"
              @click="downloadImportTemplate"
            >
              下载系统模板
            </t-button>
            <t-upload
              v-model="excelImportFiles"
              theme="file-input"
              :auto-upload="false"
              :max="1"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              :disabled="excelPreviewing || excelApplying"
              placeholder="选择已填写的 Excel"
              @change="handleExcelImportFileChange"
            />
            <t-button
              theme="primary"
              variant="outline"
              :loading="excelPreviewing"
              :disabled="!selectedExcelImportFile"
              @click="previewExcelImport"
            >
              上传并预检
            </t-button>
            <t-tooltip
              v-if="excelApplyDisabledReason"
              :content="excelApplyDisabledReason"
            >
              <t-button disabled>
                生成接管草稿
              </t-button>
            </t-tooltip>
            <t-button
              v-else
              theme="primary"
              :loading="excelApplying"
              @click="applyExcelImport"
            >
              生成接管草稿
            </t-button>
          </div>
          <ul
            v-if="excelPreviewResult?.errors.length"
            class="excel-error-list"
          >
            <li
              v-for="issue in excelPreviewResult.errors"
              :key="`${issue.sheet}-${issue.row}-${issue.column}-${issue.message}`"
            >
              {{ issue.sheet }}第 {{ issue.row }} 行“{{ issue.column }}”：{{ issue.message }}
            </li>
          </ul>
        </div>
        <label class="wide-field">
          <span>少量台账粘贴导入</span>
          <t-textarea
            v-model="importPrecheckText"
            :placeholder="importPrecheckPlaceholder"
            :autosize="{ minRows: 5, maxRows: 10 }"
          />
        </label>
      </div>
      <div class="form-actions">
        <t-button
          theme="primary"
          :loading="prechecking"
          @click="submitImportPrecheck"
        >
          预检粘贴内容
        </t-button>
        <t-button @click="clearImportPrecheck">
          清空
        </t-button>
        <t-tooltip
          v-if="!canGenerateImportDrafts"
          :content="generateImportDraftsDisabledReason"
        >
          <t-button disabled>
            生成接管草稿
          </t-button>
        </t-tooltip>
        <t-button
          v-else
          theme="primary"
          :loading="generatingImportDrafts"
          @click="generateImportDrafts"
        >
          生成接管草稿
        </t-button>
      </div>
      <div
        v-if="displayedImportPrecheckResult"
        class="precheck-summary"
      >
        <div
          v-for="item in precheckSummaryValues"
          :key="item.label"
          class="summary-item"
        >
          <span>{{ item.label }}</span>
          <strong :class="`tone-${item.tone}`">{{ item.value }}</strong>
        </div>
      </div>
      <t-table
        v-if="displayedImportPrecheckResult"
        row-key="rowNo"
        size="small"
        class="precheck-table"
        :columns="importPrecheckColumns"
        :data="importPrecheckRows"
        horizontal-scroll-affixed-bottom
      >
        <template #statusLabel="{ row }">
          <t-tag
            size="small"
            :theme="statusTagTheme(row.statusTone)"
            variant="light"
          >
            {{ row.statusLabel }}
          </t-tag>
        </template>
        <template #issuesText="{ row }">
          <span :class="row.hasErrors ? 'issue-danger' : 'issue-muted'">
            {{ row.issuesText }}
          </span>
        </template>
      </t-table>
    </t-card>

    <t-card
      v-if="canManageTakeovers && (takeoverMainTab === 'batches' || importBatches.length > 0)"
      id="takeover-step-ready"
      class="panel batch-panel jg-table-region jg-table-region--wide"
      :bordered="true"
    >
      <div class="operation-section-title">
        <span>接管准备</span>
        <small>按项目级批次确认接管截止日、责任人、复核意见和验收结论。</small>
      </div>
      <div
        v-if="importBatches.length === 0"
        class="empty-hint"
      >
        暂无接管导入批次。请先在“导入预检”粘贴历史合同台账，预检通过后生成接管草稿。
      </div>
      <t-table
        v-else
        row-key="id"
        size="small"
        :columns="importBatchColumns"
        :data="importBatchRows"
        horizontal-scroll-affixed-bottom
      >
        <template #operation="{ row }">
<ApprovalDocumentDownload  business-type="contract_takeover_batch" :business-id="row.id" :refresh-key="row.status" />
          <t-space
            v-if="canConfirmTakeovers || canManageTakeovers"
            size="small"
          >
            <template v-if="canConfirmTakeovers">
              <t-link
                v-if="row.status === 'drafts_generated'"
                theme="primary"
                :disabled="Boolean(reviewingImportBatchAction)"
                :title="importBatchReviewDisabledReason"
                @click="reviewImportBatch(row, 'under_review')"
              >
                提交复核
              </t-link>
              <template v-else-if="row.status === 'under_review'">
                <t-link
                  theme="primary"
                  :disabled="Boolean(reviewingImportBatchAction)"
                  :title="importBatchReviewDisabledReason"
                  @click="reviewImportBatch(row, 'accepted')"
                >
                  验收通过
                </t-link>
                <t-link
                  theme="warning"
                  :disabled="Boolean(reviewingImportBatchAction)"
                  :title="importBatchReviewDisabledReason"
                  @click="reviewImportBatch(row, 'limited_accepted')"
                >
                  受限验收
                </t-link>
                <t-link
                  theme="danger"
                  :disabled="Boolean(reviewingImportBatchAction)"
                  :title="importBatchReviewDisabledReason"
                  @click="reviewImportBatch(row, 'disputed')"
                >
                  标记争议
                </t-link>
              </template>
            </template>
            <t-link
              v-if="canManageTakeovers"
              theme="danger"
              :disabled="batchAbandonPreviewing || batchAbandonApplying"
              @click="openBatchAbandonment(row)"
            >
              清理草稿
            </t-link>
          </t-space>
          <span
            v-else
            class="issue-muted"
          >
            仅合同部主管可复核
          </span>
        </template>
      </t-table>
    </t-card>

    </template>

    <section
      v-if="canManageTakeovers && showCreateForm && entryRelationship === 'inside'"
      v-show="takeoverView === 'form'"
      id="takeover-step-evidence-draft"
      class="takeover-entry"
      aria-label="填写历史合同接管"
    >
      <div class="form-grid takeover-entry-fields">
        <label>
          <span>所属项目</span>
          <t-select
            v-model="selectedProjectId"
            :options="projects.map(({ id, name }) => ({ value: id, label: name }))"
            :disabled="loadingProjects || projects.length === 0 || Boolean(editingTakeoverId)"
            @change="changeEntryProject"
          />
        </label>
        <label>
          <span>合同名称</span>
          <t-input
            v-model="createForm.name"
            placeholder="填写合同名称"
          />
        </label>
        <label>
          <span>业务类型</span>
          <t-select
            v-model="createForm.contractTypeKey"
            :options="takeoverContractTypeOptions"
            placeholder="请选择原合同类型"
          />
        </label>
        <label>
          <span>合同关系</span>
          <t-select
            v-model="createForm.relationship"
            :options="takeoverRelationshipOptions"
            @change="changeEntryRelationship"
          />
        </label>
        <label>
          <span>{{ createForm.relationship === "upward" ? "乙方" : "甲方" }}</span>
          <t-input v-model="createForm.companyEntityName" placeholder="填写原合同单位名称" />
        </label>
        <label>
          <span>{{ createForm.relationship === "upward" ? "甲方" : "乙方" }}</span>
          <t-input
            v-model="createForm.counterparty"
            placeholder="填写原合同单位名称"
          />
        </label>

      </div>

      <details class="takeover-entry-section takeover-pricing">
        <summary><strong>合同清单</strong> <small>选填</small></summary>
        <div class="takeover-entry-section-content">
          <t-button variant="outline" @click="addPricingItem">
            新增计价项目
          </t-button>
        <div
          v-if="createForm.pricingItems.length"
          class="pricing-editor"
        >
          <div
            v-for="(item, index) in createForm.pricingItems"
            :key="item.rowKey"
            class="pricing-editor-row"
          >
            <div class="pricing-editor-head">
              <strong>计价项目 {{ index + 1 }}</strong>
              <t-button
                theme="danger"
                variant="text"
                size="small"
                @click="removePricingItem(index)"
              >
                删除
              </t-button>
            </div>
            <div class="form-grid pricing-grid">
              <label>
                <span>清单名称</span>
                <t-input
                  v-model="item.billName"
                  placeholder="历史计价清单"
                />
              </label>
              <label>
                <span>项目编号（可选）</span>
                <t-input
                  v-model="item.itemCode"
                  placeholder="如 CL-001"
                />
              </label>
              <label>
                <span>项目名称</span>
                <t-input
                  v-model="item.itemName"
                  placeholder="材料、机械或分包项目名称"
                />
              </label>
              <label>
                <span>规格型号（可选）</span>
                <t-input
                  v-model="item.specification"
                  placeholder="—"
                />
              </label>
              <label>
                <span>单位</span>
                <t-input
                  v-model="item.unit"
                  placeholder="项、吨、台班等"
                />
              </label>
              <label>
                <span>预计数量（可选）</span>
                <t-input
                  v-model="item.estimatedQuantity"
                  placeholder="最多 2 位小数"
                />
              </label>
              <label>
                <span>含税单价（元）（可选）</span>
                <t-input
                  v-model="item.taxInclusiveUnitPrice"
                  placeholder="原合同未明确可留空"
                />
              </label>
              <label v-if="createForm.taxMode === 'multiple_rate'">
                <span>例外税率（%）（可选）</span>
                <t-input
                  v-model="item.taxRatePercentOverride"
                  placeholder="未填写时使用默认税率"
                />
              </label>
              <label>
                <span>结算依据（可选）</span>
                <t-input
                  v-model="item.settlementBasis"
                  placeholder="原合同条款或补充核对说明"
                />
              </label>
              <label class="pricing-checkbox">
                <span>价格性质</span>
                <t-checkbox v-model="item.isProvisional">
                  暂定项目
                </t-checkbox>
              </label>
            </div>
          </div>
        </div>
        <div
          v-else
          class="empty-hint"
        >
          原合同没有清单或当前尚未整理时可暂不新增；后续结算前需补齐影响计价的事实。
        </div>

        </div>
      </details>

      <section class="takeover-entry-section takeover-original">
        <h2>已签合同原件</h2>
        <div class="takeover-original-entry">
          <span>签署版 PDF 或照片</span>
          <t-button variant="outline" size="small" :disabled="creating" @click="originalInputRef?.click()">
            添加原件
          </t-button>
          <!-- ui-rules-ignore: native-file-input; OS file picker for signed PDF and photos. -->
          <input
            ref="originalInputRef"
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            aria-label="添加已签合同原件"
            hidden
            @change="selectOriginalForDraft"
          >
        </div>
        <div v-if="draftOriginal.file.value" class="takeover-original-entry">
          <span>{{ draftOriginal.file.value.name }}</span>
          <t-button variant="text" size="small" :disabled="creating" @click="removeDraftOriginal">移除</t-button>
        </div>
        <div class="form-grid takeover-original-fields">
          <label>
            <span>原合同编号</span>
            <t-input
              v-model="createForm.code"
              placeholder="填写原合同编号"
            />
          </label>
          <label>
            <span>原约定金额（元）</span>
            <t-input
              v-model="createForm.amountYuan"
              placeholder="填写原约定金额"
            />
          </label>
          <label>
            <span>历史累计结算（元）</span>
            <t-input v-model="createForm.historicalSettledYuan" placeholder="填写历史累计结算" />
          </label>
          <label>
            <span>历史结算截止日</span>
            <t-input v-model="createForm.takeoverCutoffDate" type="date" />
          </label>
          <label>
            <span>签订日期</span>
            <t-input v-model="createForm.signedAt" type="date" />
          </label>
          <t-checkbox v-model="createForm.frameworkNoTotal">
            框架合同暂无总价（金额可留空）
          </t-checkbox>

        </div>
      </section>

      <details class="takeover-entry-section">
        <summary>计价与税务</summary>
        <div class="takeover-entry-section-content">
        <div class="form-grid">
          <label>
            <span>发票类型（可选）</span>
            <t-select
              v-model="createForm.invoiceType"
              :options="invoiceTypeOptions"
              clearable
              placeholder="原合同未明确"
            />
          </label>
          <label>
            <span>计税模式</span>
            <t-select
              v-model="createForm.taxMode"
              :options="taxModeOptions"
            />
          </label>
          <label>
            <span>默认税率（%）（可选）</span>
            <t-input
              v-model="createForm.defaultTaxRatePercent"
              placeholder="如 13.00；原合同未明确可留空"
            />
          </label>
          <label>
            <span>税务事实来源（可选）</span>
            <t-select
              v-model="createForm.taxFactSource"
              :options="taxFactSourceOptions"
              clearable
              placeholder="—"
            />
          </label>
        </div>
        <label class="wide-field">
          <span>税务事实确认说明（可选）</span>
          <t-textarea
            v-model="createForm.taxFactExplanation"
            placeholder="说明税率、发票类型或历史清单的核对情况"
            :autosize="{ minRows: 2, maxRows: 4 }"
          />
        </label>


        </div>
      </details>

      <details class="takeover-entry-section">
        <summary>结算与付款约定</summary>
        <div class="takeover-entry-section-content">
        <div class="form-grid">
          <label>
            <span>履约状态</span>
            <t-select v-model="createForm.lifecycleStatus" :options="lifecycleStatusOptions" />
          </label>

          <label
            v-for="field in additionalTakeoverMoneyFields"
            :key="field.key"
          >
            <span>{{ field.label }}（元）</span>
            <t-input v-model="createForm[field.key]" placeholder="0.00" />
          </label>
        </div>
        <label class="wide-field">
          <span>付款条款原文摘要</span>
          <t-textarea
            v-model="createForm.paymentTermsOriginalText"
            placeholder="可粘贴原合同付款条款摘要"
            :autosize="{ minRows: 2, maxRows: 4 }"
          />
        </label>
        <div
          v-if="createForm.contractTypeKey === 'generic_contract'"
          class="direct-payment-stages"
        >
          <div class="section-title-with-action">
            <div>
              <h2>直接付款阶段</h2>
              <p>仅按原合同条款如实录入；系统不会从摘要推测比例或金额。</p>
            </div>
            <t-button
              variant="outline"
              @click="addPaymentStage"
            >
              新增付款阶段
            </t-button>
          </div>
          <div
            v-for="(stage, index) in createForm.paymentStages"
            :key="stage.rowKey"
            class="direct-payment-stage-row"
          >
            <div class="direct-payment-stage-head">
              <strong>付款阶段 {{ index + 1 }}</strong>
              <t-button
                theme="danger"
                variant="text"
                @click="removePaymentStage(index)"
              >
                删除
              </t-button>
            </div>
            <div class="form-grid">
              <label>
                <span>阶段名称</span>
                <t-input
                  v-model="stage.name"
                  placeholder="例如：验收合格合同款"
                />
              </label>
              <label>
                <span>金额方式</span>
                <t-radio-group v-model="stage.amountMode">
                  <t-radio value="ratio">合同金额比例</t-radio>
                  <t-radio value="fixed">固定金额</t-radio>
                </t-radio-group>
              </label>
              <label v-if="stage.amountMode === 'ratio'">
                <span>付款比例（%）</span>
                <t-input
                  v-model="stage.ratioPercent"
                  placeholder="例如：30"
                />
              </label>
              <label v-else>
                <span>固定金额（元）</span>
                <t-input
                  v-model="stage.fixedAmountYuan"
                  placeholder="例如：100000.00"
                />
              </label>
              <label>
                <span>付款期限（天）</span>
                <t-input
                  v-model="stage.dueDays"
                  placeholder="0"
                />
              </label>
            </div>
            <t-space break-line>
              <t-checkbox v-model="stage.requiresInvoice">
                要求发票
              </t-checkbox>
              <t-checkbox v-model="stage.allowsEarlyPayment">
                允许提前付款
              </t-checkbox>
              <t-checkbox v-model="stage.allowsInstallments">
                允许分次付款
              </t-checkbox>
            </t-space>
          </div>
          <t-alert
            v-if="createForm.paymentStages.length === 0"
            theme="warning"
            message="通用合同必须按原合同条款录入至少一个直接付款阶段，否则不能保存或确认接管。"
          />
        </div>

        </div>
      </details>

      <details class="takeover-entry-section">
        <summary>接管依据与附件</summary>
        <div class="takeover-entry-section-content">
          <HistoricalCompanyEntityMatchPanel
            v-model:company-entity-id="createForm.companyEntityId"
            v-model:original-name="createForm.companyEntityName"
            :candidates="companyEntityCandidates"
            :loading="loadingCompanyEntityCandidates"
            :show-original-name="false"
          />
        <div class="form-grid two">
          <label>
            <span>接管责任人</span>
            <t-select
              v-model="createForm.responsibleUserId"
              :options="responsibleUserOptions"
              filterable
              placeholder="选择负责接管跟进的人员"
            />
          </label>
          <label>
            <span>余额来源说明</span>
            <t-textarea
              v-model="createForm.balanceSourceSummary"
              placeholder="如财务台账、项目台账、合同部核对结果"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </label>
          <label>
            <span>证据说明</span>
            <t-textarea
              v-model="createForm.evidenceSummary"
              placeholder="如已归档合同、对账单、付款凭证清单"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </label>
        </div>

        </div>
      </details>

      <details class="takeover-entry-section">
        <summary>文档、版本与办理记录</summary>
        <div class="takeover-entry-section-content">
        <div class="form-grid two">
          <label>
            <span>复核意见</span>
            <t-textarea
              v-model="createForm.reviewComment"
              placeholder="记录合同部、预算、财务对本次接管草稿的复核意见"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </label>
          <label>
            <span>验收结论</span>
            <t-textarea
              v-model="createForm.acceptanceConclusion"
              placeholder="记录是否可作为后续结算付款依据"
              :autosize="{ minRows: 2, maxRows: 4 }"
            />
          </label>
        </div>

        </div>
      </details>

      <div class="takeover-entry-actions">
        <span>{{ editingTakeoverId ? '编辑接管草稿' : '草稿' }}</span>
        <t-button variant="text" :disabled="creating" @click="cancelEdit">
          取消
        </t-button>
        <t-button
          variant="outline"
          :loading="creating"
          @click="submitCreate()"
        >
          {{ draftOriginal.error.value ? "重试上传" : editingTakeoverId ? "保存修改" : "保存接管草稿" }}
        </t-button>
        <t-button
          v-if="canSubmitTakeovers"
          theme="primary"
          :disabled="creating"
          @click="submitCreate(true)"
        >
          提交财务填写
        </t-button>
      </div>
    </section>

    <div
      v-show="!showCreateForm || takeoverView === 'progress'"
      :class="['content-grid', { 'content-grid--with-detail': Boolean(selectedRow) }]"
    >
      <t-card
        class="panel ledger-panel jg-table-region jg-table-region--wide"
        :bordered="true"
      >
        <t-table
          row-key="id"
          size="small"
          :columns="contractTakeoverColumns"
          :data="tableRows"
          :loading="loadingTakeovers"
          horizontal-scroll-affixed-bottom
          :empty="takeoverEmptyText"
        >
          <template #takeoverStatusLabel="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.takeoverStatusTone)"
              variant="light"
            >
              {{ row.takeoverStatusLabel }}
            </t-tag>
          </template>
          <template #operation="{ row }">
            <t-space size="small">
              <t-link
                theme="primary"
                @click="selectTakeover(row.takeover)"
              >
                详情
              </t-link>
              <template v-if="canManageTakeovers">
                <t-link
                  v-if="canEditTakeover(row.takeover)"
                  theme="primary"
                  @click="startEdit(row.takeover)"
                >
                  编辑
                </t-link>
                <t-tooltip
                  v-else
                  :content="takeoverActionDisabledReason(row.takeover, 'edit')"
                >
                  <t-link
                    disabled
                    theme="primary"
                  >
                    编辑
                  </t-link>
                </t-tooltip>
              </template>
              <template v-if="canSubmitTakeovers">
                <t-link
                  v-if="canSubmitTakeoverReview(row.takeover)"
                  theme="primary"
                  @click="submitReview(row.takeover)"
                >
                  提交复核
                </t-link>
                <t-tooltip
                  v-else
                  :content="takeoverActionDisabledReason(row.takeover, 'submit_review')"
                >
                  <t-link
                    disabled
                    theme="primary"
                  >
                    提交复核
                  </t-link>
                </t-tooltip>
              </template>
              <template v-if="canConfirmTakeovers">
                <t-link
                  v-if="canReturnTakeoverForSupplement(row.takeover)"
                  theme="warning"
                  @click="openSupplementReturn(row.takeover)"
                >
                  退回补充
                </t-link>
              </template>
            </t-space>
          </template>
        </t-table>
      </t-card>

      <t-card
        v-if="selectedRow"
        class="panel detail-panel"
        :bordered="true"
      >
        <div class="operation-section-title section-title-with-action">
          <div>
            <span>资料核验 · 复核确认 · 接管后核验</span>
            <small>在同一详情页核对资料、确认前摘要、更正记录和接管后的账本闭环。</small>
          </div>
          <t-space size="small">
            <t-button
              v-if="canExportTakeovers && selectedRow"
              size="small"
              variant="outline"
              :loading="detailExporting"
              @click="exportSelectedTakeover"
            >
              导出详情（含税务修订）
            </t-button>
            <t-button
              size="small"
              variant="text"
              @click="selectedTakeoverId = ''"
            >
              收起详情
            </t-button>
          </t-space>
        </div>
        <div
          v-if="selectedRow"
          class="detail-body"
        >
          <div class="detail-title">
            <strong>{{ selectedRow.contractNo }}</strong>
            <span>{{ selectedRow.contractName }}</span>
          </div>

          <section class="takeover-task-card" aria-label="当前办理">
            <header>
              <h3>{{ selectedTaskTitle }}</h3>
              <t-tag size="small" variant="light" :theme="statusTagTheme(selectedRow.takeoverStatusTone)">
                {{ selectedRow.takeoverStatusLabel }}
              </t-tag>
            </header>
            <p v-if="selectedRow.takeover.takeoverStatus === 'needs_supplement'">
              接管责任人 {{ takeoverResponsibleUserText(selectedRow.takeover) }}。原制单人补齐资料后重新提交，财务及合同主管需重新核对。
            </p>
            <div class="takeover-task-actions">
              <t-button
                v-if="canSubmitTakeovers && canSubmitTakeoverReview(selectedRow.takeover)"
                theme="primary"
                :loading="submittingReview"
                @click="submitReview(selectedRow.takeover)"
              >
                {{ selectedRow.takeover.takeoverStatus === 'needs_supplement' ? '重新提交财务填写' : '提交财务填写' }}
              </t-button>
              <t-button
                v-if="isCurrentFlow && selectedRow.takeover.takeoverStatus === 'pending_finance' && departmentAccess.canEditFinance"
                variant="outline"
                @click="focusTakeoverSection('takeover-finance-side')"
              >
                {{ selectedRow.takeover.relationship === 'upward' ? '核对历史实收' : '核对历史实付' }}
              </t-button>
              <t-button
                v-if="canConfirmTakeovers && canReturnTakeoverForSupplement(selectedRow.takeover)"
                variant="outline"
                theme="danger"
                @click="openSupplementReturn(selectedRow.takeover)"
              >
                退回补充
              </t-button>
            </div>
          </section>

          <section v-if="selectedOpening.length" class="takeover-task-card" aria-label="接管期初">
            <header>
              <h3>接管期初</h3>
              <RouterLink
                v-if="selectedRow.takeover.takeoverStatus === 'confirmed' && canManageTakeovers && selectedContractId"
                :to="{ path: '/结算工作台/已签登记', query: { projectId: selectedProjectId, contractId: selectedContractId } }"
              >
                前往已签结算登记
              </RouterLink>
            </header>
            <dl class="detail-list compact">
              <div v-for="item in selectedOpening" :key="item.label">
                <dt>{{ item.label }}</dt>
                <dd>{{ item.value }}</dd>
              </div>
            </dl>
          </section>

          <BusinessDraftAction
            :actions="selectedRow.takeover.availableActions ?? []"
            :blocked-reasons="selectedRow.takeover.lifecycleBlockers ?? []"
            :subject="{
              businessCode: selectedRow.contractNo,
              name: selectedRow.contractName,
              lastSavedAt: selectedRow.takeover.updatedAt,
              impactScope: '只结束当前历史合同接管草稿或申请，不影响已确认合同事实'
            }"
            :execute="abandonSelectedTakeover"
          />

          <section class="takeover-signed-originals" aria-label="已签合同原件">
            <h3>已签合同原件</h3>
            <div
              v-for="file in selectedOriginals"
              :key="file.recordId"
              class="takeover-original-entry"
            >
              <span>{{ file.fileName }}</span>
              <ContractTakeoverOriginalReader
                v-if="file.canDownload && file.mimeType === 'application/pdf'"
                :file-id="file.fileId"
                :file-name="file.fileName"
                :load-pdf="readOriginalPdf"
              />
              <span v-else-if="!file.canDownload">{{ file.disabledReason || "当前岗位无权查看" }}</span>
              <t-button v-else variant="outline" size="small" @click="openEvidenceDownloadConfirmation(file.fileId)">
                下载原件
              </t-button>
            </div>
            <p v-if="selectedOriginals.length === 0" class="empty-hint">尚未上传已签合同原件</p>
          </section>

          <dl class="detail-list">
            <div
              v-for="item in selectedBaseInfo"
              :key="item.label"
            >
              <dt>{{ item.label }}</dt>
              <dd>{{ item.value }}</dd>
            </div>
          </dl>

          <h3>发票与历史计价</h3>
          <div
            v-if="selectedPricingRows.length"
            class="pricing-readonly-list"
          >
            <div
              v-for="item in selectedPricingRows"
              :key="item.rowKey"
              class="pricing-readonly-row"
            >
              <strong>{{ item.title }}</strong>
              <span>{{ item.specification }}</span>
              <span>{{ item.quantity }}</span>
              <span>{{ item.unitPrice }}</span>
              <span>{{ item.taxRate }}</span>
              <small>{{ item.settlementBasis }}</small>
            </div>
          </div>
          <div
            v-else
            class="empty-hint"
          >
            暂无历史计价项目。
          </div>

          <ContractTaxFactReviewPanel
            v-if="selectedTaxFactCurrent"
            :key="selectedRow.takeover.id"
            :project-id="selectedProjectId"
            :takeover-id="selectedRow.takeover.id"
            :contract-no="selectedRow.contractNo"
            :current-facts="selectedTaxFactCurrent"
            :missing-fields="selectedRow.takeover.taxFactMissingFields"
            :user-id="auth.user?.id || ''"
            :role-keys="auth.user?.roleKeys || []"
            @changed="refreshSelectedTaxFacts"
            @dirty-change="taxFactDirty = $event"
            @go-contract-change="goToContractChange"
          />

          <div id="takeover-contract-side" class="department-workspace">
            <ContractTakeoverContractSidePanel
              :key="`contract-${selectedTakeoverId}`"
              :model-value="contractSideState?.model ?? null"
              :revision="contractSideState?.revision ?? 0"
              :finance-basis-revision="selectedRow.takeover.contractSide?.financeBasisRevision ?? 0"
              :confirmed-revision="selectedRow.takeover.contractSide?.confirmedRevision ?? null"
              :editable="departmentAccess.canEditContract"
              :saving="Boolean(contractSideState?.saving)"
              :dirty="Boolean(contractSideState?.dirty)"
              :status-text="contractSideStatus"
              :original-party-relationship="selectedRow.takeover.takeoverLevel === 'NONE' && (selectedRow.takeover.relationship === 'inside' || selectedRow.takeover.relationship === 'outside') ? selectedRow.takeover.relationship : undefined"
              @update:model-value="updateContractSideModel"
              @upload-evidence="uploadContractSideEvidence"
            />
            <ContractTakeoverFinanceSidePanel
              id="takeover-finance-side"
              :key="`finance-${selectedTakeoverId}`"
              :money-summary="selectedTakeoverMoneySummary"
              :model-value="financeSideState?.model ?? null"
              :revision="financeSideState?.revision ?? 0"
              :based-on-contract-revision="financeSideState?.model.basedOnContractRevision ?? 0"
              :based-on-finance-basis-revision="financeSideState?.model.basedOnFinanceBasisRevision ?? 0"
              :basis-label="financeBasisStatus.label"
              :basis-tone="financeBasisTone"
              :balances="selectedRow.takeover.financeSide?.balances ?? []"
              :editable="departmentAccess.canEditFinance && Boolean(contractSideState)"
              :saving="Boolean(financeSideState?.saving)"
              :dirty="Boolean(financeSideState?.dirty)"
              :status-text="financeSideStatus"
              @update:model-value="updateFinanceSideModel"
              @upload-voucher="uploadFinancePaymentVoucher"
              @upload-excess-evidence="uploadFinanceExcessEvidence"
              @reload-basis="reloadFinanceBasisPreservingInput"
            />
          </div>

          <ContractTakeoverDualConfirmationCard
            :activated="Boolean(selectedRow.takeover.confirmedAt)"
            :contract-revision="contractSideState?.revision ?? 0"
            :contract-confirmed-revision="selectedRow.takeover.contractSide?.confirmedRevision ?? null"
            :contract-confirmed-by="selectedRow.takeover.contractSide?.confirmedByUserName ?? null"
            :contract-confirmed-at="selectedRow.takeover.contractSide?.confirmedAt ?? null"
            :finance-revision="financeSideState?.revision ?? 0"
            :finance-confirmed-revision="selectedRow.takeover.financeSide?.confirmedRevision ?? null"
            :finance-confirmed-by="selectedRow.takeover.financeSide?.confirmedByUserName ?? null"
            :finance-confirmed-at="selectedRow.takeover.financeSide?.confirmedAt ?? null"
            :finance-basis-label="financeBasisStatus.label"
            :finance-basis-stale="financeBasisStatus.status === 'stale'"
            :can-confirm-contract="departmentAccess.canConfirmContract
              && Boolean(selectedRow.takeover.contractSide)
              && !contractSideState?.dirty
              && !contractSideState?.saving"
            :can-confirm-finance="departmentAccess.canConfirmFinance
              && Boolean(selectedRow.takeover.financeSide)
              && !financeSideState?.dirty
              && !financeSideState?.saving"
            :can-withdraw-finance="canWithdrawFinanceConfirmation"
            :can-return-finance="departmentAccess.canEditFinance
              && canReturnTakeoverForFinanceSupplement(selectedRow.takeover)"
            @confirm="openDepartmentAction($event, 'confirm')"
            @withdraw="openDepartmentAction($event, 'withdraw')"
            @return-finance="openFinanceSupplementReturn(selectedRow.takeover)"
          />

          <ContractTakeoverHandoverPanel
            :project-id="selectedProjectId"
            :takeover="selectedRow.takeover"
            :user-options="responsibleUsers"
            :can-manage="canConfirmHistoricalContractTakeovers(roleKeys)"
            @contract-read="takeoverHandover = $event"
          />

          <h3 id="takeover-step-review">
            复核确认
          </h3>
          <div
            v-if="selectedConfirmationSummary"
            class="confirmation-summary"
          >
            <dl class="detail-list compact">
              <div
                v-for="item in selectedConfirmationSummary.items"
                :key="item.label"
              >
                <dt>{{ item.label }}</dt>
                <dd>{{ item.value }}</dd>
              </div>
            </dl>
            <p>{{ selectedConfirmationSummary.consequence }}</p>
            <p>{{ selectedConfirmationSummary.levelReviewText }}</p>
            <p>{{ selectedConfirmationSummary.riskText }}</p>
            <p>付款办理提示：{{ selectedConfirmationSummary.paymentBlockingText }}</p>
            <p>税务事实缺口：{{ selectedConfirmationSummary.taxGapText }}</p>
            <p>后续影响：{{ selectedConfirmationSummary.taxImpactText }}</p>
            <p>资料缺口说明：{{ selectedConfirmationSummary.evidenceGapText }}</p>
            <p>资料依据：{{ selectedConfirmationSummary.evidenceText }}</p>
            <p>复核意见：{{ selectedConfirmationSummary.reviewText }}</p>
            <p>验收结论：{{ selectedConfirmationSummary.acceptanceText }}</p>
            <p>接管责任人：{{ selectedConfirmationSummary.responsibleText }}</p>
          </div>
          <div
            v-if="selectedPostConfirmationChecklist"
            id="takeover-step-after"
            class="confirmation-summary"
          >
            <strong>{{ selectedPostConfirmationChecklist.title }}</strong>
            <p>{{ selectedPostConfirmationChecklist.description }}</p>
            <div
              v-if="selectedPostConfirmationVerification"
              class="post-verification"
            >
              <div class="post-verification-head">
                <span>当前核验状态</span>
                <strong>{{ selectedPostConfirmationVerification.statusLabel }}</strong>
              </div>
              <p>{{ selectedPostConfirmationVerification.summaryText }}</p>
              <dl class="post-verification-counts">
                <div
                  v-for="item in selectedPostConfirmationVerification.items"
                  :key="item.label"
                >
                  <dt>{{ item.label }}</dt>
                  <dd>{{ item.value }}</dd>
                </div>
              </dl>
            </div>
            <ol class="post-confirmation-list">
              <li
                v-for="item in selectedPostConfirmationChecklist.items"
                :key="item"
              >
                {{ item }}
              </li>
            </ol>
          </div>

          <h3 id="takeover-step-evidence">
            资料核验
          </h3>
          <div class="evidence-gap-summary">
            {{ selectedRow.takeover.evidenceGapSummary }}
          </div>
          <div class="evidence-checklist">
            <div
              v-for="item in selectedRow.takeover.evidenceChecklist"
              :key="item.purpose"
              class="evidence-checklist-row"
            >
              <span>
                <strong>{{ item.purposeLabel }}</strong>
                <small>{{ item.riskText }}</small>
              </span>
              <t-tag
                size="small"
                :theme="item.uploaded ? 'success' : 'warning'"
                variant="light"
              >
                {{ item.statusLabel }}
              </t-tag>
            </div>
          </div>
          <div
            v-if="canManageTakeovers"
            class="evidence-uploader"
          >
            <label>
              <span>资料类型</span>
              <select
                v-model="evidencePurpose"
                :disabled="evidenceUploading"
              >
                <option
                  v-for="option in evidencePurposeOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </option>
              </select>
            </label>
            <label>
              <span>资料文件</span>
              <input
                ref="evidenceInputRef"
                :disabled="evidenceUploading"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                @change="onEvidenceFileChange"
              >
            </label>
            <t-tooltip
              v-if="selectedEvidenceUploadDisabledReason"
              :content="selectedEvidenceUploadDisabledReason"
            >
              <t-button
                theme="primary"
                variant="outline"
                disabled
              >
                上传接管资料
              </t-button>
            </t-tooltip>
            <t-button
              v-else
              theme="primary"
              variant="outline"
              :loading="evidenceUploading"
              @click="submitEvidenceFile"
            >
              {{ evidenceUploadError ? "重试上传" : "上传接管资料" }}
            </t-button>
            <t-alert
              v-if="evidenceUploadError"
              class="upload-feedback"
              role="alert"
              aria-live="assertive"
              theme="error"
              :message="evidenceUploadError"
            />
            <t-alert
              v-else-if="evidenceUploadSuccess"
              class="upload-feedback"
              role="status"
              theme="success"
              :message="evidenceUploadSuccess"
            />
          </div>
          <div
            v-if="canUploadHistoricalPaymentVouchers"
            class="evidence-uploader finance-payment-evidence-uploader"
          >
            <div>
              <strong>财务补充：历史付款凭证</strong>
              <p>仅可补充付款凭证；不能编辑接管事实、提交复核或确认接管。上传后请通知合同岗核对并重新提交复核。</p>
            </div>
            <label>
              <span>付款凭证文件</span>
              <input
                ref="historicalPaymentVoucherInputRef"
                :disabled="historicalPaymentVoucherUploading"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                @change="onHistoricalPaymentVoucherFileChange"
              >
            </label>
            <t-tooltip
              v-if="selectedHistoricalPaymentVoucherUploadDisabledReason"
              :content="selectedHistoricalPaymentVoucherUploadDisabledReason"
            >
              <t-button
                theme="primary"
                variant="outline"
                disabled
              >
                上传历史付款凭证
              </t-button>
            </t-tooltip>
            <t-button
              v-else
              theme="primary"
              variant="outline"
              :loading="historicalPaymentVoucherUploading"
              @click="submitHistoricalPaymentVoucher"
            >
              {{ historicalPaymentVoucherUploadError ? "重试上传" : "上传历史付款凭证" }}
            </t-button>
            <t-alert
              v-if="historicalPaymentVoucherUploadError"
              class="upload-feedback"
              role="alert"
              aria-live="assertive"
              theme="error"
              :message="historicalPaymentVoucherUploadError"
            />
            <t-alert
              v-else-if="historicalPaymentVoucherUploadSuccess"
              class="upload-feedback"
              role="status"
              theme="success"
              :message="historicalPaymentVoucherUploadSuccess"
            />
          </div>
          <EvidenceFileCards :files="selectedEvidenceFiles" />
          <div
            v-if="selectedEvidenceFiles.length"
            class="evidence-download-panel"
          >
            <label>
              <span>下载资料</span>
              <select
                v-model="evidenceDownloadFileId"
                :disabled="selectedEvidenceDownloadOptions.length === 0"
              >
                <option value="">
                  请选择接管资料
                </option>
                <option
                  v-for="option in selectedEvidenceDownloadOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </option>
              </select>
            </label>
            <t-tooltip
              v-if="selectedEvidenceDownloadDisabledReason"
              :content="selectedEvidenceDownloadDisabledReason"
            >
              <t-button
                variant="outline"
                disabled
              >
                安全下载资料
              </t-button>
            </t-tooltip>
            <t-button
              v-else
              variant="outline"
              :loading="evidenceDownloading"
              @click="openEvidenceDownloadConfirmation()"
            >
              安全下载资料
            </t-button>
          </div>

          <h3>接管更正记录</h3>
          <div class="correction-form">
            <p class="correction-hint">
              已确认的金额、付款条款和证据资料不能静默覆盖。需要补正时，请保存更正原因、责任人、更正后的事实说明和依据附件。
            </p>
            <div
              v-if="selectedRow?.takeover.takeoverStatus === 'confirmed'"
              class="company-entity-correction"
            >
              <h4>我方主体匹配更正</h4>
              <p class="correction-hint">
                当前原合同主体名称保持不变。合同员提交系统主体匹配更正后，由合同部主管确认；原扫描件不会被修改。
              </p>
              <div
                v-for="correction in selectedCompanyEntityCorrections"
                :key="correction.id"
                class="correction-history-item"
              >
                <strong>{{ correction.correctionTypeLabel }} · {{ correction.statusLabel }}</strong>
<ApprovalDocumentDownload  business-type="contract_company_correction" :business-id="correction.id" :refresh-key="correction.statusLabel" />
                <p>{{ correction.beforeSummary }}</p>
                <p>拟更正为：{{ correction.afterSummary }}</p>
                <p>更正原因：{{ correction.reason }}</p>
                <div class="form-actions">
                  <t-button
                    variant="outline"
                    @click="openCorrectionAttachmentDownload(correction.attachmentFileId, correction.attachmentFileName)"
                  >
                    安全下载更正依据
                  </t-button>
                </div>
                <template v-if="canConfirmTakeovers && correction.status === 'submitted'">
                  <div class="form-actions">
                    <t-button
                      theme="primary"
                      :loading="companyEntityCorrectionReviewingId === correction.id"
                      @click="openCompanyEntityCorrectionReview(correction.id, 'approve')"
                    >
                      确认主体更正
                    </t-button>
                    <t-button
                      theme="danger"
                      variant="outline"
                      :loading="companyEntityCorrectionReviewingId === correction.id"
                      @click="openCompanyEntityCorrectionReview(correction.id, 'reject')"
                    >
                      驳回更正
                    </t-button>
                  </div>
                </template>
              </div>
              <div
                v-if="canSubmitCompanyEntityCorrections && !selectedPendingCompanyEntityCorrections.length"
                class="form-grid two"
              >
                <label>
                  <span>更正后的系统主体</span>
                  <t-select
                    v-model="companyEntityCorrectionForm.targetCompanyEntityId"
                    :options="companyEntityCandidates.map((candidate) => ({
                      value: candidate.id,
                      label: companyEntityMatchOptionLabel(candidate)
                    }))"
                    filterable
                    placeholder="请选择真实主体，不按名称自动猜测"
                  />
                </label>
                <label>
                  <span>更正责任人</span>
                  <t-select
                    v-model="companyEntityCorrectionForm.responsibleUserId"
                    :options="responsibleUserOptions"
                    filterable
                    placeholder="选择负责核实和跟进的人员"
                  />
                </label>
                <label>
                  <span>更正原因</span>
                  <t-input
                    v-model="companyEntityCorrectionForm.reason"
                    placeholder="说明原匹配为何不正确"
                  />
                </label>
                <label>
                  <span>更正依据附件</span>
                  <t-upload
                    v-model="companyEntityCorrectionFiles"
                    :auto-upload="false"
                    :multiple="false"
                    :max="1"
                    accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
                    theme="file-input"
                    placeholder="选择主体更正依据"
                  />
                </label>
                <label>
                  <span>当前登录密码</span>
                  <t-input
                    v-model="companyEntityCorrectionForm.currentPassword"
                    type="password"
                    autocomplete="current-password"
                    placeholder="用于确认本次更正由本人发起"
                  />
                </label>
                <div class="form-actions">
                  <t-tooltip
                    v-if="companyEntityCorrectionDisabledReason"
                    :content="companyEntityCorrectionDisabledReason"
                  >
                    <t-button disabled>
                      提交主体更正
                    </t-button>
                  </t-tooltip>
                  <t-button
                    v-else
                    theme="primary"
                    :loading="companyEntityCorrectionSubmitting"
                    @click="submitCompanyEntityCorrection"
                  >
                    提交主体更正
                  </t-button>
                </div>
              </div>
            </div>
            <ContractTakeoverCorrectionPanel
              :corrections="selectedRow.takeover.appliedCorrections"
              :payments="selectedRow.takeover.financeSide?.payments ?? []"
              :balances="selectedRow.takeover.financeSide?.balances ?? []"
              :contract-revision="selectedRow.takeover.contractSide?.revision ?? 0"
              :finance-revision="selectedRow.takeover.financeSide?.revision ?? 0"
              :responsible-options="responsibleUserOptions"
              :allowed-scopes="allowedCorrectionScopes"
              :can-submit="canSubmitAppliedCorrections"
              :can-review="canReviewAppliedCorrections"
              :submitting="appliedCorrectionSubmitting"
              @submit="submitAppliedCorrection"
              @review="openCorrectionReview"
            />
          </div>

          <h3>历史余额</h3>
          <dl class="detail-list money">
            <div
              v-for="item in selectedBalanceInfo"
              :key="item.label"
            >
              <dt>{{ item.label }}</dt>
              <dd>{{ item.value }}</dd>
            </div>
          </dl>

          <h3>来源与确认</h3>
          <dl class="detail-list">
            <div>
              <dt>余额来源</dt>
              <dd>{{ selectedRow.takeover.balanceSourceSummary || "未填写" }}</dd>
            </div>
            <div>
              <dt>证据说明</dt>
              <dd>{{ selectedRow.takeover.evidenceSummary || "未填写" }}</dd>
            </div>
            <div>
              <dt>接管截止日</dt>
              <dd>{{ formatTakeoverDate(selectedRow.takeover.takeoverCutoffDate) }}</dd>
            </div>
            <div>
              <dt>接管责任人</dt>
              <dd>{{ takeoverResponsibleUserText(selectedRow.takeover) }}</dd>
            </div>
            <div>
              <dt>提交时间</dt>
              <dd>{{ formatTakeoverDate(selectedRow.takeover.submittedAt) }}</dd>
            </div>
            <div>
              <dt>接管确认时间</dt>
              <dd>{{ formatTakeoverDate(selectedRow.takeover.confirmedAt) }}</dd>
            </div>
            <div>
              <dt>余额确认时间</dt>
              <dd>{{ formatTakeoverDate(selectedRow.takeover.historicalBalanceConfirmedAt) }}</dd>
            </div>
            <div>
              <dt>复核意见</dt>
              <dd>{{ selectedRow.takeover.reviewComment || "未填写" }}</dd>
            </div>
            <div>
              <dt>验收结论</dt>
              <dd>{{ selectedRow.takeover.acceptanceConclusion || "未填写" }}</dd>
            </div>
          </dl>

          <h3>历史变更基线</h3>
          <t-alert
            :theme="selectedChangeBaselineView.status === 'invalid' ? 'error' : 'info'"
            :title="selectedChangeBaselineView.statusLabel"
            :message="selectedChangeBaselineHint"
          />
          <dl class="detail-list money">
            <div>
              <dt>原始签约含税金额</dt>
              <dd>{{ selectedChangeBaselineView.originalSignedAmountText }}</dd>
            </div>
            <div>
              <dt>接管前累计正向增项</dt>
              <dd>{{ selectedChangeBaselineView.preTakeoverPositiveIncreaseText }}</dd>
            </div>
          </dl>
          <div
            v-if="canOpenChangeBaselineConfirmation"
            class="form-actions"
          >
            <t-button
              theme="primary"
              variant="outline"
              @click="openChangeBaselineConfirmation"
            >
              确认历史变更基线
            </t-button>
          </div>
        </div>
        <div
          v-else
          class="empty-detail"
        >
          请选择一条历史合同接管记录
        </div>
      </t-card>
    </div>

    <SensitiveActionDialog
      v-model="supplementReturnVisible"
      :title="supplementReturnSide === 'finance' ? '财务驳回制单人' : '退回补充接管资料'"
      :description="supplementReturnSide === 'finance' ? '驳回后，合同制单人补充资料并重新提交，财务需重新核对、合同主管再复核；当前接管事实不会生效。' : '退回后，合同员可补充资料并重新提交复核；当前接管事实不会生效。'"
      confirm-text="确认退回补充"
      confirm-theme="danger"
      require-reason
      reason-label="退回补充原因"
      :loading="supplementReturning"
      :error="supplementReturnError"
      @confirm="returnSelectedTakeoverForSupplement"
      @cancel="closeSupplementReturn"
    />

    <SensitiveActionDialog
      v-model="changeBaselineVisible"
      title="确认历史变更基线"
      description="两项金额将作为后续合同变更累计增项 10% 上限的唯一历史起点。确认后不可覆盖修改；未确认不会影响既有结算和付款。"
      confirm-text="确认并冻结基线"
      :require-password="true"
      :loading="changeBaselineSubmitting"
      :error="changeBaselineError"
      @confirm="submitHistoricalChangeBaseline"
      @cancel="cancelChangeBaselineConfirmation"
    >
      <div class="form-grid change-baseline-form">
        <label>
          <span>原始签约含税金额（元）</span>
          <t-input
            v-model="changeBaselineForm.originalSignedAmountYuan"
            :disabled="changeBaselineSubmitting"
            placeholder="请输入原合同签约时的含税金额"
          />
        </label>
        <label>
          <span>接管前累计正向增项（元）</span>
          <t-input
            v-model="changeBaselineForm.preTakeoverPositiveIncreaseYuan"
            :disabled="changeBaselineSubmitting"
            placeholder="没有历史正向增项时填写 0"
          />
        </label>
      </div>
    </SensitiveActionDialog>

    <SensitiveActionDialog
      v-model="batchAbandonVisible"
      title="确认清理接管批次草稿"
      description="批次清理采用全有或全无规则。只有全部记录均通过预览校验时才能提交；只要存在一条阻断记录，本批次就不会发生任何改变。"
      confirm-text="确认清理可处理记录"
      confirm-theme="danger"
      require-reason
      reason-label="清理原因"
      :loading="batchAbandonApplying"
      :error="batchAbandonError"
      @confirm="applyBatchAbandonment"
      @cancel="resetBatchAbandonment"
    >
      <div
        v-if="batchAbandonPreview"
        class="batch-abandon-preview"
      >
        <dl class="detail-list compact">
          <div><dt>批次号</dt><dd>{{ batchAbandonPreview.batchNo }}</dd></div>
          <div><dt>记录总数</dt><dd>{{ batchAbandonPreview.total }} 条</dd></div>
          <div><dt>可处理</dt><dd>{{ batchAbandonPreview.eligible }} 条</dd></div>
          <div><dt>被阻断</dt><dd>{{ batchAbandonPreview.blocked }} 条</dd></div>
        </dl>
        <t-table
          row-key="id"
          size="small"
          :columns="batchAbandonPreviewColumns"
          :data="batchAbandonPreview.rows"
          horizontal-scroll-affixed-bottom
        >
          <template #action="{ row }">
            {{ row.action === 'delete_pristine_draft' ? '删除纯净草稿' : '放弃申请' }}
          </template>
          <template #result="{ row }">
            <t-tag
              size="small"
              :theme="row.eligible ? 'success' : 'warning'"
              variant="light"
            >
              {{ row.eligible ? '可处理' : '已阻断' }}
            </t-tag>
          </template>
          <template #blockers="{ row }">
            {{ row.blockers.length ? row.blockers.join('；') : '—' }}
          </template>
        </t-table>
        <t-alert
          v-if="batchAbandonDisabledReason"
          theme="warning"
          title="当前批次不能清理"
          :message="batchAbandonDisabledReason"
        />
      </div>
    </SensitiveActionDialog>

    <SensitiveActionDialog
      v-if="canConfirmTakeovers"
      v-model="importBatchReviewVisible"
      title="确认更新接管批次状态"
      :description="pendingImportBatchReviewDescription"
      confirm-text="确认更新"
      :confirm-theme="pendingImportBatchReview?.status === 'disputed' ? 'danger' : 'primary'"
      :loading="Boolean(reviewingImportBatchAction)"
      @confirm="confirmImportBatchReview"
      @cancel="pendingImportBatchReview = null"
    />

    <SensitiveActionDialog
      v-model="correctionAttachmentDownloadVisible"
      title="安全下载主体更正依据"
      :description="`将下载“${correctionAttachmentDownloadFileName || '更正依据'}”，系统会记录下载人、用途和时间。`"
      confirm-text="确认下载"
      require-reason
      reason-label="下载用途"
      require-password
      :loading="correctionAttachmentDownloading"
      :error="correctionAttachmentDownloadError"
      @confirm="submitCorrectionAttachmentDownload"
      @cancel="resetCorrectionAttachmentDownload"
    />

    <SensitiveActionDialog
      v-model="companyEntityCorrectionReviewVisible"
      :title="companyEntityCorrectionReviewDecision === 'approve' ? '确认主体更正' : '驳回主体更正'"
      :description="companyEntityCorrectionReviewDecision === 'approve'
        ? '确认后只会更新系统关联的我方主体，原合同载明名称和扫描件保持不变。'
        : '驳回后合同员需要根据处理意见重新核对并提交主体更正。'"
      :confirm-text="companyEntityCorrectionReviewDecision === 'approve' ? '确认更正' : '确认驳回'"
      :confirm-theme="companyEntityCorrectionReviewDecision === 'approve' ? 'primary' : 'danger'"
      :require-reason="companyEntityCorrectionReviewDecision === 'reject'"
      reason-label="处理意见"
      require-password
      :loading="Boolean(companyEntityCorrectionReviewingId)"
      :error="companyEntityCorrectionReviewError"
      @confirm="confirmCompanyEntityCorrectionReview"
      @cancel="resetCompanyEntityCorrectionReview"
    />

    <SensitiveActionDialog
      v-model="evidenceDownloadConfirmVisible"
      title="确认安全下载资料"
      description="系统会核验当前账号的单据访问权限，并记录本次下载。"
      confirm-text="确认下载"
      :loading="evidenceDownloading"
      :error="evidenceDownloadConfirmError"
      @confirm="submitEvidenceFileDownload"
      @cancel="evidenceDownloadConfirmError = ''"
    />
    <SensitiveActionDialog
      v-model="departmentActionVisible"
      :title="departmentActionTitle"
      :description="departmentActionDescription"
      :confirm-text="departmentAction?.action === 'withdraw' ? '确认撤回' : '确认当前修订'"
      :confirm-theme="departmentAction?.action === 'withdraw' ? 'danger' : 'primary'"
      :require-reason="departmentAction?.action === 'withdraw'"
      reason-label="撤回原因"
      require-password
      :loading="departmentActionLoading"
      :error="departmentActionError"
      @confirm="submitDepartmentAction"
      @cancel="resetDepartmentAction"
    />
    <SensitiveActionDialog
      v-model="correctionReviewVisible"
      :title="pendingCorrectionReview?.decision === 'apply' ? '复核并应用接管更正' : '驳回接管更正'"
      description="主管复核会校验目标修订、余额修订与权限；应用只追加流水和审计，不覆盖原事实。"
      :confirm-text="pendingCorrectionReview?.decision === 'apply' ? '确认应用' : '确认驳回'"
      :confirm-theme="pendingCorrectionReview?.decision === 'apply' ? 'primary' : 'danger'"
      require-reason
      reason-label="复核意见"
      require-password
      :loading="appliedCorrectionReviewing"
      :error="correctionReviewError"
      @confirm="confirmCorrectionReview"
      @cancel="resetCorrectionReview"
    />
    <SensitiveActionDialog
      v-model="leaveDialogVisible"
      title="放弃未保存的接管修改？"
      description="继续后会丢弃当前接管表单、税务事实修订或部门侧中尚未保存的本地修改。"
      confirm-text="放弃并离开"
      confirm-theme="danger"
      @confirm="resolveLeaveDecision(true)"
      @cancel="resolveLeaveDecision(false)"
    />
  </section>
</template>

<script setup lang="ts">
import ContractEntryChoice from "../../components/ContractEntryChoice.vue";

import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import { useTakeoverEvidenceUpload } from "./use-takeover-evidence-upload";
import type { UploadFile } from "tdesign-vue-next";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  abandonContractTakeover,
  applyContractTakeoverBatchAbandonment,
  applyContractTakeoverExcelImport,
  attachContractTakeoverEvidenceFile,
  attachHistoricalPaymentVoucher,
  confirmContractTakeoverContractSide,
  confirmContractTakeoverFinanceSide,
  confirmContractTakeoverChangeBaseline,
  createPrivateFileDownloadTicket,
  downloadPrivateFileByTicket,
  createContractTakeover,
  createContractTakeoverDraftsFromImport,
  downloadContractTakeoverDetailExport,
  downloadContractTakeoverImportTemplate,
  downloadContractTakeoverLedgerExport,
  fetchApprovalDelegationUserOptions,
  fetchContractTakeoverProjectCapability,
  fetchProjects,
  getPrivateFileDownloadTicketCapability,
  getContractTakeover,
  listContractTakeoverImportBatches,
  listHistoricalCompanyEntityCandidates,
  listContractTakeovers,
  precheckContractTakeoverImport,
  previewContractTakeoverBatchAbandonment,
  previewContractTakeoverExcelImport,
  reviewContractTakeoverCorrection,
  returnContractTakeoverForSupplement,
  returnContractTakeoverForFinanceSupplement,
  saveContractTakeoverContractSide,
  saveContractTakeoverFinanceSide,
  submitContractTakeoverCorrection,
  reviewContractTakeoverCompanyEntityCorrection,
  reviewContractTakeoverImportBatch,
  submitContractTakeoverReview,
  submitContractTakeoverCompanyEntityCorrection,
  updateContractTakeover,
  uploadContractTakeoverPrivateFile,
  withdrawContractTakeoverContractSideConfirmation,
  withdrawContractTakeoverFinanceSideConfirmation,
  type ContractInvoiceType,
  type ContractTaxFactSource,
  type ContractTaxMode,
  type ContractTakeoverCorrectionOperation,
  type ContractTakeoverCorrectionScope,
  type ContractTakeoverBatchAbandonmentPreviewReadModel,
  type ContractTakeoverExcelPreviewReadModel,
  type ContractTakeoverImportBatchReadModel,
  type ContractTakeoverImportBatchReviewStatus,
  type ContractTakeoverImportPrecheckReadModel,
  type ContractTakeoverEvidencePurpose,
  type ContractTakeoverHandoverReadModel,
  type ContractLifecycleStatus,
  type ContractTakeoverLevel,
  type ContractTakeoverReadModel,
  type SaveContractTakeoverContractSidePayload,
  type SaveContractTakeoverFinanceSidePayload,
  type HistoricalCompanyEntityCandidateReadModel,
  type ProjectOptionReadModel,
  type UserOptionReadModel
} from "../../api/core-flow-read.api";
import type { ContractTaxFactCurrentReadModel } from "../../api/contract-tax-facts.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import EvidenceFileCards from "../../components/EvidenceFileCards.vue";
import BusinessDraftAction, {
  type BusinessDraftActionRequest
} from "../../components/BusinessDraftAction.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { centsTextToYuanText } from "../../lib/money";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  canConfirmHistoricalContractTakeovers,
  canExportContractSettlementLedger,
  canManageHistoricalContractTakeovers,
  canSubmitHistoricalContractTakeovers,
  canUploadHistoricalPaymentVoucher
} from "../business-readonly-access";
import ContractTaxFactReviewPanel from "./components/ContractTaxFactReviewPanel.vue";
import ContractTakeoverContractSidePanel from "./components/ContractTakeoverContractSidePanel.vue";
import ContractTakeoverCorrectionPanel from "./components/ContractTakeoverCorrectionPanel.vue";
import ContractTakeoverDualConfirmationCard from "./components/ContractTakeoverDualConfirmationCard.vue";
import ContractTakeoverFinanceSidePanel from "./components/ContractTakeoverFinanceSidePanel.vue";
import ContractTakeoverHandoverPanel from "./components/ContractTakeoverHandoverPanel.vue";
import ContractTakeoverOriginalReader from "./components/ContractTakeoverOriginalReader.vue";
import HistoricalCompanyEntityMatchPanel from "./components/HistoricalCompanyEntityMatchPanel.vue";
import {
  buildImportDraftsMessage,
  contractTakeoverPerformanceStatus,
  buildImportPrecheckMessage,
  buildTakeoverConfirmationSummary,
  buildTakeoverPostConfirmationChecklist,
  contractTakeoverRouteSelection,
  createContractTakeoverSelectionRequestOwner,
  canConfirmHistoricalChangeBaseline,
  canReturnTakeoverForSupplement,
  canReturnTakeoverForFinanceSupplement,
  canEditTakeover,
  canSubmitTakeoverReview,
  centsToYuanText,
  companyEntityMatchOptionLabel,
  contractTakeoverColumns,
  formatTakeoverDate,
  importPrecheckRowStatusLabel,
  historicalChangeBaselineView,
  historicalPaymentVoucherUploadDisabledReason,
  invoiceTypeLabel,
  invoiceTypeOptions,
  lifecycleStatusLabel,
  lifecycleStatusOptions,
  normalizeHistoricalPricingItems,
  normalizeOptionalTaxRate,
  normalizeTakeoverDirectPaymentStages,
  parseContractTakeoverImportPrecheckRows,
  takeoverActionDisabledReason,
  takeoverBatchAbandonmentDisabledReason,
  takeoverDepartmentAccess,
  takeoverEvidenceUploadDisabledReason,
  takeoverFinanceBasisStatus,
  takeoverOperationSections,
  takeoverPostConfirmationVerificationView,
  takeoverResponsibleUserText,
  takeoverResponsibleUserOptions,
  takeoverWorkbenchSteps,
  takeoverContractTypeOptions,
  toContractTakeoverTableRow,
  takeoverStatusLabel,
  taxFactSourceLabel,
  taxFactSourceOptions,
  taxModeLabel,
  taxModeOptions,
  yuanToCents,
  type HistoricalPricingItemDraft,
  type TakeoverContractTypeKey,
  type TakeoverDirectPaymentStageDraft,
  type ContractTakeoverTableRow,
  type ContractTakeoverTone
} from "./contract-takeover.config";
import {
  beginTakeoverSideSave,
  completeTakeoverSideSave,
  createTakeoverSideSaveState,
  failTakeoverSideSave,
  replaceTakeoverSideModel,
  type TakeoverSideSaveState
} from "./contract-takeover-side-save.state";

async function createContractTakeoverWithCapability(
  projectId: string,
  body: Parameters<typeof createContractTakeover>[1]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("create_takeover");
  if (!operationAllowed) throw new Error("当前用户不能新建历史合同接管");
  return createContractTakeover(projectId, body);
}

async function precheckContractTakeoverImportWithCapability(
  projectId: string,
  body: Parameters<typeof precheckContractTakeoverImport>[1]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("precheck_import");
  if (!operationAllowed) throw new Error("当前用户不能预检历史合同导入");
  return precheckContractTakeoverImport(projectId, body);
}

async function createContractTakeoverDraftsFromImportWithCapability(
  projectId: string,
  body: Parameters<typeof createContractTakeoverDraftsFromImport>[1]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("create_import_drafts");
  if (!operationAllowed) throw new Error("当前用户不能生成历史合同接管草稿");
  return createContractTakeoverDraftsFromImport(projectId, body);
}

async function previewContractTakeoverExcelImportWithCapability(
  projectId: string,
  fileId: string
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("preview_excel_import");
  if (!operationAllowed) throw new Error("当前用户不能预览历史合同导入");
  return previewContractTakeoverExcelImport(projectId, fileId);
}

async function applyContractTakeoverExcelImportWithCapability(
  projectId: string,
  body: Parameters<typeof applyContractTakeoverExcelImport>[1]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("apply_excel_import");
  if (!operationAllowed) throw new Error("当前用户不能应用历史合同导入");
  return applyContractTakeoverExcelImport(projectId, body);
}

async function reviewContractTakeoverImportBatchWithCapability(
  projectId: string,
  batchId: string,
  body: Parameters<typeof reviewContractTakeoverImportBatch>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("review_import_batch");
  if (!operationAllowed) throw new Error("当前用户不能复核历史合同导入批次");
  return reviewContractTakeoverImportBatch(projectId, batchId, body);
}

async function previewContractTakeoverBatchAbandonmentWithCapability(
  projectId: string,
  batchId: string
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "preview_batch_abandonment"
  );
  if (!operationAllowed) throw new Error("当前用户不能预览接管批次清理");
  return previewContractTakeoverBatchAbandonment(projectId, batchId);
}

async function applyContractTakeoverBatchAbandonmentWithCapability(
  projectId: string,
  batchId: string,
  body: Parameters<typeof applyContractTakeoverBatchAbandonment>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "apply_batch_abandonment"
  );
  if (!operationAllowed) throw new Error("当前用户不能清理接管批次");
  return applyContractTakeoverBatchAbandonment(projectId, batchId, body);
}

async function uploadContractTakeoverPrivateFileWithCapability(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("upload_takeover_file");
  if (!operationAllowed) throw new Error("当前用户不能上传历史合同接管文件");
  return uploadContractTakeoverPrivateFile(projectId, file, fileName, idempotencyKey);
}

async function updateContractTakeoverWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof updateContractTakeover>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("update_takeover");
  if (!operationAllowed) throw new Error("当前用户不能修改历史合同接管草稿");
  return updateContractTakeover(projectId, takeoverId, body);
}

async function abandonContractTakeoverWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof abandonContractTakeover>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("abandon_takeover");
  if (!operationAllowed) throw new Error("当前用户不能放弃历史合同接管草稿");
  return abandonContractTakeover(projectId, takeoverId, body);
}

async function submitContractTakeoverReviewWithCapability(
  projectId: string,
  takeoverId: string
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("submit_review");
  if (!operationAllowed) throw new Error("当前用户不能提交历史合同接管复核");
  return submitContractTakeoverReview(projectId, takeoverId);
}

async function returnContractTakeoverForSupplementWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof returnContractTakeoverForSupplement>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("return_for_supplement");
  if (!operationAllowed) throw new Error("当前用户不能退回历史合同接管补充");
  return returnContractTakeoverForSupplement(projectId, takeoverId, body);
}

async function returnContractTakeoverForFinanceSupplementWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof returnContractTakeoverForFinanceSupplement>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("return_finance_for_supplement");
  if (!operationAllowed) throw new Error("当前用户不能驳回财务核对");
  return returnContractTakeoverForFinanceSupplement(projectId, takeoverId, body);
}

async function confirmContractTakeoverChangeBaselineWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof confirmContractTakeoverChangeBaseline>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("confirm_change_baseline");
  if (!operationAllowed) throw new Error("当前用户不能确认历史变更基线");
  return confirmContractTakeoverChangeBaseline(projectId, takeoverId, body);
}

async function attachContractTakeoverEvidenceFileWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof attachContractTakeoverEvidenceFile>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_contract_evidence");
  if (!operationAllowed) throw new Error("当前用户不能绑定合同侧接管资料");
  return attachContractTakeoverEvidenceFile(projectId, takeoverId, body);
}

async function attachHistoricalPaymentVoucherWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof attachHistoricalPaymentVoucher>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("attach_payment_voucher");
  if (!operationAllowed) throw new Error("当前用户不能绑定历史付款凭证");
  return attachHistoricalPaymentVoucher(projectId, takeoverId, body);
}

async function saveContractTakeoverContractSideWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof saveContractTakeoverContractSide>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("save_contract_side");
  if (!operationAllowed) throw new Error("当前用户不能保存合同侧接管事实");
  return saveContractTakeoverContractSide(projectId, takeoverId, body);
}

async function saveContractTakeoverFinanceSideWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof saveContractTakeoverFinanceSide>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("save_finance_side");
  if (!operationAllowed) throw new Error("当前用户不能保存财务侧接管事实");
  return saveContractTakeoverFinanceSide(projectId, takeoverId, body);
}

async function confirmContractTakeoverContractSideWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof confirmContractTakeoverContractSide>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("confirm_contract_side");
  if (!operationAllowed) throw new Error("当前用户不能确认合同侧接管事实");
  return confirmContractTakeoverContractSide(projectId, takeoverId, body);
}

async function confirmContractTakeoverFinanceSideWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof confirmContractTakeoverFinanceSide>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("confirm_finance_side");
  if (!operationAllowed) throw new Error("当前用户不能确认财务侧接管事实");
  return confirmContractTakeoverFinanceSide(projectId, takeoverId, body);
}

async function withdrawContractTakeoverContractSideConfirmationWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof withdrawContractTakeoverContractSideConfirmation>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "withdraw_contract_side_confirmation"
  );
  if (!operationAllowed) throw new Error("当前用户不能撤回合同侧确认");
  return withdrawContractTakeoverContractSideConfirmation(projectId, takeoverId, body);
}

async function withdrawContractTakeoverFinanceSideConfirmationWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof withdrawContractTakeoverFinanceSideConfirmation>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "withdraw_finance_side_confirmation"
  );
  if (!operationAllowed) throw new Error("当前用户不能撤回财务侧确认");
  return withdrawContractTakeoverFinanceSideConfirmation(projectId, takeoverId, body);
}

async function submitContractTakeoverCorrectionWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof submitContractTakeoverCorrection>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("submit_correction");
  if (!operationAllowed) throw new Error("当前用户不能提交接管更正");
  return submitContractTakeoverCorrection(projectId, takeoverId, body);
}

async function reviewContractTakeoverCorrectionWithCapability(
  projectId: string,
  takeoverId: string,
  correctionId: string,
  body: Parameters<typeof reviewContractTakeoverCorrection>[3]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("review_correction");
  if (!operationAllowed) throw new Error("当前用户不能复核接管更正");
  return reviewContractTakeoverCorrection(projectId, takeoverId, correctionId, body);
}

async function submitContractTakeoverCompanyEntityCorrectionWithCapability(
  projectId: string,
  takeoverId: string,
  body: Parameters<typeof submitContractTakeoverCompanyEntityCorrection>[2]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "submit_company_entity_correction"
  );
  if (!operationAllowed) throw new Error("当前用户不能提交历史主体匹配更正");
  return submitContractTakeoverCompanyEntityCorrection(projectId, takeoverId, body);
}

async function reviewContractTakeoverCompanyEntityCorrectionWithCapability(
  projectId: string,
  takeoverId: string,
  correctionId: string,
  body: Parameters<typeof reviewContractTakeoverCompanyEntityCorrection>[3]
) {
  const capability = await fetchContractTakeoverProjectCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史合同接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "review_company_entity_correction"
  );
  if (!operationAllowed) throw new Error("当前用户不能复核历史主体匹配更正");
  return reviewContractTakeoverCompanyEntityCorrection(
    projectId,
    takeoverId,
    correctionId,
    body
  );
}

async function createContractTakeoverFileDownloadTicketWithCapability(
  fileId: string,
  body: Parameters<typeof createPrivateFileDownloadTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前用户不能下载该历史合同接管文件");
  return createPrivateFileDownloadTicket(fileId, body);
}

type MoneyFieldKey =
  | "historicalSettledYuan"
  | "historicalApprovalPendingPaymentYuan"
  | "historicalApprovedPendingPaymentYuan"
  | "historicalPaidYuan"
  | "historicalProxyPaidYuan"
  | "historicalAdvancePaidYuan"
  | "historicalAdvanceDeductedYuan"
  | "historicalRetentionWithheldYuan"
  | "historicalRetentionReleasedYuan"
  | "otherConfirmedOccupancyYuan";

interface CreateFormState extends Record<MoneyFieldKey, string> {
  code: string;
  name: string;
  counterparty: string;
  companyEntityId: string;
  companyEntityName: string;
  contractTypeKey: TakeoverContractTypeKey | "";
  amountYuan: string;
  invoiceType: ContractInvoiceType | "";
  taxMode: ContractTaxMode;
  defaultTaxRatePercent: string;
  taxFactSource: ContractTaxFactSource | "";
  taxFactExplanation: string;
  pricingItems: HistoricalPricingItemDraft[];
  signedAt: string;
  takeoverCutoffDate: string;
  takeoverLevel: ContractTakeoverLevel;
  relationship: "inside" | "outside" | "upward";
  frameworkNoTotal: boolean;
  lifecycleStatus: ContractLifecycleStatus;
  paymentTermsOriginalText: string;
  paymentStages: TakeoverDirectPaymentStageDraft[];
  balanceSourceSummary: string;
  evidenceSummary: string;
  responsibleUserId: string;
  takeoverLevelAdjustmentReason: string;
  reviewComment: string;
  acceptanceConclusion: string;
}

interface ImportBatchFormState {
  takeoverCutoffDate: string;
  responsibleUserId: string;
  reviewComment: string;
  acceptanceConclusion: string;
}

interface CompanyEntityCorrectionFormState {
  targetCompanyEntityId: string;
  reason: string;
  responsibleUserId: string;
  currentPassword: string;
}

type ContractSideFormModel = Omit<
  SaveContractTakeoverContractSidePayload,
  "idempotencyKey" | "expectedRevision"
>;

type FinanceSidePaymentForm =
  SaveContractTakeoverFinanceSidePayload["payments"][number] & {
    allocations?: Array<{
      id: string;
      allocationType: string;
      amountCents: string;
    }>;
  };

type FinanceSideFormModel = Omit<
  SaveContractTakeoverFinanceSidePayload,
  "idempotencyKey" | "expectedRevision" | "payments"
> & {
  payments: FinanceSidePaymentForm[];
};

type DepartmentSide = "contract" | "finance";
type DepartmentConfirmationAction = "confirm" | "withdraw";

const moneyFields: Array<{ key: MoneyFieldKey; label: string }> = [
  { key: "historicalSettledYuan", label: "历史累计结算" },
  { key: "historicalApprovalPendingPaymentYuan", label: "历史审批中付款" },
  { key: "historicalApprovedPendingPaymentYuan", label: "历史已批待付" },
  { key: "historicalPaidYuan", label: "历史累计已付" },
  { key: "historicalProxyPaidYuan", label: "历史总包代付" },
  { key: "historicalAdvancePaidYuan", label: "历史预付款已付" },
  { key: "historicalAdvanceDeductedYuan", label: "历史预付款已扣回" },
  { key: "historicalRetentionWithheldYuan", label: "历史质保金扣留" },
  { key: "historicalRetentionReleasedYuan", label: "历史质保金释放" },
  { key: "otherConfirmedOccupancyYuan", label: "其他确认占用" }
];

const takeoverRelationshipOptions = [
  { value: "inside", label: "表内" },
  { value: "outside", label: "表外" },
  { value: "upward", label: "对上" }
];
const additionalTakeoverMoneyFields = moneyFields.filter((field) => field.key !== "historicalSettledYuan");

const router = useRouter();
const route = useRoute();
const takeoverSelectionRequestOwner = createContractTakeoverSelectionRequestOwner();
const auth = useAuthStore();
const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const canManageTakeovers = computed(() =>
  canManageHistoricalContractTakeovers(roleKeys.value)
);
const canSubmitCompanyEntityCorrections = computed(() =>
  roleKeys.value.includes("contract_staff")
);
const canSubmitTakeovers = computed(() =>
  canSubmitHistoricalContractTakeovers(roleKeys.value)
);
const canConfirmTakeovers = computed(() =>
  canConfirmHistoricalContractTakeovers(roleKeys.value)
);
const canUploadHistoricalPaymentVouchers = computed(() =>
  canUploadHistoricalPaymentVoucher(roleKeys.value)
);
const canExportTakeovers = computed(() =>
  canExportContractSettlementLedger(roleKeys.value)
);
const projects = ref<ProjectOptionReadModel[]>([]);
const responsibleUsers = ref<UserOptionReadModel[]>([]);
const takeovers = ref<ContractTakeoverReadModel[]>([]);
const companyEntityCandidates = ref<HistoricalCompanyEntityCandidateReadModel[]>([]);
const importBatches = ref<ContractTakeoverImportBatchReadModel[]>([]);
const selectedProjectId = ref("");
const lastValidProjectId = ref("");
const selectedTakeoverId = ref("");
const takeoverHandover = ref<ContractTakeoverHandoverReadModel | null>(null);
const selectedContractId = computed(() => {
  const handover = takeoverHandover.value;
  return handover?.takeoverId === selectedTakeoverId.value && handover.projectId === selectedProjectId.value
    ? handover.contractId : "";
});
const loadingProjects = ref(false);
const loadingTakeovers = ref(false);
const loadingCompanyEntityCandidates = ref(false);
const creating = ref(false);
const submittingReview = ref(false);
const prechecking = ref(false);
const generatingImportDrafts = ref(false);
const templateDownloading = ref(false);
const ledgerExporting = ref(false);
const detailExporting = ref(false);
const excelPreviewing = ref(false);
const excelApplying = ref(false);
const reviewingImportBatchAction = ref("");
const batchAbandonPreviewing = ref(false);
const batchAbandonApplying = ref(false);
const batchAbandonVisible = ref(false);
const batchAbandonError = ref("");
const batchAbandonTargetId = ref("");
const batchAbandonPreview = ref<ContractTakeoverBatchAbandonmentPreviewReadModel | null>(null);
const batchAbandonDisabledReason = computed(() =>
  batchAbandonPreview.value
    ? takeoverBatchAbandonmentDisabledReason(batchAbandonPreview.value)
    : ""
);
const editingTakeoverId = ref("");
const supplementReturning = ref(false);
const evidenceDownloading = ref(false);
const appliedCorrectionSubmitting = ref(false);
const appliedCorrectionReviewing = ref(false);
const companyEntityCorrectionSubmitting = ref(false);
const companyEntityCorrectionReviewingId = ref("");
const companyEntityCorrectionReviewVisible = ref(false);
const companyEntityCorrectionReviewDecision = ref<"approve" | "reject">("approve");
const companyEntityCorrectionReviewTargetId = ref("");
const companyEntityCorrectionReviewError = ref("");
const entryRelationship = ref<"inside" | "outside" | "upward">("inside");
const showCreateForm = ref(false);
const takeoverView = ref<"form" | "progress">("form");
const takeoverMainTab = ref<"ledger" | "batches">("ledger");

function onClickTakeoverStep(index: number) {
  const section = takeoverOperationSections[index];
  if (!section) return;
  if (section.id === "takeover-step-ready") {
    takeoverMainTab.value = "batches";
  } else {
    takeoverMainTab.value = "ledger";
  }
  void focusTakeoverSection(section.id);
}
const originalInputRef = ref<HTMLInputElement | null>(null);
const draftOriginal = useTakeoverEvidenceUpload();
const createFormBaseline = ref("");
const taxFactDirty = ref(false);
const leaveDialogVisible = ref(false);
let resolvePendingLeave: ((decision: boolean) => void) | null = null;
const showPrecheckPanel = ref(false);
const supplementReturnVisible = ref(false);
const supplementReturnSide = ref<"supervisor" | "finance">("supervisor");
const supplementReturnError = ref("");
const supplementReturnTarget = ref<ContractTakeoverReadModel | null>(null);
const importBatchReviewVisible = ref(false);
const evidenceDownloadConfirmVisible = ref(false);
const evidenceDownloadConfirmError = ref("");
const correctionAttachmentDownloadVisible = ref(false);
const correctionAttachmentDownloadFileId = ref("");
const correctionAttachmentDownloadFileName = ref("");
const correctionAttachmentDownloadError = ref("");
const correctionAttachmentDownloading = ref(false);
const departmentActionVisible = ref(false);
const departmentActionLoading = ref(false);
const departmentActionError = ref("");
const departmentAction = ref<{
  side: DepartmentSide;
  action: DepartmentConfirmationAction;
} | null>(null);
const correctionReviewVisible = ref(false);
const correctionReviewError = ref("");
const pendingCorrectionReview = ref<{
  correctionId: string;
  decision: "apply" | "reject";
} | null>(null);
const changeBaselineVisible = ref(false);
const changeBaselineSubmitting = ref(false);
const changeBaselineError = ref("");
const changeBaselineTargetId = ref("");
const changeBaselineForm = reactive({
  originalSignedAmountYuan: "",
  preTakeoverPositiveIncreaseYuan: ""
});
let changeBaselineRequestToken = 0;
const pendingImportBatchReview = ref<{
  batch: ContractTakeoverImportBatchReadModel;
  status: ContractTakeoverImportBatchReviewStatus;
} | null>(null);
const evidencePurpose = ref<ContractTakeoverEvidencePurpose>("historical_contract_scan");
const evidenceUpload = useTakeoverEvidenceUpload();
const { file: evidenceFile, busy: evidenceUploading, error: evidenceUploadError, success: evidenceUploadSuccess } = evidenceUpload;
const evidenceInputRef = ref<HTMLInputElement | null>(null);
const historicalPaymentVoucherUpload = useTakeoverEvidenceUpload();
const { file: historicalPaymentVoucherFile, busy: historicalPaymentVoucherUploading, error: historicalPaymentVoucherUploadError, success: historicalPaymentVoucherUploadSuccess } = historicalPaymentVoucherUpload;
const historicalPaymentVoucherInputRef = ref<HTMLInputElement | null>(null);
const evidenceDownloadFileId = ref("");
const companyEntityCorrectionFiles = ref<UploadFile[]>([]);
const message = ref("");
const messageTone = ref<"success" | "danger" | "default">("default");
const createForm = reactive<CreateFormState>(createEmptyForm());
const importBatchForm = reactive<ImportBatchFormState>(createEmptyImportBatchForm());
const companyEntityCorrectionForm = reactive<CompanyEntityCorrectionFormState>(
  createEmptyCompanyEntityCorrectionForm()
);
const contractSideState = ref<TakeoverSideSaveState<ContractSideFormModel> | null>(null);
const financeSideState = ref<TakeoverSideSaveState<FinanceSideFormModel> | null>(null);
const contractSideStatus = ref("");
const financeSideStatus = ref("");
let contractSideSaveTimer: ReturnType<typeof setTimeout> | null = null;
let financeSideSaveTimer: ReturnType<typeof setTimeout> | null = null;
const hasUnsavedTakeoverChanges = computed(() =>
  (showCreateForm.value && Boolean(createFormBaseline.value) &&
    (Boolean(draftOriginal.file.value) || JSON.stringify(createForm) !== createFormBaseline.value)) ||
  taxFactDirty.value ||
  Boolean(contractSideState.value?.dirty) ||
  Boolean(financeSideState.value?.dirty)
);
const takeoverLeaveGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedTakeoverChanges,
  confirmLeave: async () => {
    await flushEditableDepartmentSides();
    if (!hasUnsavedTakeoverChanges.value) return true;
    return new Promise<boolean>((resolve) => {
    resolvePendingLeave?.(false);
    resolvePendingLeave = resolve;
    leaveDialogVisible.value = true;
    });
  }
});

function syncCreateFormBaseline() {
  createFormBaseline.value = JSON.stringify(createForm);
}

function resolveLeaveDecision(decision: boolean) {
  leaveDialogVisible.value = false;
  const resolve = resolvePendingLeave;
  resolvePendingLeave = null;
  resolve?.(decision);
}

function closeCreateForm() {
  removeDraftOriginal();
  editingTakeoverId.value = "";
  resetCreateForm();
  syncCreateFormBaseline();
  showCreateForm.value = false;
}

function contractSideModelFromTakeover(
  takeover: ContractTakeoverReadModel
): ContractSideFormModel {
  const side = takeover.contractSide;
  if (side) {
    return {
      signedAt: side.signedAt.slice(0, 10),
      performanceStatus: side.performanceStatus,
      historicalSettledCents: side.historicalSettledCents,
      settlementEvidenceSummary: side.settlementEvidenceSummary ?? "",
      settlementEvidenceFileIds: [...side.settlementEvidenceFileIds],
      paymentTerms: {
        originalText: side.paymentTerms.originalText,
        stages: side.paymentTerms.stages.map((stage) => ({ ...stage }))
      },
      contractFacts: { ...side.contractFacts }
    };
  }

  const recordedSettlement = String(takeover.historicalSettledCents);
  const historicalSettledCents = takeover.takeoverLevel === "NONE" && recordedSettlement === "0"
    ? ""
    : recordedSettlement;
  return {
    signedAt: takeover.signedAt.slice(0, 10),
    performanceStatus: contractTakeoverPerformanceStatus(takeover.lifecycleStatus),
    historicalSettledCents,
    settlementEvidenceSummary: takeover.evidenceSummary ?? "",
    settlementEvidenceFileIds: takeover.evidenceFiles
      .filter((file) => file.purpose === "historical_settlement_ledger")
      .map((file) => file.fileId),
    paymentTerms: {
      originalText: takeover.paymentTermsOriginalText,
      stages: (takeover.paymentStages ?? []).map((stage) => ({
        name: stage.name,
        ...(stage.ratioBps === null ? {} : { ratioBps: stage.ratioBps }),
        ...(stage.fixedAmountCents === null
          ? {}
          : { fixedAmountCents: String(stage.fixedAmountCents) }),
        dueDays: stage.dueDays,
        requiresInvoice: stage.requiresInvoice,
        allowsEarlyPayment: stage.allowsEarlyPayment,
        allowsInstallments: stage.allowsInstallments
      }))
    },
    contractFacts: {
      contractNo: takeover.contractNo,
      contractName: takeover.contractName,
      contractTypeKey: takeover.contractTypeKey ?? "generic_contract",
      counterparty: takeover.counterparty,
      originalAmountCents: String(takeover.amountCents),
      ...(takeover.takeoverCutoffDate
        ? { settlementCutoffDate: takeover.takeoverCutoffDate.slice(0, 10) }
        : {}),
      zeroSettlementDeclared: historicalSettledCents === "0",
      ...(historicalSettledCents === "0"
        ? { zeroSettlementBasis: takeover.balanceSourceSummary ?? "历史台账核对为零" }
        : {})
    }
  };
}

function financeSideModelFromTakeover(
  takeover: ContractTakeoverReadModel
): FinanceSideFormModel | null {
  const contractSide = takeover.contractSide;
  if (!contractSide) return null;
  const side = takeover.financeSide;
  if (!side) {
    return {
      basedOnContractRevision: contractSide.revision,
      basedOnFinanceBasisRevision: contractSide.financeBasisRevision,
      zeroPaymentDeclared: takeover.takeoverLevel !== "NONE",
      payments: []
    };
  }
  return {
    basedOnContractRevision: side.basedOnContractRevision,
    basedOnFinanceBasisRevision: side.basedOnFinanceBasisRevision,
    zeroPaymentDeclared: side.zeroPaymentDeclared,
    ...(side.excessTreatment ? { excessTreatment: side.excessTreatment } : {}),
    ...(side.excessReason ? { excessReason: side.excessReason } : {}),
    ...(side.excessEvidenceFileIds.length
      ? { excessEvidenceFileIds: [...side.excessEvidenceFileIds] }
      : {}),
    payments: side.payments.map((payment) => ({
      rowKey: payment.rowKey,
      amountCents: payment.amountCents,
      paidAt: payment.paidAt.slice(0, 10),
      ...(payment.payerName ? { payerName: payment.payerName } : {}),
      ...(payment.payeeName ? { payeeName: payment.payeeName } : {}),
      ...(payment.bankReference ? { bankReference: payment.bankReference } : {}),
      ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
      ...(payment.note ? { note: payment.note } : {}),
      voucherFileIds: [...payment.voucherFileIds],
      allocations: payment.allocations.map((allocation) => ({
        id: allocation.id,
        allocationType: allocation.allocationType,
        amountCents: allocation.amountCents
      }))
    }))
  };
}

function initializeDepartmentStates(takeover: ContractTakeoverReadModel) {
  clearDepartmentSaveTimers();
  contractSideState.value = createTakeoverSideSaveState(
    contractSideModelFromTakeover(takeover),
    takeover.contractSide?.revision ?? 0
  );
  const financeModel = financeSideModelFromTakeover(takeover);
  financeSideState.value = financeModel
    ? createTakeoverSideSaveState(financeModel, takeover.financeSide?.revision ?? 0)
    : null;
  contractSideStatus.value = takeover.contractSide
    ? `合同侧已保存于 ${formatTakeoverDate(takeover.contractSide.updatedAt)}`
    : "等待合同岗首次保存";
  financeSideStatus.value = takeover.financeSide
    ? `财务侧已保存于 ${formatTakeoverDate(takeover.financeSide.updatedAt)}`
    : "等待财务岗首次保存";
}

function clearDepartmentSaveTimers() {
  if (contractSideSaveTimer) clearTimeout(contractSideSaveTimer);
  if (financeSideSaveTimer) clearTimeout(financeSideSaveTimer);
  contractSideSaveTimer = null;
  financeSideSaveTimer = null;
}

function resetDepartmentStates() {
  clearDepartmentSaveTimers();
  contractSideState.value = null;
  financeSideState.value = null;
  contractSideStatus.value = "";
  financeSideStatus.value = "";
}

function updateContractSideModel(model: ContractSideFormModel) {
  const state = contractSideState.value;
  if (!state || !departmentAccess.value.canEditContract) return;
  replaceTakeoverSideModel(state, model);
  contractSideStatus.value = "合同侧有未保存修改";
  scheduleContractSideSave();
}

function updateFinanceSideModel(model: FinanceSideFormModel) {
  const state = financeSideState.value;
  const contractSide = selectedRow.value?.takeover.contractSide;
  if (!state || !contractSide || !departmentAccess.value.canEditFinance) return;
  const nextModel =
    financeBasisStatus.value.status === "contract_revision_advanced"
      ? {
          ...model,
          basedOnContractRevision: contractSide.revision,
          basedOnFinanceBasisRevision: contractSide.financeBasisRevision
        }
      : model;
  replaceTakeoverSideModel(state, nextModel);
  financeSideStatus.value = "财务侧有未保存修改";
  scheduleFinanceSideSave();
}

function scheduleContractSideSave() {
  if (contractSideSaveTimer) clearTimeout(contractSideSaveTimer);
  contractSideSaveTimer = setTimeout(() => {
    contractSideSaveTimer = null;
    void saveContractSide();
  }, 2_000);
}

function scheduleFinanceSideSave() {
  if (financeSideSaveTimer) clearTimeout(financeSideSaveTimer);
  financeSideSaveTimer = setTimeout(() => {
    financeSideSaveTimer = null;
    void saveFinanceSide();
  }, 2_000);
}

function financeSavePayments(payments: FinanceSidePaymentForm[]) {
  return payments.map((payment) => ({
    rowKey: payment.rowKey,
    amountCents: payment.amountCents,
    paidAt: payment.paidAt,
    ...(payment.payerName ? { payerName: payment.payerName } : {}),
    ...(payment.payeeName ? { payeeName: payment.payeeName } : {}),
    ...(payment.bankReference ? { bankReference: payment.bankReference } : {}),
    ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
    ...(payment.note ? { note: payment.note } : {}),
    voucherFileIds: [...payment.voucherFileIds]
  }));
}

function isRetryableSideSaveError(error: unknown) {
  if (error instanceof TypeError) return true;
  const text = String(error);
  return /network|fetch|timeout|temporarily unavailable|网络|超时/u.test(text);
}

async function refreshDepartmentDetail(takeoverId: string) {
  const projectId = selectedProjectId.value;
  if (!projectId || selectedTakeoverId.value !== takeoverId) return;
  const detail = await getContractTakeover(projectId, takeoverId);
  if (selectedTakeoverId.value !== takeoverId) return;
  takeovers.value = takeovers.value.map((item) => (item.id === detail.id ? detail : item));
  resetEvidenceDownloadForm(detail);
  if (!contractSideState.value?.dirty && !contractSideState.value?.saving) {
    contractSideState.value = createTakeoverSideSaveState(
      contractSideModelFromTakeover(detail),
      detail.contractSide?.revision ?? 0
    );
  }
  if (!financeSideState.value?.dirty && !financeSideState.value?.saving) {
    const financeModel = financeSideModelFromTakeover(detail);
    financeSideState.value = financeModel
      ? createTakeoverSideSaveState(financeModel, detail.financeSide?.revision ?? 0)
      : null;
  }
}

function validSideAmount(value: unknown): boolean {
  return typeof value === "string" && /^\d+$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n;
}

async function saveContractSide(
  projectId = selectedProjectId.value,
  takeoverId = selectedTakeoverId.value
): Promise<boolean> {
  const state = contractSideState.value;
  if (!state?.dirty) return true;
  if (!projectId || !takeoverId || !departmentAccess.value.canEditContract) return false;
  if (![state.model.contractFacts.originalAmountCents, state.model.historicalSettledCents].every(validSideAmount)) {
    contractSideStatus.value = "请补全元金额，最多保留两位小数；当前输入尚未保存";
    return false;
  }
  const attempt = beginTakeoverSideSave(state, () => crypto.randomUUID());
  contractSideStatus.value = "合同侧保存中…";
  try {
    const result = await saveContractTakeoverContractSideWithCapability(projectId, takeoverId, {
      idempotencyKey: attempt.idempotencyKey,
      expectedRevision: attempt.expectedRevision,
      ...attempt.model
    });
    completeTakeoverSideSave(state, attempt, result.revision);
    contractSideStatus.value = state.dirty
      ? "合同侧已保存上一版，继续保存新输入"
      : "合同侧已自动保存";
    if (selectedProjectId.value === projectId && selectedTakeoverId.value === takeoverId) {
      await refreshDepartmentDetail(takeoverId);
    }
    if (state.dirty) scheduleContractSideSave();
    return true;
  } catch (error) {
    const retryable = isRetryableSideSaveError(error);
    failTakeoverSideSave(state, attempt, retryable);
    contractSideStatus.value = formatUnknownApiError(error, "合同侧保存失败，已保留当前输入");
    if (retryable) scheduleContractSideSave();
    return false;
  }
}

async function saveFinanceSide(
  projectId = selectedProjectId.value,
  takeoverId = selectedTakeoverId.value
): Promise<boolean> {
  const state = financeSideState.value;
  if (!state?.dirty) return true;
  if (!projectId || !takeoverId || !departmentAccess.value.canEditFinance) return false;
  if (!state.model.payments.every((payment) => validSideAmount(payment.amountCents))) {
    financeSideStatus.value = "请补全每笔实付的元金额，最多保留两位小数；当前输入尚未保存";
    return false;
  }
  const attempt = beginTakeoverSideSave(state, () => crypto.randomUUID());
  financeSideStatus.value = "财务侧保存中…";
  try {
    const result = await saveContractTakeoverFinanceSideWithCapability(projectId, takeoverId, {
      idempotencyKey: attempt.idempotencyKey,
      expectedRevision: attempt.expectedRevision,
      ...attempt.model,
      payments: financeSavePayments(attempt.model.payments)
    });
    completeTakeoverSideSave(state, attempt, result.revision);
    financeSideStatus.value = state.dirty
      ? "财务侧已保存上一版，继续保存新输入"
      : "财务侧已自动保存";
    if (selectedProjectId.value === projectId && selectedTakeoverId.value === takeoverId) {
      await refreshDepartmentDetail(takeoverId);
    }
    if (state.dirty) scheduleFinanceSideSave();
    return true;
  } catch (error) {
    const retryable = isRetryableSideSaveError(error);
    failTakeoverSideSave(state, attempt, retryable);
    const errorText = formatUnknownApiError(error, "财务侧保存失败");
    financeSideStatus.value =
      /依据|基线|revision|修订|冲突/u.test(errorText)
        ? `财务依据已过期；已保留当前财务侧输入。${errorText}`
        : `${errorText}；已保留当前财务侧输入`;
    if (retryable) scheduleFinanceSideSave();
    return false;
  }
}

async function flushEditableDepartmentSides(
  projectId = selectedProjectId.value,
  takeoverId = selectedTakeoverId.value
): Promise<boolean> {
  if (contractSideSaveTimer) {
    clearTimeout(contractSideSaveTimer);
    contractSideSaveTimer = null;
  }
  if (financeSideSaveTimer) {
    clearTimeout(financeSideSaveTimer);
    financeSideSaveTimer = null;
  }
  const contractSaved =
    !contractSideState.value?.dirty ||
    !departmentAccess.value.canEditContract ||
    await saveContractSide(projectId, takeoverId);
  const financeSaved =
    !financeSideState.value?.dirty ||
    !departmentAccess.value.canEditFinance ||
    await saveFinanceSide(projectId, takeoverId);
  return contractSaved && financeSaved;
}

async function uploadContractSideEvidence(file: File) {
  const projectId = selectedProjectId.value;
  const state = contractSideState.value;
  if (!projectId || !state || !departmentAccess.value.canEditContract) return;
  try {
    const uploaded = await uploadContractTakeoverPrivateFileWithCapability(
      projectId,
      file,
      file.name
    );
    updateContractSideModel({
      ...state.model,
      settlementEvidenceFileIds: [
        ...new Set([...state.model.settlementEvidenceFileIds, uploaded.id])
      ]
    });
    setMessage("结算依据已上传，合同侧将在两秒内自动保存", "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "上传结算依据失败"), "danger");
  }
}

async function uploadFinancePaymentVoucher(payload: { rowKey: string; file: File }) {
  const projectId = selectedProjectId.value;
  const state = financeSideState.value;
  if (!projectId || !state || !departmentAccess.value.canEditFinance) return;
  try {
    const uploaded = await uploadContractTakeoverPrivateFileWithCapability(
      projectId,
      payload.file,
      payload.file.name
    );
    updateFinanceSideModel({
      ...state.model,
      payments: state.model.payments.map((payment) =>
        payment.rowKey === payload.rowKey
          ? {
              ...payment,
              voucherFileIds: [...new Set([...payment.voucherFileIds, uploaded.id])]
            }
          : payment
      )
    });
    setMessage("付款凭证已上传，财务侧将在两秒内自动保存", "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "上传付款凭证失败"), "danger");
  }
}

async function uploadFinanceExcessEvidence(file: File) {
  const projectId = selectedProjectId.value;
  const state = financeSideState.value;
  if (!projectId || !state || !departmentAccess.value.canEditFinance) return;
  try {
    const uploaded = await uploadContractTakeoverPrivateFileWithCapability(
      projectId,
      file,
      file.name
    );
    updateFinanceSideModel({
      ...state.model,
      excessEvidenceFileIds: [
        ...new Set([...(state.model.excessEvidenceFileIds ?? []), uploaded.id])
      ]
    });
    setMessage("超额分类依据已上传，财务侧将在两秒内自动保存", "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "上传超额分类依据失败"), "danger");
  }
}

async function reloadFinanceBasisPreservingInput() {
  const projectId = selectedProjectId.value;
  const takeoverId = selectedTakeoverId.value;
  const state = financeSideState.value;
  if (!projectId || !takeoverId || !state || !departmentAccess.value.canEditFinance) return;
  try {
    const detail = await getContractTakeover(projectId, takeoverId);
    if (selectedProjectId.value !== projectId || selectedTakeoverId.value !== takeoverId) return;
    const contractSide = detail.contractSide;
    if (!contractSide) {
      throw new Error("合同侧尚未建立独立事实，不能刷新财务依据");
    }
    const preservedModel: FinanceSideFormModel = {
      ...state.model,
      basedOnContractRevision: contractSide.revision,
      basedOnFinanceBasisRevision: contractSide.financeBasisRevision
    };
    takeovers.value = takeovers.value.map((item) => (item.id === detail.id ? detail : item));
    financeSideState.value = createTakeoverSideSaveState(
      preservedModel,
      detail.financeSide?.revision ?? 0
    );
    replaceTakeoverSideModel(financeSideState.value, preservedModel);
    financeSideStatus.value = "已重新读取财务依据；已保留当前财务侧输入，等待自动保存";
    scheduleFinanceSideSave();
  } catch (error) {
    financeSideStatus.value =
      formatUnknownApiError(error, "重新读取财务依据失败，已保留当前输入");
  }
}
const importPrecheckText = ref("");
const importPrecheckResult = ref<ContractTakeoverImportPrecheckReadModel | null>(null);
const excelImportFiles = ref<UploadFile[]>([]);
const excelPreviewResult = ref<ContractTakeoverExcelPreviewReadModel | null>(null);
let pricingItemSequence = 0;
let paymentStageSequence = 0;
const pendingImportBatchReviewDescription = computed(() => {
  const pending = pendingImportBatchReview.value;
  return pending
    ? importBatchReviewConsequence(pending.status)
    : "请确认本次接管批次状态变更。";
});

const importPrecheckPlaceholder = [
  "合同编号\t合同名称\t相对方\t我方主体\t合同金额(元)\t签订日期\t接管方式\t履约状态\t付款条款\t历史累计结算(元)\t历史审批中付款(元)\t历史已批待付(元)\t历史累计已付(元)\t历史总包代付(元)\t历史预付款已付(元)\t历史预付款已扣回(元)\t历史质保金扣留(元)\t历史质保金释放(元)\t其他确认占用(元)\t余额来源\t证据说明\t资料清单\t问题清单",
  "HT-LS-2026-001\t材料采购历史合同\t历史供应商\t建工集团\t1000000.00\t2026-01-01\t无等级\t履约中\t按月结算付款\t600000.00\t0\t20000.00\t300000.00\t0\t0\t0\t0\t0\t0\t财务台账核对\t合同扫描件已归档\t合同扫描件、历史结算台账、付款凭证\t发票待补，财务负责"
].join("\n");

const importPrecheckColumns = [
  { colKey: "rowNo", title: "行号", width: 72 },
  { colKey: "code", title: "合同编号", width: 140 },
  { colKey: "name", title: "合同名称", minWidth: 180 },
  { colKey: "counterparty", title: "相对方", minWidth: 140 },
  { colKey: "amount", title: "合同金额", width: 116, align: "right" },
  { colKey: "evidenceChecklist", title: "资料清单", minWidth: 180 },
  { colKey: "issueSummary", title: "问题清单", minWidth: 180 },
  { colKey: "statusLabel", title: "状态", width: 96 },
  { colKey: "issuesText", title: "预检结果", minWidth: 260 }
];

const importBatchColumns = [
  { colKey: "batchNo", title: "批次号", minWidth: 188 },
  { colKey: "statusLabel", title: "批次状态", width: 112 },
  { colKey: "takeoverCutoffDate", title: "接管截止日", width: 112 },
  { colKey: "responsibleUserText", title: "接管责任人", width: 116 },
  { colKey: "createdCountText", title: "生成草稿", width: 104, align: "right" },
  { colKey: "warningRowsText", title: "提醒", width: 84, align: "right" },
  { colKey: "skippedCountText", title: "重复跳过", width: 104, align: "right" },
  { colKey: "riskText", title: "复核提示", minWidth: 200 },
  { colKey: "reviewComment", title: "批次复核意见", minWidth: 220 },
  { colKey: "acceptanceConclusion", title: "批次验收结论", minWidth: 220 },
  { colKey: "operation", title: "批次操作", width: 280, fixed: "right" }
];

const batchAbandonPreviewColumns = [
  { colKey: "importRowNo", title: "导入行", width: 88 },
  { colKey: "contractNo", title: "合同编号", minWidth: 150 },
  { colKey: "contractName", title: "合同名称", minWidth: 200 },
  { colKey: "action", title: "处理方式", width: 126 },
  { colKey: "result", title: "预检结果", width: 96 },
  { colKey: "blockers", title: "阻断原因", minWidth: 220 }
];

const tableRows = computed(() =>
  takeovers.value.map((takeover) => toContractTakeoverTableRow(takeover))
);
const importBatchRows = computed(() =>
  importBatches.value.map((batch) => ({
    ...batch,
    takeoverCutoffDate: formatTakeoverDate(batch.takeoverCutoffDate),
    responsibleUserText: batch.responsibleUserName?.trim() || "已指定责任人",
    createdCountText: `${batch.createdCount} 份`,
    warningRowsText: `${batch.warningRows} 条`,
    skippedCountText: `${batch.skippedCount} 份`
  }))
);
const importBatchReviewDisabledReason = computed(() =>
  reviewingImportBatchAction.value ? "正在提交批次复核结果，请稍候" : ""
);
const responsibleUserOptions = computed(() =>
  takeoverResponsibleUserOptions(
    responsibleUsers.value,
    auth.user ? { id: auth.user.id, name: auth.user.name } : null
  )
);

const selectedTakeoverMoneySummary = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return null;
  return {
    relationship: takeover.relationship,
    historicalPaidTotalCents: takeover.historicalPaidTotalCents,
    historicalSettledCents: takeover.historicalSettledCents,
    historicalOverpaidCents: takeover.historicalOverpaidCents,
    historicalOverpaymentLabel: takeover.historicalOverpaymentLabel,
    historicalReceiptsCents: takeover.historicalReceiptsCents,
    historicalOverReceivedCents: takeover.historicalOverReceivedCents,
    historicalOverReceivedPendingVerification:
      takeover.historicalOverReceivedPendingVerification,
    historicalFactStatusLabel: takeover.historicalFactStatusLabel
  };
});

const selectedRow = computed<ContractTakeoverTableRow | null>(
  () => tableRows.value.find((row) => row.id === selectedTakeoverId.value) ?? null
);
const isCurrentFlow = computed(() => selectedRow.value?.takeover.takeoverLevel === "NONE");
const departmentAccess = computed(() => {
  const takeover = selectedRow.value?.takeover;
  const access = takeoverDepartmentAccess(roleKeys.value, Boolean(takeover?.confirmedAt), isCurrentFlow.value);
  if (!isCurrentFlow.value || !takeover) return access;
  const status = takeover.takeoverStatus;
  return {
    canEditContract: access.canEditContract && canEditTakeover(takeover),
    canConfirmContract: access.canConfirmContract && status === "pending_review",
    canEditFinance: access.canEditFinance && status === "pending_finance",
    canConfirmFinance: access.canConfirmFinance && status === "pending_finance"
  };
});
const selectedTaskTitle = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return "";
  if (takeover.takeoverStatus === "pending_finance") {
    return takeover.relationship === "upward" ? "财务核对历史实收" : "财务核对历史实付";
  }
  if (takeover.takeoverStatus === "pending_review") return "合同部主管复核";
  if (takeover.takeoverStatus === "needs_supplement") return "退回补充";
  if (takeover.takeoverStatus === "confirmed") return "已完成接管";
  return "核对历史合同资料";
});

const selectedOpening = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return [];
  const confirmed = takeover.historicalFactStatus === "confirmed";
  const upward = takeover.relationship === "upward";
  const amount = upward ? takeover.historicalReceiptsCents : takeover.historicalPaidTotalCents;
  return [
    {
      label: "历史累计结算",
      value: confirmed || takeover.contractSide?.zeroSettlementDeclared || takeover.historicalSettledCents !== "0"
        ? `${centsTextToYuanText(takeover.historicalSettledCents)} 元` : "金额待核对"
    },
    {
      label: upward ? "历史实收" : "历史实付",
      value: confirmed || takeover.financeSide?.zeroPaymentDeclared || amount !== "0"
        ? `${centsTextToYuanText(amount)} 元` : "金额待核对"
    }
  ];
});
const canWithdrawFinanceConfirmation = computed(() =>
  roleKeys.value.includes("finance_director") &&
  !selectedRow.value?.takeover.confirmedAt &&
  (!isCurrentFlow.value || selectedRow.value?.takeover.takeoverStatus === "pending_review")
);
const financeBasisStatus = computed(() => {
  const contractSide = selectedRow.value?.takeover.contractSide;
  const financeModel = financeSideState.value?.model;
  if (!contractSide || !financeModel) {
    return {
      status: "stale" as const,
      label: "请先保存合同侧，再建立财务侧依据"
    };
  }
  return takeoverFinanceBasisStatus(
    contractSide.revision,
    contractSide.financeBasisRevision,
    financeModel.basedOnContractRevision,
    financeModel.basedOnFinanceBasisRevision
  );
});
const financeBasisTone = computed<"success" | "warning" | "danger">(() => {
  if (financeBasisStatus.value.status === "current") return "success";
  if (financeBasisStatus.value.status === "contract_revision_advanced") return "warning";
  return "danger";
});
const departmentActionTitle = computed(() => {
  const action = departmentAction.value;
  if (!action) return "确认部门修订";
  const sideLabel = action.side === "contract" ? "合同侧" : "财务侧";
  return action.action === "confirm"
    ? `确认${sideLabel}当前修订`
    : `撤回${sideLabel}确认`;
});
const departmentActionDescription = computed(() => {
  const action = departmentAction.value;
  if (!action) return "";
  if (action.action === "withdraw") {
    return "撤回后不会覆盖任何已保存事实；对应部门需重新核对并确认，双侧未齐前接管不会激活。";
  }
  return action.side === "finance"
    ? "财务确认人将基于当前合同侧修订与财务基线核对逐笔收付、凭证、分配及余额。"
    : "合同主管将确认当前合同事实、历史结算、履约状态、付款条款和结算依据。";
});
const canSubmitAppliedCorrections = computed(() =>
  Boolean(selectedRow.value?.takeover.confirmedAt) &&
  roleKeys.value.some((role) =>
    ["contract_staff", "contract_director", "finance_staff", "finance_director"].includes(role)
  )
);
const canReviewAppliedCorrections = computed(() =>
  Boolean(selectedRow.value?.takeover.confirmedAt) &&
  roleKeys.value.some((role) =>
    ["contract_director", "finance_director"].includes(role)
  )
);
const allowedCorrectionScopes = computed<ContractTakeoverCorrectionScope[]>(() => {
  const scopes: ContractTakeoverCorrectionScope[] = [];
  if (roleKeys.value.some((role) => ["contract_staff", "contract_director"].includes(role))) {
    scopes.push("historical_settlement");
  }
  if (roleKeys.value.some((role) => ["finance_staff", "finance_director"].includes(role))) {
    scopes.push("historical_payment", "historical_advance", "abnormal_overpay");
  }
  return scopes;
});
const selectedChangeBaselineView = computed(() => {
  const takeover = selectedRow.value?.takeover;
  return takeover
    ? historicalChangeBaselineView(takeover)
    : {
        status: "invalid" as const,
        statusLabel: "请先选择历史合同",
        originalSignedAmountText: "—",
        preTakeoverPositiveIncreaseText: "—"
      };
});
const selectedChangeBaselineHint = computed(() => {
  if (selectedChangeBaselineView.value.status === "confirmed") {
    return "该基线已经冻结，仅用于后续合同变更上限判断。";
  }
  if (selectedChangeBaselineView.value.status === "invalid") {
    return "读取到的基线事实不完整，当前已停止确认和金额判断，请刷新后仍异常时联系管理员。";
  }
  return "尚未补录不会影响既有结算和付款，但在确认前不能新建合同变更。";
});
const canOpenChangeBaselineConfirmation = computed(() => {
  const takeover = selectedRow.value?.takeover;
  return takeover
    ? canConfirmHistoricalChangeBaseline(takeover, canConfirmTakeovers.value)
    : false;
});
const selectedTaxFactCurrent = computed<ContractTaxFactCurrentReadModel | null>(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return null;
  return {
    invoiceType: takeover.invoiceType,
    taxMode: takeover.taxMode,
    defaultTaxRatePercent: takeover.defaultTaxRatePercent,
    status: normalizeTaxFactStatus(takeover.taxFactStatus),
    source: takeover.taxFactSource,
    confirmationExplanation: takeover.taxFactExplanation,
    evidenceFileId: null,
    revision: 0
  };
});
const takeoverWorkbenchStepsView = computed(() =>
  takeoverWorkbenchSteps(selectedRow.value?.takeover ?? null)
);
const takeoverEmptyText = computed(() =>
  canManageTakeovers.value
    ? "暂无历史合同接管记录，请先选择项目并完成导入预检或新增接管草稿"
    : "当前项目暂无可查看的历史合同接管记录"
);

async function focusTakeoverSection(sectionId: string) {
  if (sectionId === "takeover-step-precheck") {
    showPrecheckPanel.value = true;
  }
  await nextTick();
  document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const selectedConfirmationSummary = computed(() =>
  selectedRow.value ? buildTakeoverConfirmationSummary(selectedRow.value.takeover) : null
);
const selectedPostConfirmationChecklist = computed(() =>
  selectedRow.value ? buildTakeoverPostConfirmationChecklist(selectedRow.value.takeover) : null
);
const selectedPostConfirmationVerification = computed(() =>
  selectedRow.value ? takeoverPostConfirmationVerificationView(selectedRow.value.takeover) : null
);
const selectedEvidenceUploadDisabledReason = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return "请先选择需要补充资料的接管合同";
  return takeoverEvidenceUploadDisabledReason(takeover, Boolean(evidenceFile.value));
});
const selectedHistoricalPaymentVoucherUploadDisabledReason = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return "请先选择需要补充付款凭证的接管合同";
  return historicalPaymentVoucherUploadDisabledReason(
    takeover,
    Boolean(historicalPaymentVoucherFile.value)
  );
});
const selectedExcelImportFile = computed(() => {
  const raw = excelImportFiles.value[0]?.raw;
  return raw instanceof File ? raw : null;
});
const selectedCompanyEntityCorrectionFile = computed(() => {
  const raw = companyEntityCorrectionFiles.value[0]?.raw;
  return raw instanceof File ? raw : null;
});
const displayedImportPrecheckResult = computed<
  ContractTakeoverImportPrecheckReadModel | ContractTakeoverExcelPreviewReadModel | null
>(() => excelPreviewResult.value ?? importPrecheckResult.value);

const summaryValues = computed(() => {
  const counts = {
    total: takeovers.value.length,
    draft: 0,
    pending_review: 0,
    confirmed: 0,
    needs_supplement: 0
  };
  for (const takeover of takeovers.value) {
    if (takeover.takeoverStatus in counts) {
      counts[takeover.takeoverStatus as keyof typeof counts] += 1;
    }
  }

  return [
    { label: "全部", value: String(counts.total), tone: "default" as const },
    { label: "草稿", value: String(counts.draft), tone: "default" as const },
    { label: "待复核", value: String(counts.pending_review), tone: "warning" as const },
    { label: "已接管", value: String(counts.confirmed), tone: "success" as const },
    { label: "待补充", value: String(counts.needs_supplement), tone: "primary" as const }
  ];
});
const precheckSummaryValues = computed(() => {
  const result = displayedImportPrecheckResult.value;
  if (!result) {
    return [];
  }

  return [
    { label: "预检行", value: String(result.totalRows), tone: "default" as const },
    { label: "可生成草稿", value: String(result.readyRows), tone: "success" as const },
    { label: "需修正", value: String(result.blockedRows), tone: "danger" as const },
    { label: "有提醒", value: String(result.warningRows), tone: "warning" as const }
  ];
});
const importPrecheckRows = computed(() =>
  (displayedImportPrecheckResult.value?.rows ?? []).map((row) => {
    const hasErrors = row.issues.some((issue) => issue.level === "error");
    return {
      ...row,
      amount: row.amountCents === null ? "-" : centsToYuanText(row.amountCents),
      evidenceChecklist: row.evidenceChecklist || "未填写",
      issueSummary: row.issueSummary || "未填写",
      statusLabel: importPrecheckRowStatusLabel(row.status),
      statusTone: row.status === "ready" ? ("success" as const) : ("danger" as const),
      hasErrors,
      issuesText: row.issues.length
        ? row.issues.map((issue) => issue.message).join("；")
        : "通过"
    };
  })
);
const excelApplyDisabledReason = computed(() => {
  const result = excelPreviewResult.value;
  if (!result) return "请先选择系统模板文件并完成预检";
  if (result.errors.length > 0 || result.blockedRows > 0) {
    return "文件仍有错误，请修正后重新上传预检";
  }
  if (result.readyRows <= 0) return "没有可生成草稿的合同";
  if (!importBatchForm.takeoverCutoffDate.trim()) return "请填写接管截止日";
  if (!importBatchForm.responsibleUserId.trim()) return "请选择接管责任人";
  if (!importBatchForm.reviewComment.trim()) return "请填写批次复核意见";
  if (!importBatchForm.acceptanceConclusion.trim()) return "请填写批次验收结论";
  return "";
});
const canGenerateImportDrafts = computed(
  () =>
    Boolean(importPrecheckResult.value) &&
    (importPrecheckResult.value?.readyRows ?? 0) > 0 &&
    (importPrecheckResult.value?.blockedRows ?? 0) === 0 &&
    Boolean(importBatchForm.takeoverCutoffDate.trim()) &&
    Boolean(importBatchForm.responsibleUserId.trim()) &&
    Boolean(importBatchForm.reviewComment.trim()) &&
    Boolean(importBatchForm.acceptanceConclusion.trim())
);
const generateImportDraftsDisabledReason = computed(() => {
  const result = importPrecheckResult.value;
  if (!result) return "请先完成导入预检";
  if (result.blockedRows > 0) return "仍有错误行，修正后才能生成草稿";
  if (result.readyRows <= 0) return "没有可生成草稿的导入行";
  if (!importBatchForm.takeoverCutoffDate.trim()) return "请填写接管截止日";
  if (!importBatchForm.responsibleUserId.trim()) return "请填写接管责任人";
  if (!importBatchForm.reviewComment.trim()) return "请填写批次复核意见";
  if (!importBatchForm.acceptanceConclusion.trim()) return "请填写批次验收结论";
  return "";
});
const evidencePurposeOptions: Array<{ value: ContractTakeoverEvidencePurpose; label: string }> = [
  { value: "historical_contract_scan", label: "历史合同扫描件" },
  { value: "historical_settlement_ledger", label: "历史结算台账" },
  { value: "other", label: "其他接管资料" }
];
const selectedOriginals = computed(() =>
  (selectedRow.value?.takeover.evidenceFiles ?? []).filter((file) => file.purpose === "historical_contract_scan")
);
const selectedEvidenceFiles = computed(() =>
  (selectedRow.value?.takeover.evidenceFiles ?? []).map((file) => ({
    recordId: file.recordId,
    fileId: file.fileId,
    fileName: file.fileName,
    businessRef: selectedRow.value?.contractNo ?? "当前接管合同",
    purpose: file.purposeLabel,
    sizeBytes: file.sizeBytes,
    statusLabel: "已上传",
    uploadedByName: file.uploadedByName,
    uploadedAt: file.uploadedAt,
    confirmedByName: null,
    confirmedAt: null,
    canDownload: file.canDownload,
    disabledReason: file.disabledReason,
    auditHint: "下载需单据可见权限、短时效链接和审计记录"
  }))
);
const selectedEvidenceDownloadOptions = computed(() =>
  selectedEvidenceFiles.value
    .filter((file) => file.canDownload)
    .map((file) => ({
      label: `${file.fileName}（${file.purpose}）`,
      value: file.fileId
    }))
);
const selectedEvidenceDownloadDisabledReason = computed(() => {
  if (selectedEvidenceFiles.value.length === 0) return "当前接管合同暂无可下载资料";
  if (!evidenceDownloadFileId.value) return "请选择要下载的接管资料";
  if (!selectedEvidenceDownloadOptions.value.some((option) => option.value === evidenceDownloadFileId.value)) {
    return "所选接管资料暂不可下载";
  }
  return "";
});
const selectedCompanyEntityCorrections = computed(() =>
  (selectedRow.value?.takeover.corrections ?? []).filter(
    (correction) => correction.correctionType === "company_entity"
  )
);
const selectedPendingCompanyEntityCorrections = computed(() =>
  selectedCompanyEntityCorrections.value.filter((correction) => correction.status === "submitted")
);
const companyEntityCorrectionDisabledReason = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) return "请先选择需要更正主体匹配的接管合同";
  if (takeover.takeoverStatus !== "confirmed") return "仅已确认接管的合同需要发起主体匹配更正";
  if (selectedPendingCompanyEntityCorrections.value.length) return "已有待合同部主管处理的主体更正";
  if (!companyEntityCorrectionForm.targetCompanyEntityId) return "请选择更正后的系统主体";
  if (companyEntityCorrectionForm.targetCompanyEntityId === takeover.companyEntityId) {
    return "更正后的主体与当前匹配主体相同";
  }
  if (!companyEntityCorrectionForm.responsibleUserId) return "请选择更正责任人";
  if (!companyEntityCorrectionForm.reason.trim()) return "请填写更正原因";
  if (!selectedCompanyEntityCorrectionFile.value) return "请上传更正依据附件";
  if (!companyEntityCorrectionForm.currentPassword.trim()) return "请填写当前登录密码";
  return "";
});

const selectedBaseInfo = computed(() => {
  const row = selectedRow.value;
  if (!row) {
    return [];
  }
  return [
    { label: "合同编号", value: row.contractNo },
    { label: "合同名称", value: row.contractName },
    { label: "接管批次", value: row.batchNo },
    { label: "导入行号", value: row.importRowNo },
    { label: row.takeover.relationship === "upward" ? "甲方（施工企业）" : "乙方（原签相对方）", value: row.counterparty },
    { label: row.takeover.relationship === "upward" ? "乙方（原签我方）" : "原签主体", value: row.takeover.companyEntityName || "未填写" },
    { label: "合同金额", value: row.amount },
    { label: "签订日期", value: row.signedAt },
    { label: "发票类型", value: invoiceTypeLabel(row.takeover.invoiceType) },
    { label: "计税模式", value: taxModeLabel(row.takeover.taxMode) },
    {
      label: "默认税率",
      value: row.takeover.defaultTaxRatePercent
        ? `${row.takeover.defaultTaxRatePercent}%`
        : "原合同未明确"
    },
    { label: "税务事实来源", value: taxFactSourceLabel(row.takeover.taxFactSource) },
    { label: "税务确认说明", value: row.takeover.taxFactExplanation || "—" },
    {
      label: "税务事实缺口",
      value: row.takeover.taxFactMissingFields.length
        ? row.takeover.taxFactMissingFields.join("、")
        : "无"
    },
    { label: "合同关系", value: row.relationshipLabel },
    { label: "历史事实状态", value: row.historicalFactStatusLabel },
    ...(row.takeover.relationship === "upward"
      ? [{
          label: "对上历史实收/超收",
          value: `${centsTextToYuanText(row.takeover.historicalReceiptsCents)} / ${centsTextToYuanText(
            row.takeover.historicalOverReceivedCents
          )}（保留事实，待核对，不自动退款）`
        }]
      : []),
    { label: "接管风险", value: row.takeover.levelRiskText },
    { label: "付款提示", value: row.takeover.paymentBlockingHint },
    { label: "接管状态", value: takeoverStatusLabel(row.takeoverStatus) },
    { label: "履约状态", value: lifecycleStatusLabel(row.lifecycleStatus) }
  ];
});

const selectedPricingRows = computed(() =>
  (selectedRow.value?.takeover.pricingItems ?? []).map((item) => ({
    rowKey: item.rowKey,
    title: `${item.itemCode ? `${item.itemCode} · ` : ""}${item.itemName}`,
    specification: `规格型号：${item.specification || "—"}；单位：${item.unit}`,
    quantity: `预计数量：${item.estimatedQuantity || "—"}`,
    unitPrice: `含税单价：${
      item.taxInclusiveUnitPrice ? `¥${item.taxInclusiveUnitPrice}` : "原合同未明确"
    }`,
    taxRate: `税率：${item.taxRatePercent ? `${item.taxRatePercent}%` : "原合同未明确"}`,
    settlementBasis: `结算依据：${item.settlementBasis || "—"}${
      item.isProvisional ? "；暂定项目" : ""
    }`
  }))
);

const selectedBalanceInfo = computed(() => {
  const takeover = selectedRow.value?.takeover;
  if (!takeover) {
    return [];
  }
  return [
    { label: "历史累计结算", value: centsToYuanText(takeover.historicalSettledCents) },
    {
      label: "历史审批中付款",
      value: centsToYuanText(takeover.historicalApprovalPendingPaymentCents)
    },
    {
      label: "历史已批待付",
      value: centsToYuanText(takeover.historicalApprovedPendingPaymentCents)
    },
    { label: "历史累计已付", value: centsToYuanText(takeover.historicalPaidCents) },
    { label: "历史总包代付", value: centsToYuanText(takeover.historicalProxyPaidCents) },
    { label: "历史预付款已付", value: centsToYuanText(takeover.historicalAdvancePaidCents) },
    {
      label: "历史预付款已扣回",
      value: centsToYuanText(takeover.historicalAdvanceDeductedCents)
    },
    {
      label: "历史质保金扣留",
      value: centsToYuanText(takeover.historicalRetentionWithheldCents)
    },
    {
      label: "历史质保金释放",
      value: centsToYuanText(takeover.historicalRetentionReleasedCents)
    },
    { label: "其他确认占用", value: centsToYuanText(takeover.otherConfirmedOccupancyCents) }
  ];
});

onMounted(async () => {
  syncCreateFormBaseline();
  await Promise.all([
    loadProjects(),
    canManageTakeovers.value || canConfirmTakeovers.value
      ? loadResponsibleUsers()
      : Promise.resolve()
  ]);
});

onBeforeUnmount(() => {
  resetEvidenceUploads();
  takeoverSelectionRequestOwner.invalidate();
  takeoverListRequestGeneration += 1;
  projectChangeGeneration += 1;
  clearDepartmentSaveTimers();
});

let takeoverListRequestGeneration = 0;
let projectChangeGeneration = 0;

async function loadProjects() {
  loadingProjects.value = true;
  message.value = "";
  try {
    projects.value = await fetchProjects();
    const requestedSelection = contractTakeoverRouteSelection(route.query);
    const requestedProject = requestedSelection
      ? projects.value.find((project) => project.id === requestedSelection.projectId)
      : null;
    if (requestedSelection && !requestedProject) {
      takeoverSelectionRequestOwner.invalidate();
      takeoverListRequestGeneration += 1;
      projectChangeGeneration += 1;
      loadingTakeovers.value = false;
      loadingCompanyEntityCandidates.value = false;
      selectedProjectId.value = "";
      lastValidProjectId.value = "";
      takeovers.value = [];
      importBatches.value = [];
      selectedTakeoverId.value = "";
      resetDepartmentStates();
      resetEvidenceDownloadForm(null);
      setMessage("指定的历史接管项目不在当前账号可见范围内", "danger");
      return;
    }
    selectedProjectId.value = requestedProject?.id ?? projects.value[0]?.id ?? "";
    lastValidProjectId.value = selectedProjectId.value;
    if (selectedProjectId.value) {
      await loadTakeovers();
      if (requestedSelection) {
        const requestedTakeover = takeovers.value.find(
          (takeover) => takeover.id === requestedSelection.takeoverId
        );
        if (requestedTakeover) {
          await selectTakeover(requestedTakeover);
        } else {
          setMessage("指定的历史接管记录不存在或当前账号无权查看", "danger");
        }
      }
    } else {
      setMessage("暂无可用项目", "default");
    }
  } catch (error) {
    setMessage(formatUnknownApiError(error, "加载项目失败"), "danger");
  } finally {
    loadingProjects.value = false;
  }
}

async function changeEntryProject() {
  await changeProject();
  if (!showCreateForm.value && selectedProjectId.value) startCreate();
}

async function changeProject() {
  const changeGeneration = ++projectChangeGeneration;
  const nextProjectId = selectedProjectId.value;
  const previousProjectId = lastValidProjectId.value;
  const changeCurrent = () =>
    changeGeneration === projectChangeGeneration &&
    selectedProjectId.value === nextProjectId;
  if (
    !(await flushEditableDepartmentSides(
      previousProjectId,
      selectedTakeoverId.value
    ))
  ) {
    if (!changeCurrent()) return;
    selectedProjectId.value = previousProjectId;
    setMessage("部门侧自动保存未完成，已保留当前项目和本地输入", "danger");
    return;
  }
  if (!changeCurrent()) return;
  if (!(await takeoverLeaveGuard.requestClose())) {
    if (!changeCurrent()) return;
    selectedProjectId.value = lastValidProjectId.value;
    return;
  }
  if (!changeCurrent()) return;
  closeCreateForm();
  taxFactDirty.value = false;
  resetDepartmentStates();
  lastValidProjectId.value = nextProjectId;
  await loadTakeovers();
}

async function loadResponsibleUsers() {
  if (!canManageTakeovers.value && !canConfirmTakeovers.value) return;
  try {
    responsibleUsers.value = await fetchApprovalDelegationUserOptions();
  } catch (error) {
    responsibleUsers.value = [];
    setMessage(formatUnknownApiError(error, "加载人员选择列表失败"), "danger");
  }
}

async function loadTakeovers() {
  takeoverSelectionRequestOwner.invalidate();
  invalidateChangeBaselineContext(true);
  const projectId = selectedProjectId.value;
  const requestGeneration = ++takeoverListRequestGeneration;
  const requestCurrent = () =>
    requestGeneration === takeoverListRequestGeneration &&
    selectedProjectId.value === projectId;
  if (!projectId) {
    loadingTakeovers.value = false;
    loadingCompanyEntityCandidates.value = false;
    takeovers.value = [];
    companyEntityCandidates.value = [];
    importBatches.value = [];
    selectedTakeoverId.value = "";
    resetDepartmentStates();
    resetEvidenceDownloadForm(null);
    return;
  }

  loadingTakeovers.value = true;
  loadingCompanyEntityCandidates.value = canManageTakeovers.value;
  message.value = "";
  try {
    const [nextTakeovers, nextImportBatches, candidateResult] = await Promise.all([
      listContractTakeovers(projectId),
      canManageTakeovers.value
        ? listContractTakeoverImportBatches(projectId)
        : Promise.resolve([]),
      canManageTakeovers.value
        ? listHistoricalCompanyEntityCandidates(projectId)
            .then((value) => ({ value, error: null as unknown }))
            .catch((error: unknown) => ({ value: [], error }))
        : Promise.resolve({ value: [], error: null as unknown })
    ]);
    if (!requestCurrent()) return;
    takeovers.value = nextTakeovers;
    importBatches.value = nextImportBatches;
    companyEntityCandidates.value = candidateResult.value;
    if (!nextTakeovers.some((takeover) => takeover.id === selectedTakeoverId.value)) {
      selectedTakeoverId.value = "";
      resetDepartmentStates();
      resetEvidenceDownloadForm(null);
    }
    if (candidateResult.error) {
      setMessage(
        `${formatUnknownApiError(candidateResult.error, "系统匹配主体暂不可用")}。历史接管台账已加载，但暂不能选择系统匹配主体。`,
        "danger"
      );
    }
  } catch (error) {
    if (!requestCurrent()) return;
    takeovers.value = [];
    companyEntityCandidates.value = [];
    importBatches.value = [];
    selectedTakeoverId.value = "";
    resetDepartmentStates();
    resetEvidenceDownloadForm(null);
    setMessage(formatUnknownApiError(error, "加载历史合同接管台账失败"), "danger");
  } finally {
    if (requestCurrent()) {
      loadingTakeovers.value = false;
      loadingCompanyEntityCandidates.value = false;
    }
  }
}

async function exportTakeoverLedger() {
  if (!canExportTakeovers.value) {
    setMessage("当前岗位不能导出历史合同接管台账", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }
  ledgerExporting.value = true;
  try {
    await downloadContractTakeoverLedgerExport(projectId);
    setMessage("历史合同接管台账已导出，仅包含当前项目和当前账号可见信息", "success");
  } catch (error) {
    setMessage(
      `${formatUnknownApiError(error, "历史合同接管台账导出失败")}。请检查网络与权限后重试。`,
      "danger"
    );
  } finally {
    ledgerExporting.value = false;
  }
}

async function exportSelectedTakeover() {
  if (!canExportTakeovers.value) {
    setMessage("当前岗位不能导出历史合同接管详情", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  const takeoverId = selectedRow.value?.takeover.id;
  if (!projectId || !takeoverId) {
    setMessage("请先选择需要导出的历史合同", "danger");
    return;
  }
  detailExporting.value = true;
  try {
    await downloadContractTakeoverDetailExport(projectId, takeoverId);
    setMessage("历史合同接管详情已导出，税务修订记录已包含在文件中", "success");
  } catch (error) {
    setMessage(
      `${formatUnknownApiError(error, "历史合同接管详情导出失败")}。请检查网络与权限后重试。`,
      "danger"
    );
  } finally {
    detailExporting.value = false;
  }
}

async function downloadImportTemplate() {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位只能查看和导出历史合同接管信息", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }

  templateDownloading.value = true;
  try {
    await downloadContractTakeoverImportTemplate(projectId);
    setMessage("历史合同接管模板已下载，请按模板填写后上传预检", "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "下载历史合同接管模板失败"), "danger");
  } finally {
    templateDownloading.value = false;
  }
}

async function previewExcelImport() {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能上传或导入历史合同接管数据", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  const file = selectedExcelImportFile.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }
  if (!file) {
    setMessage("请选择已填写的历史合同接管 Excel", "danger");
    return;
  }
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    setMessage("历史合同接管只支持系统模板 XLSX 文件", "danger");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    setMessage("历史合同接管 Excel 不能超过 10 MB", "danger");
    return;
  }

  excelPreviewing.value = true;
  message.value = "";
  try {
    const uploaded = await uploadContractTakeoverPrivateFileWithCapability(
      projectId,
      file,
      file.name
    );
    excelPreviewResult.value = await previewContractTakeoverExcelImportWithCapability(
      projectId,
      uploaded.id
    );
    importPrecheckResult.value = null;
    const precheckMessage = buildImportPrecheckMessage(excelPreviewResult.value);
    setMessage(precheckMessage.message, precheckMessage.tone);
  } catch (error) {
    excelPreviewResult.value = null;
    setMessage(formatUnknownApiError(error, "Excel 预检失败"), "danger");
  } finally {
    excelPreviewing.value = false;
  }
}

function handleExcelImportFileChange() {
  excelPreviewResult.value = null;
}

async function applyExcelImport() {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能生成历史合同接管草稿", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  const preview = excelPreviewResult.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }
  if (!preview || excelApplyDisabledReason.value) {
    setMessage(excelApplyDisabledReason.value || "请重新完成 Excel 预检", "danger");
    return;
  }

  excelApplying.value = true;
  message.value = "";
  try {
    const result = await applyContractTakeoverExcelImportWithCapability(projectId, {
      fileId: preview.fileId,
      fileSha256: preview.fileSha256,
      importFingerprint: preview.importFingerprint,
      takeoverCutoffDate: requiredText(importBatchForm.takeoverCutoffDate, "接管截止日"),
      responsibleUserId: requiredText(importBatchForm.responsibleUserId, "接管责任人"),
      reviewComment: requiredText(importBatchForm.reviewComment, "批次复核意见"),
      acceptanceConclusion: requiredText(importBatchForm.acceptanceConclusion, "批次验收结论")
    });
    setMessage(
      buildImportDraftsMessage({
        batchNo: result.batch.batchNo,
        createdCount: result.createdCount,
        skippedCount: result.skippedCount,
        warningRows: result.batch.warningRows
      }),
      "success"
    );
    excelPreviewResult.value = null;
    excelImportFiles.value = [];
    Object.assign(importBatchForm, createEmptyImportBatchForm());
    showPrecheckPanel.value = false;
    await loadTakeovers();
    selectedTakeoverId.value = result.created[0]?.id ?? selectedTakeoverId.value;
  } catch (error) {
    setMessage(formatUnknownApiError(error, "生成接管草稿失败"), "danger");
  } finally {
    excelApplying.value = false;
  }
}

async function submitImportPrecheck() {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能预检或导入历史合同接管数据", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }

  prechecking.value = true;
  message.value = "";
  try {
    const rows = parseContractTakeoverImportPrecheckRows(importPrecheckText.value);
    importPrecheckResult.value = await precheckContractTakeoverImportWithCapability(
      projectId,
      { rows }
    );
    excelPreviewResult.value = null;
    const result = importPrecheckResult.value;
    const precheckMessage = buildImportPrecheckMessage(result);
    setMessage(precheckMessage.message, precheckMessage.tone);
  } catch (error) {
    importPrecheckResult.value = null;
    setMessage(formatUnknownApiError(error, "导入预检失败"), "danger");
  } finally {
    prechecking.value = false;
  }
}

async function generateImportDrafts() {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能生成历史合同接管草稿", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }
  if (!canGenerateImportDrafts.value) {
    setMessage(generateImportDraftsDisabledReason.value, "danger");
    return;
  }

  generatingImportDrafts.value = true;
  message.value = "";
  try {
    const rows = parseContractTakeoverImportPrecheckRows(importPrecheckText.value);
    const result = await createContractTakeoverDraftsFromImportWithCapability(projectId, {
      rows,
      takeoverCutoffDate: requiredText(importBatchForm.takeoverCutoffDate, "接管截止日"),
      responsibleUserId: requiredText(importBatchForm.responsibleUserId, "接管责任人"),
      reviewComment: requiredText(importBatchForm.reviewComment, "批次复核意见"),
      acceptanceConclusion: requiredText(importBatchForm.acceptanceConclusion, "批次验收结论")
    });
    setMessage(
      buildImportDraftsMessage({
        batchNo: result.batch.batchNo,
        createdCount: result.createdCount,
        skippedCount: result.skippedCount,
        warningRows: result.batch.warningRows
      }),
      "success"
    );
    importPrecheckResult.value = null;
    importPrecheckText.value = "";
    Object.assign(importBatchForm, createEmptyImportBatchForm());
    showPrecheckPanel.value = false;
    await loadTakeovers();
    selectedTakeoverId.value = result.created[0]?.id ?? selectedTakeoverId.value;
  } catch (error) {
    setMessage(formatUnknownApiError(error, "生成接管草稿失败"), "danger");
  } finally {
    generatingImportDrafts.value = false;
  }
}

function clearImportPrecheck() {
  importPrecheckText.value = "";
  importPrecheckResult.value = null;
  excelPreviewResult.value = null;
  excelImportFiles.value = [];
  Object.assign(importBatchForm, createEmptyImportBatchForm());
}

function reviewImportBatch(
  batch: ContractTakeoverImportBatchReadModel,
  status: ContractTakeoverImportBatchReviewStatus
) {
  if (!canConfirmTakeovers.value) {
    setMessage("仅合同部主管可以复核历史合同接管批次", "danger");
    return;
  }
  pendingImportBatchReview.value = { batch, status };
  importBatchReviewVisible.value = true;
}

async function confirmImportBatchReview() {
  if (!canConfirmTakeovers.value) {
    setMessage("仅合同部主管可以复核历史合同接管批次", "danger");
    return;
  }
  const pending = pendingImportBatchReview.value;
  if (!pending) return;
  const { batch, status } = pending;
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }

  reviewingImportBatchAction.value = `${batch.id}:${status}`;
  try {
    const updated = await reviewContractTakeoverImportBatchWithCapability(
      projectId,
      batch.id,
      {
        status,
        reviewComment: requiredText(batch.reviewComment, "批次复核意见"),
        acceptanceConclusion: requiredText(batch.acceptanceConclusion, "批次验收结论")
      }
    );
    importBatches.value = importBatches.value.map((item) =>
      item.id === updated.id ? updated : item
    );
    importBatchReviewVisible.value = false;
    pendingImportBatchReview.value = null;
    setMessage(`接管批次已更新为“${updated.statusLabel}”`, "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "接管批次复核失败"), "danger");
  } finally {
    reviewingImportBatchAction.value = "";
  }
}

async function openBatchAbandonment(batch: ContractTakeoverImportBatchReadModel) {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能清理历史合同接管草稿", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId || batchAbandonPreviewing.value) return;

  batchAbandonPreviewing.value = true;
  batchAbandonError.value = "";
  try {
    const preview = await previewContractTakeoverBatchAbandonmentWithCapability(
      projectId,
      batch.id
    );
    batchAbandonTargetId.value = batch.id;
    batchAbandonPreview.value = preview;
    batchAbandonError.value = takeoverBatchAbandonmentDisabledReason(preview);
    batchAbandonVisible.value = true;
  } catch (error) {
    setMessage(
      `${formatUnknownApiError(error, "批次草稿预览失败")}。未改变任何接管记录，请重试预览。`,
      "danger"
    );
  } finally {
    batchAbandonPreviewing.value = false;
  }
}

async function applyBatchAbandonment(values: { reason: string; password: string }) {
  const projectId = selectedProjectId.value;
  const batchId = batchAbandonTargetId.value;
  const preview = batchAbandonPreview.value;
  if (!projectId || !batchId || !preview) return;
  const disabledReason = takeoverBatchAbandonmentDisabledReason(preview);
  if (disabledReason) {
    batchAbandonError.value = disabledReason;
    return;
  }
  if (!values.reason.trim()) {
    batchAbandonError.value = "请填写清理原因，说明为什么结束这批草稿或申请。";
    return;
  }

  batchAbandonApplying.value = true;
  batchAbandonError.value = "";
  try {
    const result = await applyContractTakeoverBatchAbandonmentWithCapability(
      projectId,
      batchId,
      {
        previewHash: preview.previewHash,
        reason: values.reason.trim()
      }
    );
    batchAbandonApplying.value = false;
    resetBatchAbandonment();
    setMessage(`已清理 ${result.abandonedCount} 条接管草稿或申请`, "success");
    await loadTakeovers();
  } catch (error) {
    batchAbandonError.value = `${formatUnknownApiError(error, "批次清理未完成")}。未完成批次清理，请重新预览后再试。`;
  } finally {
    batchAbandonApplying.value = false;
  }
}

function resetBatchAbandonment() {
  if (batchAbandonApplying.value) return;
  batchAbandonVisible.value = false;
  batchAbandonTargetId.value = "";
  batchAbandonPreview.value = null;
  batchAbandonError.value = "";
}

async function abandonSelectedTakeover(request: BusinessDraftActionRequest) {
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  if (!projectId || !takeover) throw new Error("请先选择历史合同接管记录");
  if (request.action !== "delete_pristine_draft" && request.action !== "abandon_application") {
    throw new Error("当前操作与接管记录状态不匹配，请刷新后重试");
  }

  await abandonContractTakeoverWithCapability(projectId, takeover.id, {
    expectedUpdatedAt: takeover.updatedAt,
    action: request.action,
    ...(request.reason.trim() ? { reason: request.reason.trim() } : {})
  });
  if (editingTakeoverId.value === takeover.id) closeCreateForm();
  selectedTakeoverId.value = "";
  await loadTakeovers();
  setMessage(
    request.action === "delete_pristine_draft" ? "历史合同接管草稿已删除" : "历史合同接管申请已放弃",
    "success"
  );
}

async function selectTakeover(takeover: ContractTakeoverReadModel) {
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }
  const selectionRequest = takeoverSelectionRequestOwner.begin(projectId, takeover.id);
  const selectionRequestCurrent = (requireSelected = false) =>
    takeoverSelectionRequestOwner.isCurrent(
      selectionRequest,
      selectedProjectId.value,
      requireSelected ? selectedTakeoverId.value : selectionRequest.takeoverId
    );

  const previousId = selectedTakeoverId.value;
  if (
    previousId !== takeover.id &&
    !(await flushEditableDepartmentSides(selectedProjectId.value, previousId))
  ) {
    if (!selectionRequestCurrent()) return;
    setMessage("部门侧自动保存未完成，已保留当前记录和本地输入", "danger");
    return;
  }
  if (!selectionRequestCurrent()) return;
  if (previousId !== takeover.id && !(await takeoverLeaveGuard.requestClose())) return;
  if (!selectionRequestCurrent()) return;
  if (previousId !== takeover.id) {
    closeCreateForm();
    taxFactDirty.value = false;
    resetDepartmentStates();
  }
  selectedTakeoverId.value = takeover.id;
  if (previousId !== takeover.id) {
    invalidateChangeBaselineContext(true);
    resetCompanyEntityCorrectionForm();
    resetEvidenceDownloadForm(takeover);
  }
  try {
    const detail = await getContractTakeover(projectId, takeover.id);
    if (!selectionRequestCurrent(true)) return;
    if (detail.id !== selectionRequest.takeoverId) {
      setMessage("接管详情响应与当前选择不一致，已停止应用该响应", "danger");
      return;
    }
    takeovers.value = takeovers.value.map((item) => (item.id === detail.id ? detail : item));
    initializeDepartmentStates(detail);
    resetEvidenceDownloadForm(detail);
  } catch (error) {
    if (!selectionRequestCurrent(true)) return;
    setMessage(formatUnknownApiError(error, "加载接管详情失败"), "danger");
  }
}

async function refreshSelectedTaxFacts() {
  const projectId = selectedProjectId.value;
  const takeoverId = selectedRow.value?.takeover.id;
  if (!projectId || !takeoverId) return;
  try {
    const detail = await getContractTakeover(projectId, takeoverId);
    takeovers.value = takeovers.value.map((item) => (item.id === detail.id ? detail : item));
  } catch (error) {
    setMessage(
      `${formatUnknownApiError(error, "当前合同事实未能刷新")}。修订记录已保存，请稍后重试。`,
      "danger"
    );
  }
}

async function goToContractChange(contractId: string) {
  if (!contractId) {
    setMessage("合同标识尚未读取，请刷新税务事实修订记录后重试", "danger");
    return;
  }
  await router.push(`/contracts/${encodeURIComponent(contractId)}`);
}

function isTakeoverPhoto(mimeType: string) {
  return /^image\/(?:jpeg|png|webp)$/iu.test(mimeType);
}

function selectOriginalForDraft(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (file.type !== "application/pdf" && !isTakeoverPhoto(file.type)) {
    setMessage("请选择签署版 PDF、JPEG、PNG 或 WebP 照片", "danger");
    if (originalInputRef.value) originalInputRef.value.value = "";
    return;
  }
  draftOriginal.choose(file);
  message.value = "";
}

function removeDraftOriginal() {
  draftOriginal.reset();
  if (originalInputRef.value) originalInputRef.value.value = "";
}

async function submitCreate(submitForReview = false) {
  if (creating.value) return;
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能新增或修改历史合同接管记录", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }
  creating.value = true;
  message.value = "";
  try {
    const payload = {
      code: requiredText(createForm.code, "合同编号"),
      name: requiredText(createForm.name, "合同名称"),
      counterparty: requiredText(createForm.counterparty, "相对方"),
      contractTypeKey: requiredContractType(createForm.contractTypeKey),
      companyEntityId: createForm.companyEntityId.trim() || undefined,
      companyEntityName: createForm.companyEntityName.trim() || undefined,
      invoiceType: createForm.invoiceType || undefined,
      taxMode: createForm.taxMode,
      defaultTaxRatePercent: normalizeOptionalTaxRate(
        createForm.defaultTaxRatePercent,
        "默认税率"
      ),
      taxFactSource: createForm.taxFactSource || undefined,
      taxFactExplanation: createForm.taxFactExplanation.trim() || undefined,
      pricingItems: normalizeHistoricalPricingItems(
        createForm.pricingItems.map((item) => ({
          ...item,
          taxRatePercentOverride:
            createForm.taxMode === "multiple_rate"
              ? item.taxRatePercentOverride
              : ""
        }))
      ),
      amountCents: yuanToCents(createForm.amountYuan, "合同金额"),
      signedAt: requiredText(createForm.signedAt, "签订日期"),
      takeoverCutoffDate: createForm.takeoverCutoffDate || undefined,
      takeoverLevel: "NONE" as ContractTakeoverLevel,
      relationship: createForm.relationship,
      frameworkNoTotal: createForm.frameworkNoTotal,
      lifecycleStatus: createForm.lifecycleStatus,
      paymentTermsOriginalText: requiredText(
        createForm.paymentTermsOriginalText,
        "付款条款原文摘要"
      ),
      paymentStages:
        createForm.contractTypeKey === "generic_contract"
          ? normalizeTakeoverDirectPaymentStages(createForm.paymentStages)
          : undefined,
      historicalSettledCents: moneyCents("historicalSettledYuan"),
      historicalApprovalPendingPaymentCents: moneyCents("historicalApprovalPendingPaymentYuan"),
      historicalApprovedPendingPaymentCents: moneyCents("historicalApprovedPendingPaymentYuan"),
      historicalPaidCents: moneyCents("historicalPaidYuan"),
      historicalProxyPaidCents: moneyCents("historicalProxyPaidYuan"),
      historicalAdvancePaidCents: moneyCents("historicalAdvancePaidYuan"),
      historicalAdvanceDeductedCents: moneyCents("historicalAdvanceDeductedYuan"),
      historicalRetentionWithheldCents: moneyCents("historicalRetentionWithheldYuan"),
      historicalRetentionReleasedCents: moneyCents("historicalRetentionReleasedYuan"),
      otherConfirmedOccupancyCents: moneyCents("otherConfirmedOccupancyYuan"),
      balanceSourceSummary: requiredText(createForm.balanceSourceSummary, "余额来源说明"),
      evidenceSummary: requiredText(createForm.evidenceSummary, "证据说明"),
      responsibleUserId: createForm.responsibleUserId.trim() || undefined,
      reviewComment: createForm.reviewComment.trim() || undefined,
      acceptanceConclusion: createForm.acceptanceConclusion.trim() || undefined
    };
    const editingId = editingTakeoverId.value;
    const saved = editingId
      ? await updateContractTakeoverWithCapability(projectId, editingId, payload)
      : await createContractTakeoverWithCapability(projectId, payload);
    if (draftOriginal.file.value) {
      const updated = await draftOriginal.run(
        (file, key) => uploadContractTakeoverPrivateFileWithCapability(projectId, file, file.name, key),
        (fileId) => attachContractTakeoverEvidenceFileWithCapability(projectId, saved.id, {
          fileId,
          purpose: "historical_contract_scan"
        }),
        (fileId) => readAttachedEvidence(projectId, saved.id, fileId, "historical_contract_scan")
      );
      if (!updated) {
        editingTakeoverId.value = saved.id;
        syncCreateFormBaseline();
        setMessage(`接管草稿已保存。原件未绑定，已保留所选文件。${draftOriginal.error.value}`, "danger");
        return;
      }
    }
    closeCreateForm();
    selectedTakeoverId.value = saved.id;
    setMessage(editingId ? "历史合同接管草稿已更新" : "历史合同接管草稿已保存", "success");
    await loadTakeovers();
    await selectTakeover(saved);
    const current = selectedRow.value?.takeover;
    if (submitForReview && selectedProjectId.value === projectId && current?.id === saved.id) {
      if (canSubmitTakeoverReview(current)) {
        await submitReview(current);
      } else {
        setMessage("已保存接管草稿。请核对合同侧资料并补齐结算依据，再提交财务填写。", "success");
        await nextTick();
        document.getElementById("takeover-contract-side")?.scrollIntoView({ block: "start" });
      }
    }
  } catch (error) {
    setMessage(formatUnknownApiError(error, "保存历史合同接管失败"), "danger");
  } finally {
    creating.value = false;
  }
}

async function changeEntryRelationship(value: unknown) {
  if (editingTakeoverId.value || (value !== "outside" && value !== "upward")) return;
  createForm.relationship = "inside";
  if (!selectedProjectId.value) return;
  await router.push({ path: "/合同工作台", query: {
    projectId: selectedProjectId.value, ledgerSection: "contracts", contractHandling: value, entryMode: "takeover"
  } });
}

function startCreate() {
  if (!canManageTakeovers.value) return;
  if (entryRelationship.value !== "inside") {
    if (selectedProjectId.value) void router.push({ path: "/合同工作台", query: { projectId: selectedProjectId.value, ledgerSection: "contracts", contractHandling: entryRelationship.value, entryMode: "takeover" } });
    return;
  }
  removeDraftOriginal();
  editingTakeoverId.value = "";
  resetCreateForm();
  createForm.relationship = "inside";
  syncCreateFormBaseline();
  takeoverView.value = "form";
  showCreateForm.value = true;
}

function addPricingItem() {
  createForm.pricingItems.push(createEmptyPricingItem());
}

function removePricingItem(index: number) {
  createForm.pricingItems.splice(index, 1);
}

function startEdit(takeover: ContractTakeoverReadModel) {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能修改历史合同接管记录", "danger");
    return;
  }
  if (!canEditTakeover(takeover)) {
    setMessage("只有草稿或待补充的接管记录可以编辑", "danger");
    return;
  }

  removeDraftOriginal();
  entryRelationship.value = "inside";
  takeoverView.value = "form";
  editingTakeoverId.value = takeover.id;
  Object.assign(createForm, formFromTakeover(takeover));
  syncCreateFormBaseline();
  selectedTakeoverId.value = takeover.id;
  showCreateForm.value = true;
}


async function cancelEdit() {
  if (!(await takeoverLeaveGuard.requestClose())) return;
  closeCreateForm();
}

async function submitReview(takeover: ContractTakeoverReadModel) {
  if (submittingReview.value) return;
  if (!canSubmitTakeovers.value) {
    setMessage("当前岗位不能提交历史合同接管复核", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  if (!projectId) {
    setMessage("请先选择项目", "danger");
    return;
  }

  submittingReview.value = true;
  try {
    if (selectedTakeoverId.value === takeover.id && !(await flushEditableDepartmentSides(projectId, takeover.id))) {
      setMessage("合同侧资料尚未保存，请核对保存结果后再提交。", "danger");
      return;
    }
    if (selectedProjectId.value !== projectId) return;
    const updated = await submitContractTakeoverReviewWithCapability(projectId, takeover.id);
    if (selectedProjectId.value !== projectId) return;
    takeovers.value = takeovers.value.map((item) => (item.id === updated.id ? updated : item));
    selectedTakeoverId.value = updated.id;
    setMessage("已提交财务核对", "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "提交复核失败"), "danger");
  } finally {
    submittingReview.value = false;
  }
}

async function readAttachedEvidence(
  projectId: string,
  takeoverId: string,
  fileId: string,
  purpose: ContractTakeoverEvidencePurpose
) {
  const detail = await getContractTakeover(projectId, takeoverId);
  if (detail.id !== takeoverId) throw new Error("接管记录已变化，请重新选择后重试");
  return detail.evidenceFiles.some((item) => item.fileId === fileId && item.purpose === purpose)
    ? detail
    : undefined;
}

function resetEvidenceUploads() {
  evidenceUpload.reset();
  historicalPaymentVoucherUpload.reset();
  if (evidenceInputRef.value) evidenceInputRef.value.value = "";
  if (historicalPaymentVoucherInputRef.value) historicalPaymentVoucherInputRef.value.value = "";
}

watch([selectedProjectId, selectedTakeoverId], resetEvidenceUploads, { flush: "sync" });

function onEvidenceFileChange(event: Event) {
  evidenceUpload.choose((event.target as HTMLInputElement).files?.[0] ?? null);
}

function onHistoricalPaymentVoucherFileChange(event: Event) {
  historicalPaymentVoucherUpload.choose((event.target as HTMLInputElement).files?.[0] ?? null);
}

async function submitEvidenceFile() {
  if (!canManageTakeovers.value) {
    evidenceUploadError.value = "当前岗位不能上传历史合同接管资料";
    return;
  }
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  const purpose = evidencePurpose.value;
  if (!projectId || !takeover || !evidenceFile.value) {
    evidenceUploadError.value = "请先选择接管记录和资料文件";
    return;
  }
  if (!canEditTakeover(takeover)) {
    evidenceUploadError.value = "只有草稿或待补充的接管记录可以上传资料";
    return;
  }
  const updated = await evidenceUpload.run(
    (file, key) => uploadContractTakeoverPrivateFileWithCapability(projectId, file, file.name, key),
    (fileId) => attachContractTakeoverEvidenceFileWithCapability(projectId, takeover.id, { fileId, purpose }),
    (fileId) => readAttachedEvidence(projectId, takeover.id, fileId, purpose)
  );
  if (!updated) return;
  takeovers.value = takeovers.value.map((item) => (item.id === updated.id ? updated : item));
  resetEvidenceDownloadForm(updated);
  if (evidenceInputRef.value) evidenceInputRef.value.value = "";
  evidenceUploadSuccess.value = "接管资料已上传并绑定到当前合同";
}

async function submitHistoricalPaymentVoucher() {
  if (!canUploadHistoricalPaymentVouchers.value) {
    historicalPaymentVoucherUploadError.value = "当前岗位不能补充历史付款凭证";
    return;
  }
  const disabledReason = selectedHistoricalPaymentVoucherUploadDisabledReason.value;
  if (disabledReason) {
    historicalPaymentVoucherUploadError.value = disabledReason;
    return;
  }
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  if (!projectId || !takeover || !historicalPaymentVoucherFile.value) {
    historicalPaymentVoucherUploadError.value = "请先选择接管记录和历史付款凭证文件";
    return;
  }
  const updated = await historicalPaymentVoucherUpload.run(
    (file, key) => uploadContractTakeoverPrivateFileWithCapability(projectId, file, file.name, key),
    (fileId) => attachHistoricalPaymentVoucherWithCapability(projectId, takeover.id, { fileId }),
    (fileId) => readAttachedEvidence(projectId, takeover.id, fileId, "historical_payment_voucher")
  );
  if (!updated) return;
  takeovers.value = takeovers.value.map((item) => (item.id === updated.id ? updated : item));
  resetEvidenceDownloadForm(updated);
  if (historicalPaymentVoucherInputRef.value) historicalPaymentVoucherInputRef.value.value = "";
  historicalPaymentVoucherUploadSuccess.value = "历史付款凭证已上传并绑定，请由接管责任人核对后重新提交复核";
}

function openEvidenceDownloadConfirmation(fileId = evidenceDownloadFileId.value) {
  evidenceDownloadFileId.value = fileId;
  const disabledReason = selectedEvidenceDownloadDisabledReason.value;
  if (disabledReason) {
    setMessage(disabledReason, "danger");
    return;
  }
  evidenceDownloadConfirmError.value = "";
  evidenceDownloadConfirmVisible.value = true;
}

async function readOriginalPdf(fileId: string): Promise<Blob> {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前用户不能访问该文件");
  const result = await downloadPrivateFileByTicket(fileId, { accessMode: "preview" }, "pdf-blob");
  if (!result) throw new Error("原件读取失败，请关闭后重试。");
  return result.blob;
}

async function submitEvidenceFileDownload() {
  evidenceDownloading.value = true;
  evidenceDownloadConfirmError.value = "";
  try {
    const ticket = await createContractTakeoverFileDownloadTicketWithCapability(
      evidenceDownloadFileId.value,
      {}
    );
    window.open(apiDownloadUrl(ticket.downloadUrl), "_blank", "noopener");
    evidenceDownloadConfirmVisible.value = false;
    setMessage("已生成短时效下载链接，请在新窗口完成下载。", "success");
  } catch (error) {
    evidenceDownloadConfirmError.value =
      formatUnknownApiError(error, "生成接管资料下载链接失败");
  } finally {
    evidenceDownloading.value = false;
  }
}

function openDepartmentAction(
  side: DepartmentSide,
  action: DepartmentConfirmationAction
) {
  const state = side === "contract" ? contractSideState.value : financeSideState.value;
  const allowed = side === "contract"
    ? departmentAccess.value.canConfirmContract
    : action === "confirm" ? departmentAccess.value.canConfirmFinance : canWithdrawFinanceConfirmation.value;
  if (!allowed || !state) {
    setMessage("当前岗位或当前事实状态不能执行该部门确认操作", "danger");
    return;
  }
  if (state.dirty || state.saving) {
    setMessage("请等待当前部门侧自动保存完成后再确认", "danger");
    return;
  }
  if (side === "finance" && financeBasisStatus.value.status === "stale") {
    setMessage("财务依据已过期，请重新读取并核对后再确认", "danger");
    return;
  }
  departmentAction.value = { side, action };
  departmentActionError.value = "";
  departmentActionVisible.value = true;
}

function resetDepartmentAction() {
  if (departmentActionLoading.value) return;
  departmentActionVisible.value = false;
  departmentAction.value = null;
  departmentActionError.value = "";
}

async function submitDepartmentAction(values: {
  reason: string;
  password: string;
}) {
  const action = departmentAction.value;
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  const state = action?.side === "contract" ? contractSideState.value : financeSideState.value;
  if (!action || !projectId || !takeover || !state) {
    departmentActionError.value = "当前部门修订已变化，请关闭后重试";
    return;
  }
  if (state.dirty || state.saving) {
    departmentActionError.value = "当前部门侧仍有未保存修改，请等待自动保存后重试";
    return;
  }
  if (action.side === "finance" && financeBasisStatus.value.status === "stale") {
    departmentActionError.value = "财务依据已过期，请重新读取并核对后再确认";
    return;
  }

  departmentActionLoading.value = true;
  departmentActionError.value = "";
  try {
    const idempotencyKey = crypto.randomUUID();
    if (action.action === "confirm") {
      if (action.side === "contract") {
        await confirmContractTakeoverContractSideWithCapability(projectId, takeover.id, {
          idempotencyKey,
          expectedRevision: state.revision,
          currentPassword: values.password
        });
      } else {
        const financeModel = state.model as FinanceSideFormModel;
        await confirmContractTakeoverFinanceSideWithCapability(projectId, takeover.id, {
          idempotencyKey,
          expectedRevision: state.revision,
          currentPassword: values.password,
          basedOnContractRevision: financeModel.basedOnContractRevision,
          basedOnFinanceBasisRevision: financeModel.basedOnFinanceBasisRevision
        });
      }
    } else if (action.side === "contract") {
      await withdrawContractTakeoverContractSideConfirmationWithCapability(projectId, takeover.id, {
        idempotencyKey,
        expectedRevision: state.revision,
        currentPassword: values.password,
        reason: values.reason
      });
    } else {
      await withdrawContractTakeoverFinanceSideConfirmationWithCapability(projectId, takeover.id, {
        idempotencyKey,
        expectedRevision: state.revision,
        currentPassword: values.password,
        reason: values.reason
      });
    }
    departmentActionVisible.value = false;
    departmentAction.value = null;
    await refreshDepartmentDetail(takeover.id);
    setMessage(
      action.action === "confirm" ? "部门侧当前修订已确认" : "部门侧确认已撤回",
      "success"
    );
  } catch (error) {
    departmentActionError.value =
      formatUnknownApiError(error, "部门确认操作失败");
  } finally {
    departmentActionLoading.value = false;
  }
}

async function submitAppliedCorrection(payload: {
  correctionScope: ContractTakeoverCorrectionScope;
  correctionOperation: ContractTakeoverCorrectionOperation;
  targetRevision: number;
  targetBalanceRevision?: number;
  deltaCents?: string;
  targetHistoricalPaymentId?: string;
  targetAllocationId?: string;
  targetBalanceEntryId?: string;
  reclassificationTarget?: "historical_advance" | "abnormal_overpay";
  reason: string;
  responsibleUserId: string;
  currentPassword: string;
  file: File;
}) {
  if (!canSubmitAppliedCorrections.value) {
    setMessage("当前岗位不能提交该接管更正", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  if (!projectId || !takeover) {
    setMessage("请先选择已激活的历史合同接管记录", "danger");
    return;
  }
  appliedCorrectionSubmitting.value = true;
  try {
    const uploaded = await uploadContractTakeoverPrivateFileWithCapability(
      projectId,
      payload.file,
      payload.file.name
    );
    await submitContractTakeoverCorrectionWithCapability(projectId, takeover.id, {
      correctionScope: payload.correctionScope,
      correctionOperation: payload.correctionOperation,
      targetRevision: payload.targetRevision,
      ...(payload.targetBalanceRevision === undefined
        ? {}
        : { targetBalanceRevision: payload.targetBalanceRevision }),
      ...(payload.deltaCents === undefined ? {} : { deltaCents: payload.deltaCents }),
      ...(payload.targetHistoricalPaymentId
        ? { targetHistoricalPaymentId: payload.targetHistoricalPaymentId }
        : {}),
      ...(payload.targetAllocationId
        ? { targetAllocationId: payload.targetAllocationId }
        : {}),
      ...(payload.targetBalanceEntryId
        ? { targetBalanceEntryId: payload.targetBalanceEntryId }
        : {}),
      ...(payload.reclassificationTarget
        ? { reclassificationTarget: payload.reclassificationTarget }
        : {}),
      reason: payload.reason,
      responsibleUserId: payload.responsibleUserId,
      attachmentFileId: uploaded.id,
      applicationIdempotencyKey: crypto.randomUUID(),
      currentPassword: payload.currentPassword
    });
    await refreshDepartmentDetail(takeover.id);
    setMessage("接管更正已提交主管复核，原事实与凭证保持不变", "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "提交接管更正失败"), "danger");
  } finally {
    appliedCorrectionSubmitting.value = false;
  }
}

function openCorrectionReview(payload: {
  correctionId: string;
  decision: "apply" | "reject";
}) {
  if (!canReviewAppliedCorrections.value) {
    setMessage("当前岗位不能复核该接管更正", "danger");
    return;
  }
  pendingCorrectionReview.value = payload;
  correctionReviewError.value = "";
  correctionReviewVisible.value = true;
}

function resetCorrectionReview() {
  if (appliedCorrectionReviewing.value) return;
  correctionReviewVisible.value = false;
  correctionReviewError.value = "";
  pendingCorrectionReview.value = null;
}

async function confirmCorrectionReview(values: {
  reason: string;
  password: string;
}) {
  const pending = pendingCorrectionReview.value;
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  if (!pending || !projectId || !takeover) {
    correctionReviewError.value = "更正记录已变化，请关闭后重试";
    return;
  }
  appliedCorrectionReviewing.value = true;
  correctionReviewError.value = "";
  try {
    await reviewContractTakeoverCorrectionWithCapability(
      projectId,
      takeover.id,
      pending.correctionId,
      {
        decision: pending.decision,
        reviewComment: values.reason,
        currentPassword: values.password
      }
    );
    correctionReviewVisible.value = false;
    pendingCorrectionReview.value = null;
    await refreshDepartmentDetail(takeover.id);
    setMessage(
      pending.decision === "apply"
        ? "接管更正已应用并追加审计流水"
        : "接管更正已驳回，原事实未变化",
      "success"
    );
  } catch (error) {
    correctionReviewError.value =
      formatUnknownApiError(error, "复核接管更正失败");
  } finally {
    appliedCorrectionReviewing.value = false;
  }
}

function openCorrectionAttachmentDownload(fileId: string, fileName: string) {
  correctionAttachmentDownloadFileId.value = fileId;
  correctionAttachmentDownloadFileName.value = fileName;
  correctionAttachmentDownloadError.value = "";
  correctionAttachmentDownloadVisible.value = true;
}

function resetCorrectionAttachmentDownload() {
  if (correctionAttachmentDownloading.value) return;
  correctionAttachmentDownloadVisible.value = false;
  correctionAttachmentDownloadFileId.value = "";
  correctionAttachmentDownloadFileName.value = "";
  correctionAttachmentDownloadError.value = "";
}

async function submitCorrectionAttachmentDownload(values: {
  reason: string;
  password: string;
}) {
  const fileId = correctionAttachmentDownloadFileId.value;
  if (!fileId) {
    correctionAttachmentDownloadError.value = "更正依据已变化，请关闭后重试";
    return;
  }
  correctionAttachmentDownloading.value = true;
  correctionAttachmentDownloadError.value = "";
  try {
    const ticket = await createContractTakeoverFileDownloadTicketWithCapability(fileId, {
      confirmationPassword: values.password,
      downloadReason: values.reason
    });
    window.open(apiDownloadUrl(ticket.downloadUrl), "_blank", "noopener");
    correctionAttachmentDownloadVisible.value = false;
    correctionAttachmentDownloadFileId.value = "";
    correctionAttachmentDownloadFileName.value = "";
    setMessage("已生成更正依据短时效下载链接，请在新窗口完成下载。", "success");
  } catch (error) {
    correctionAttachmentDownloadError.value =
      formatUnknownApiError(error, "生成更正依据下载链接失败");
  } finally {
    correctionAttachmentDownloading.value = false;
  }
}

async function submitCompanyEntityCorrection() {
  if (!canManageTakeovers.value) {
    setMessage("当前岗位不能发起历史主体匹配更正", "danger");
    return;
  }
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  const file = selectedCompanyEntityCorrectionFile.value;
  if (!projectId || !takeover || companyEntityCorrectionDisabledReason.value || !file) {
    setMessage(companyEntityCorrectionDisabledReason.value || "请完善主体更正信息", "danger");
    return;
  }
  companyEntityCorrectionSubmitting.value = true;
  try {
    const uploaded = await uploadContractTakeoverPrivateFileWithCapability(
      projectId,
      file,
      file.name
    );
    const result = await submitContractTakeoverCompanyEntityCorrectionWithCapability(projectId, takeover.id, {
      targetCompanyEntityId: companyEntityCorrectionForm.targetCompanyEntityId,
      reason: requiredText(companyEntityCorrectionForm.reason, "更正原因"),
      responsibleUserId: requiredText(
        companyEntityCorrectionForm.responsibleUserId,
        "更正责任人"
      ),
      attachmentFileId: uploaded.id,
      currentPassword: requiredText(companyEntityCorrectionForm.currentPassword, "当前登录密码")
    });
    resetCompanyEntityCorrectionForm();
    await selectTakeover(takeover);
    setMessage(result.message, "success");
  } catch (error) {
    setMessage(formatUnknownApiError(error, "提交主体匹配更正失败"), "danger");
  } finally {
    companyEntityCorrectionSubmitting.value = false;
  }
}

function openCompanyEntityCorrectionReview(
  correctionId: string,
  decision: "approve" | "reject"
) {
  if (!canConfirmTakeovers.value) {
    setMessage("仅合同部主管可以处理历史主体匹配更正", "danger");
    return;
  }
  companyEntityCorrectionReviewTargetId.value = correctionId;
  companyEntityCorrectionReviewDecision.value = decision;
  companyEntityCorrectionReviewError.value = "";
  companyEntityCorrectionReviewVisible.value = true;
}

function resetCompanyEntityCorrectionReview() {
  if (companyEntityCorrectionReviewingId.value) return;
  companyEntityCorrectionReviewVisible.value = false;
  companyEntityCorrectionReviewTargetId.value = "";
  companyEntityCorrectionReviewError.value = "";
}

async function confirmCompanyEntityCorrectionReview(values: {
  reason: string;
  password: string;
}) {
  const projectId = selectedProjectId.value;
  const takeover = selectedRow.value?.takeover;
  const correctionId = companyEntityCorrectionReviewTargetId.value;
  const decision = companyEntityCorrectionReviewDecision.value;
  if (!projectId || !takeover || !correctionId) {
    companyEntityCorrectionReviewError.value = "主体更正上下文已变化，请关闭后重新选择";
    return;
  }
  companyEntityCorrectionReviewingId.value = correctionId;
  companyEntityCorrectionReviewError.value = "";
  try {
    const result = await reviewContractTakeoverCompanyEntityCorrectionWithCapability(
      projectId,
      takeover.id,
      correctionId,
      {
        decision,
        comment: values.reason || undefined,
        currentPassword: values.password
      }
    );
    companyEntityCorrectionReviewVisible.value = false;
    companyEntityCorrectionReviewTargetId.value = "";
    await selectTakeover(takeover);
    setMessage(result.message, "success");
  } catch (error) {
    companyEntityCorrectionReviewError.value =
      formatUnknownApiError(error, "处理主体匹配更正失败");
  } finally {
    companyEntityCorrectionReviewingId.value = "";
  }
}

function openChangeBaselineConfirmation() {
  const takeover = selectedRow.value?.takeover;
  if (!takeover || !canConfirmHistoricalChangeBaseline(takeover, canConfirmTakeovers.value)) {
    setMessage("只有公司级合同部主管可以为已确认且尚未补录基线的历史合同执行本操作", "danger");
    return;
  }
  invalidateChangeBaselineContext(false);
  changeBaselineTargetId.value = takeover.id;
  changeBaselineForm.originalSignedAmountYuan = "";
  changeBaselineForm.preTakeoverPositiveIncreaseYuan = "0";
  changeBaselineError.value = "";
  changeBaselineVisible.value = true;
}

function invalidateChangeBaselineContext(closeDialog: boolean) {
  changeBaselineRequestToken += 1;
  changeBaselineSubmitting.value = false;
  if (!closeDialog) return;
  changeBaselineVisible.value = false;
  changeBaselineTargetId.value = "";
  changeBaselineError.value = "";
}

function cancelChangeBaselineConfirmation() {
  invalidateChangeBaselineContext(true);
}

function isCurrentChangeBaselineRequest(
  token: number,
  projectId: string,
  takeoverId: string,
  capturedSelectedTakeoverId: string
) {
  return token === changeBaselineRequestToken &&
    changeBaselineVisible.value &&
    selectedProjectId.value === projectId &&
    changeBaselineTargetId.value === takeoverId &&
    selectedTakeoverId.value === capturedSelectedTakeoverId &&
    capturedSelectedTakeoverId === takeoverId;
}

async function submitHistoricalChangeBaseline(values: { password: string }) {
  if (changeBaselineSubmitting.value) return;
  const projectId = selectedProjectId.value;
  const takeoverId = changeBaselineTargetId.value;
  const capturedSelectedTakeoverId = selectedTakeoverId.value;
  if (!projectId || !takeoverId || capturedSelectedTakeoverId !== takeoverId) {
    changeBaselineError.value = "当前项目或历史合同已变化，请关闭窗口后重新选择";
    return;
  }

  let originalSignedAmountCents: string;
  let preTakeoverPositiveIncreaseCents: string;
  try {
    originalSignedAmountCents = yuanToCents(
      changeBaselineForm.originalSignedAmountYuan.trim(),
      "原始签约含税金额",
      { allowZero: true }
    );
    preTakeoverPositiveIncreaseCents = yuanToCents(
      changeBaselineForm.preTakeoverPositiveIncreaseYuan.trim(),
      "接管前累计正向增项",
      { allowZero: true }
    );
  } catch (error) {
    changeBaselineError.value = formatUnknownApiError(error, "历史变更基线金额格式不正确");
    return;
  }

  const requestToken = ++changeBaselineRequestToken;
  const requestIsCurrent = () => isCurrentChangeBaselineRequest(
    requestToken,
    projectId,
    takeoverId,
    capturedSelectedTakeoverId
  );
  changeBaselineSubmitting.value = true;
  changeBaselineError.value = "";
  try {
    const result = await confirmContractTakeoverChangeBaselineWithCapability(projectId, takeoverId, {
      originalSignedAmountCents,
      preTakeoverPositiveIncreaseCents,
      currentPassword: values.password
    });
    if (!requestIsCurrent()) return;
    if (result.takeoverId !== takeoverId || result.changeBaselineConfirmed !== true ||
        result.originalBaseAmountCents !== originalSignedAmountCents ||
        result.preTakeoverPositiveIncreaseCents !== preTakeoverPositiveIncreaseCents) {
      throw new Error("服务器返回的历史变更基线与本次确认不一致，请刷新页面核对后再继续");
    }
    const refreshed = await getContractTakeover(projectId, takeoverId);
    if (!requestIsCurrent()) return;
    const refreshedBaseline = historicalChangeBaselineView(refreshed);
    if (refreshedBaseline.status !== "confirmed" ||
        refreshed.originalBaseAmountCents !== originalSignedAmountCents ||
        refreshed.preTakeoverPositiveIncreaseCents !== preTakeoverPositiveIncreaseCents) {
      throw new Error("历史变更基线已提交，但刷新后的事实不完整，请停止发起合同变更并联系管理员核对");
    }
    takeovers.value = takeovers.value.map((item) => item.id === refreshed.id ? refreshed : item);
    changeBaselineForm.originalSignedAmountYuan = "";
    changeBaselineForm.preTakeoverPositiveIncreaseYuan = "";
    setMessage("历史变更基线已一次性确认，后续合同变更将按累计正向增项判断", "success");
    invalidateChangeBaselineContext(true);
  } catch (error) {
    if (!requestIsCurrent()) return;
    changeBaselineError.value = formatUnknownApiError(error, "确认历史变更基线失败");
  } finally {
    if (requestIsCurrent()) {
      changeBaselineSubmitting.value = false;
    }
  }
}

function openSupplementReturn(takeover: ContractTakeoverReadModel) {
  if (!canConfirmTakeovers.value) {
    setMessage("当前岗位不能退回历史合同接管资料", "danger");
    return;
  }
  if (!canReturnTakeoverForSupplement(takeover)) {
    setMessage("只有待复核的接管记录可以退回补充", "danger");
    return;
  }
  supplementReturnSide.value = "supervisor";
  supplementReturnTarget.value = takeover;
  supplementReturnError.value = "";
  supplementReturnVisible.value = true;
}

function openFinanceSupplementReturn(takeover: ContractTakeoverReadModel) {
  if (!departmentAccess.value.canEditFinance) {
    setMessage("当前岗位不能驳回财务核对", "danger");
    return;
  }
  if (!canReturnTakeoverForFinanceSupplement(takeover)) {
    setMessage("只有待财务填写的接管记录可以驳回制单人", "danger");
    return;
  }
  supplementReturnSide.value = "finance";
  supplementReturnTarget.value = takeover;
  supplementReturnError.value = "";
  supplementReturnVisible.value = true;
}

function closeSupplementReturn() {
  if (supplementReturning.value) return;
  supplementReturnVisible.value = false;
  supplementReturnTarget.value = null;
  supplementReturnError.value = "";
}

async function returnSelectedTakeoverForSupplement(values: { reason: string; password: string }) {
  const canReturn = supplementReturnSide.value === "finance"
    ? departmentAccess.value.canEditFinance
    : canConfirmTakeovers.value;
  if (!canReturn) {
    supplementReturnError.value = "当前岗位不能退回历史合同接管资料";
    return;
  }
  const target = supplementReturnTarget.value;
  const projectId = selectedProjectId.value;
  if (!target || !projectId) {
    supplementReturnError.value = "请先选择需要退回补充的接管记录";
    return;
  }

  supplementReturning.value = true;
  supplementReturnError.value = "";
  try {
    const reason = requiredText(values.reason, "退回补充原因");
    const updated = supplementReturnSide.value === "finance"
      ? await returnContractTakeoverForFinanceSupplementWithCapability(projectId, target.id, { reason })
      : await returnContractTakeoverForSupplementWithCapability(projectId, target.id, { reason });
    takeovers.value = takeovers.value.map((item) => (item.id === updated.id ? updated : item));
    selectedTakeoverId.value = updated.id;
    supplementReturnVisible.value = false;
    supplementReturnTarget.value = null;
    setMessage(
      supplementReturnSide.value === "finance"
        ? "财务已驳回制单人，补充后需重新提交财务核对和主管复核"
        : "已退回补充，合同员可补齐资料后重新提交复核",
      "success"
    );
  } catch (error) {
    supplementReturnError.value = formatUnknownApiError(error, "退回补充失败");
  } finally {
    supplementReturning.value = false;
  }
}

function resetCreateForm() {
  Object.assign(createForm, createEmptyForm());
}

function resetCompanyEntityCorrectionForm() {
  Object.assign(companyEntityCorrectionForm, createEmptyCompanyEntityCorrectionForm());
  companyEntityCorrectionFiles.value = [];
}

function resetEvidenceDownloadForm(takeover: ContractTakeoverReadModel | null) {
  evidenceDownloadFileId.value =
    takeover?.evidenceFiles.find((file) => file.canDownload)?.fileId ?? "";
}

function formFromTakeover(takeover: ContractTakeoverReadModel): CreateFormState {
  return {
    code: takeover.contractNo,
    name: takeover.contractName,
    counterparty: takeover.counterparty,
    companyEntityId: takeover.companyEntityId ?? "",
    companyEntityName: takeover.companyEntityName ?? "",
    contractTypeKey: (takeover.contractTypeKey as TakeoverContractTypeKey | null) ?? "",
    amountYuan: centsToYuanInput(takeover.amountCents),
    invoiceType: takeover.invoiceType ?? "",
    taxMode: takeover.taxMode,
    defaultTaxRatePercent: takeover.defaultTaxRatePercent ?? "",
    taxFactSource: takeover.taxFactSource ?? "",
    taxFactExplanation: takeover.taxFactExplanation ?? "",
    pricingItems: takeover.pricingItems.map((item) => ({
      billKey: item.billKey,
      billName: item.billName,
      rowKey: item.rowKey,
      itemCode: item.itemCode ?? "",
      itemName: item.itemName,
      specification: item.specification ?? "",
      unit: item.unit,
      estimatedQuantity: item.estimatedQuantity ?? "",
      taxInclusiveUnitPrice: item.taxInclusiveUnitPrice ?? "",
      taxRatePercentOverride: takeover.taxMode === "multiple_rate" ? item.taxRatePercent ?? "" : "",
      isProvisional: item.isProvisional,
      settlementBasis: item.settlementBasis ?? ""
    })),
    signedAt: takeover.signedAt.slice(0, 10),
    takeoverCutoffDate: takeover.takeoverCutoffDate?.slice(0, 10) ?? "",
    takeoverLevel: takeover.takeoverLevel,
    relationship: takeover.relationship ?? "outside",
    frameworkNoTotal: takeover.frameworkNoTotal === true,
    lifecycleStatus: takeover.lifecycleStatus,
    paymentTermsOriginalText: takeover.paymentTermsOriginalText,
    paymentStages: (takeover.paymentStages ?? []).map((stage) => ({
      rowKey: `saved-${stage.id}`,
      name: stage.name,
      amountMode: stage.fixedAmountCents !== null ? "fixed" : "ratio",
      ratioPercent: stage.ratioBps === null ? "" : formatRatioPercent(stage.ratioBps),
      fixedAmountYuan:
        stage.fixedAmountCents === null ? "" : centsToYuanInput(stage.fixedAmountCents),
      dueDays: String(stage.dueDays),
      requiresInvoice: stage.requiresInvoice,
      allowsEarlyPayment: stage.allowsEarlyPayment,
      allowsInstallments: stage.allowsInstallments
    })),
    historicalSettledYuan: centsToYuanInput(takeover.historicalSettledCents),
    historicalApprovalPendingPaymentYuan: centsToYuanInput(takeover.historicalApprovalPendingPaymentCents),
    historicalApprovedPendingPaymentYuan: centsToYuanInput(takeover.historicalApprovedPendingPaymentCents),
    historicalPaidYuan: centsToYuanInput(takeover.historicalPaidCents),
    historicalProxyPaidYuan: centsToYuanInput(takeover.historicalProxyPaidCents),
    historicalAdvancePaidYuan: centsToYuanInput(takeover.historicalAdvancePaidCents),
    historicalAdvanceDeductedYuan: centsToYuanInput(takeover.historicalAdvanceDeductedCents),
    historicalRetentionWithheldYuan: centsToYuanInput(takeover.historicalRetentionWithheldCents),
    historicalRetentionReleasedYuan: centsToYuanInput(takeover.historicalRetentionReleasedCents),
    otherConfirmedOccupancyYuan: centsToYuanInput(takeover.otherConfirmedOccupancyCents),
    balanceSourceSummary: takeover.balanceSourceSummary ?? "",
    evidenceSummary: takeover.evidenceSummary ?? "",
    responsibleUserId: takeover.responsibleUserId ?? "",
    takeoverLevelAdjustmentReason: takeover.takeoverLevelAdjustmentReason ?? "",
    reviewComment: takeover.reviewComment ?? "",
    acceptanceConclusion: takeover.acceptanceConclusion ?? ""
  };
}

function centsToYuanInput(value: string) {
  return centsTextToYuanText(value).replaceAll(",", "");
}

function createEmptyForm(): CreateFormState {
  return {
    code: "",
    name: "",
    counterparty: "",
    companyEntityId: "",
    companyEntityName: "",
    contractTypeKey: "",
    amountYuan: "",
    invoiceType: "",
    taxMode: "single_rate",
    defaultTaxRatePercent: "",
    taxFactSource: "",
    taxFactExplanation: "",
    pricingItems: [],
    signedAt: todayText(),
    takeoverCutoffDate: "",
    takeoverLevel: "NONE",
    relationship: "outside",
    frameworkNoTotal: false,
    lifecycleStatus: "in_progress",
    paymentTermsOriginalText: "",
    paymentStages: [],
    historicalSettledYuan: "",
    historicalApprovalPendingPaymentYuan: "",
    historicalApprovedPendingPaymentYuan: "",
    historicalPaidYuan: "",
    historicalProxyPaidYuan: "",
    historicalAdvancePaidYuan: "",
    historicalAdvanceDeductedYuan: "",
    historicalRetentionWithheldYuan: "",
    historicalRetentionReleasedYuan: "",
    otherConfirmedOccupancyYuan: "",
    balanceSourceSummary: "",
    evidenceSummary: "",
    responsibleUserId: auth.user?.id ?? "",
    takeoverLevelAdjustmentReason: "",
    reviewComment: "",
    acceptanceConclusion: ""
  };
}

function createEmptyPaymentStage(): TakeoverDirectPaymentStageDraft {
  paymentStageSequence += 1;
  return {
    rowKey: `payment-stage-${paymentStageSequence}`,
    name: "",
    amountMode: "ratio",
    ratioPercent: "",
    fixedAmountYuan: "",
    dueDays: "0",
    requiresInvoice: false,
    allowsEarlyPayment: false,
    allowsInstallments: true
  };
}

function addPaymentStage() {
  createForm.paymentStages.push(createEmptyPaymentStage());
}

function removePaymentStage(index: number) {
  createForm.paymentStages.splice(index, 1);
}

function requiredContractType(value: CreateFormState["contractTypeKey"]): TakeoverContractTypeKey {
  if (!value) throw new Error("请选择原合同类型");
  return value;
}

function formatRatioPercent(ratioBps: number) {
  return (ratioBps / 100).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

function createEmptyPricingItem(): HistoricalPricingItemDraft {
  pricingItemSequence += 1;
  return {
    billKey: "main",
    billName: "历史计价清单",
    rowKey: `manual-${Date.now()}-${pricingItemSequence}`,
    itemCode: "",
    itemName: "",
    specification: "",
    unit: "",
    estimatedQuantity: "",
    taxInclusiveUnitPrice: "",
    taxRatePercentOverride: "",
    isProvisional: false,
    settlementBasis: ""
  };
}

function normalizeTaxFactStatus(
  value: string
): ContractTaxFactCurrentReadModel["status"] {
  if (
    [
      "unconfirmed",
      "draft",
      "frozen",
      "pending_finance_review",
      "pending_contract_confirmation",
      "confirmed"
    ].includes(value)
  ) {
    return value as ContractTaxFactCurrentReadModel["status"];
  }
  return "unconfirmed";
}

function createEmptyImportBatchForm(): ImportBatchFormState {
  return {
    takeoverCutoffDate: todayText(),
    responsibleUserId: auth.user?.id ?? "",
    reviewComment: "",
    acceptanceConclusion: ""
  };
}

function createEmptyCompanyEntityCorrectionForm(): CompanyEntityCorrectionFormState {
  return {
    targetCompanyEntityId: "",
    reason: "",
    responsibleUserId: "",
    currentPassword: ""
  };
}

function moneyCents(key: MoneyFieldKey) {
  return yuanToCents(createForm[key], moneyFields.find((field) => field.key === key)?.label ?? "金额", {
    allowZero: true
  });
}

function requiredText(raw: string, label: string) {
  const value = raw.trim();
  if (!value) {
    throw new Error(`请填写${label}`);
  }

  return value;
}

function importBatchReviewConsequence(status: ContractTakeoverImportBatchReviewStatus) {
  const texts: Record<ContractTakeoverImportBatchReviewStatus, string> = {
    under_review:
      "确认提交批次复核后，应指定合同、预算、财务责任人分别核对资料、金额口径和付款限制。",
    accepted:
      "确认验收通过后，该批次将作为接管复核完成记录；后续单合同仍需按资料和主管确认办理。",
    limited_accepted:
      "确认受限验收后，付款前必须重点核对缺口和限制说明，不能按完全无风险批次处理。",
    disputed: "确认标记争议后，该批次争议解决前不宜作为付款放行依据。"
  };

  return texts[status];
}

function statusTagTheme(tone: ContractTakeoverTone) {
  const themeByTone = {
    default: "default",
    primary: "primary",
    warning: "warning",
    danger: "danger",
    success: "success"
  } as const;

  return themeByTone[tone];
}

function setMessage(text: string, tone: "success" | "danger" | "default") {
  message.value = text;
  messageTone.value = tone;
}

function apiDownloadUrl(url: string) {
  return url.startsWith("/api") ? url : `/api${url}`;
}

function todayText(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
</script>

<style scoped>
.takeover-page {
  width: 100%;
  min-width: 0;
  overflow: hidden;
  color: var(--jg-color-text-primary);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}

.takeover-control-card {
  margin-bottom: var(--jg-space-md);
}

.takeover-control-card__head {
  min-height: 44px;
}

.takeover-metrics-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.takeover-metric-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  font-variant-numeric: tabular-nums;
}

.takeover-metric-chip strong {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.takeover-control-card__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-lg);
}

.takeover-control-card__toolbar .project-picker {
  flex: 0 0 260px;
  max-width: 100%;
}

.takeover-entry-inline {
  flex: 1 1 360px;
  min-width: 0;
}

.takeover-stepper {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: 10px var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  font-size: var(--jg-font-size-meta);
}

.takeover-stepper__label {
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-semibold);
  flex-shrink: 0;
}

.takeover-stepper__list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
  padding: 0;
  list-style: none;
  flex: 1;
  min-width: 0;
}

.takeover-stepper__item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  color: var(--jg-color-text-primary);
  white-space: nowrap;
}

.takeover-stepper__name {
  font-weight: var(--jg-font-weight-medium);
}

.takeover-stepper__status {
  color: var(--jg-color-text-tertiary);
}

.takeover-stepper__current {
  color: var(--jg-color-text-tertiary);
  flex-shrink: 0;
}

.ledger-panel :deep(.t-card__body) {
  padding: 0;
}

@container jg-page (max-width: 760px) {
  .takeover-control-card__toolbar .project-picker {
    flex: 1 1 100%;
  }

  .takeover-metrics-inline {
    width: 100%;
    padding-bottom: var(--jg-space-xs);
  }

  .takeover-stepper {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }

  .takeover-stepper__list {
    width: 100%;
    gap: 6px 12px;
  }
}

.page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.page-head h1 {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  line-height: var(--jg-line-height-title);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
}

.page-head p {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.toolbar,
.list-message,
.panel {
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.toolbar {
  display: grid;
  grid-template-columns: minmax(260px, 1.4fr) repeat(5, minmax(86px, 1fr));
  gap: var(--jg-space-md);
  align-items: end;
  padding: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

@container jg-page (max-width: 760px) {
  .toolbar {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .toolbar .project-picker {
    grid-column: 1 / -1;
  }
}

.project-picker,
.form-section label {
  min-width: 0;
  display: grid;
  gap: 6px;
}

.project-picker span,
.form-section label span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

select,
input[type="date"] {
  width: 100%;
  min-width: 0;
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-primary);
}

.summary-item {
  min-width: 0;
  display: grid;
  gap: 4px;
}

.summary-item span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.summary-item strong {
  font-size: 18px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.tone-default {
  color: var(--jg-color-text-primary);
}

.tone-primary {
  color: var(--jg-color-brand);
}

.tone-warning {
  color: var(--jg-color-warning);
}

.tone-success {
  color: var(--jg-color-success);
}

.tone-danger {
  color: var(--jg-color-danger);
}

.list-message {
  margin-bottom: 16px;
  padding: 10px 12px;
  color: #424955;
  font-size: 12px;
  font-weight: 600;
}

.list-message.success {
  color: #1b6b3a;
  background: #f2fbf5;
}

.list-message.danger {
  color: #b51d2a;
  background: #fff5f5;
}

.panel {
  margin-bottom: 16px;
  overflow: hidden;
}

.workflow-panel {
  display: grid;
  gap: 12px;
  padding: 12px;
}

.workflow-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.workflow-title strong {
  font-size: 14px;
}

.workflow-title span {
  color: #767f8d;
  font-size: 12px;
}

.flow-list {
  display: grid;
  gap: 8px;
}

.takeover-flow {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.flow-row {
  min-width: 0;
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  padding: 8px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
}

.flow-main {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.flow-main strong {
  color: #151922;
  font-size: 13px;
  line-height: 1.3;
}

.flow-main small {
  color: #767f8d;
  font-size: 12px;
  line-height: 1.3;
}

.flow-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #9aa4b2;
}

.operation-section-nav {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}

.operation-section-link {
  min-width: 0;
  display: grid;
  gap: 3px;
  padding: 8px 10px;
  border: 1px solid #e2e7ee;
  border-radius: 3px;
  background: #fff;
  color: #151922;
  text-decoration: none;
}

.operation-section-link strong {
  font-size: 13px;
  line-height: 1.3;
}

.operation-section-link span {
  color: #767f8d;
  font-size: 12px;
  line-height: 1.4;
}

.operation-section-title {
  display: grid;
  gap: 4px;
  margin-bottom: 14px;
}

.operation-section-title span {
  color: #151922;
  font-size: 15px;
  line-height: 1.4;
  font-weight: 700;
}

.operation-section-title small {
  color: #767f8d;
  font-size: 12px;
  line-height: 1.5;
}

.dot-primary {
  background: #0052cc;
}

.dot-warning {
  background: #d97706;
}

.dot-success {
  background: #1b6b3a;
}

.dot-danger {
  background: #b51d2a;
}

.form-section {
  display: grid;
  gap: 12px;
  margin-bottom: 18px;
}

.form-section h2,
.detail-panel h3 {
  margin: 0;
  font-size: 15px;
  line-height: 1.4;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.form-grid.two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.direct-payment-stages {
  display: grid;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: 1px solid var(--jg-color-border);
}

.direct-payment-stage-row {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}

.direct-payment-stage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.level-suggestion {
  min-width: 0;
  display: grid;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid #e2e7ee;
  border-radius: 3px;
  background: #f8fafc;
}

.level-suggestion strong {
  color: #151922;
  font-size: 13px;
}

.level-suggestion-head {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.level-suggestion span {
  color: #5f6673;
  font-size: 12px;
  line-height: 1.5;
}

.wide-field {
  display: grid;
  gap: 6px;
}

.form-actions {
  display: flex;
  gap: 10px;
}

.import-panel {
  min-width: 0;
}

.precheck-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(86px, 1fr));
  gap: 12px;
  margin: 14px 0;
  padding: 12px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
}

.precheck-table {
  margin-top: 12px;
}

.issue-danger {
  color: #b51d2a;
}

.issue-muted {
  color: #4f5b6b;
}

.content-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  align-items: start;
}

.content-grid--with-detail {
  grid-template-columns: minmax(0, 1fr) minmax(460px, 0.72fr);
}

.content-grid > * {
  min-width: 0;
}

.ledger-panel {
  min-width: 0;
}

:deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.detail-panel {
  min-width: 0;
  container-name: takeover-detail;
  container-type: inline-size;
}

.detail-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

.department-workspace {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.detail-title {
  display: grid;
  gap: 4px;
}

.detail-title strong {
  font-size: 16px;
}

.detail-title span,
.empty-detail {
  color: #5f6673;
}

.detail-list {
  display: grid;
  gap: 8px;
  margin: 0;
}

.detail-list div {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 10px;
}

.detail-list.money div {
  grid-template-columns: minmax(116px, 1fr) minmax(0, 1fr);
}

.detail-list.compact {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.detail-list.compact div {
  grid-template-columns: minmax(112px, 0.9fr) minmax(0, 1fr);
}

.detail-list dt {
  color: #767f8d;
  font-size: 12px;
}

.detail-list dd {
  min-width: 0;
  margin: 0;
  color: #151922;
  overflow-wrap: anywhere;
}

.confirmation-summary {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
}

.confirmation-summary p,
.confirm-warning {
  margin: 0;
  color: #424955;
  font-size: 12px;
  line-height: 1.6;
}

.post-confirmation-list {
  margin: 0;
  padding-left: 20px;
  color: #424955;
  font-size: 12px;
  line-height: 1.7;
}

.post-verification {
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid #e2e7ee;
  background: #fff;
}

.post-verification-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.post-verification-head span,
.post-verification-counts dt {
  color: #767f8d;
  font-size: 12px;
}

.post-verification-head strong,
.post-verification-counts dd {
  color: #151922;
  font-weight: 600;
}

.post-verification-counts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
}

.post-verification-counts dd {
  margin: 2px 0 0;
}

.confirm-summary-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding: 10px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
}

.confirm-summary-list div {
  min-width: 0;
}

.confirm-summary-list dt {
  color: #767f8d;
  font-size: 12px;
}

.confirm-summary-list dd {
  margin: 2px 0 0;
  color: #151922;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.excel-import-section,
.pricing-editor,
.pricing-readonly-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.excel-import-section {
  padding: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-subtle);
}

.excel-import-section p,
.section-title-with-action p {
  margin: 4px 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-mini);
  line-height: 1.6;
}

.excel-import-actions,
.section-title-with-action,
.pricing-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.excel-import-actions {
  justify-content: flex-start;
  flex-wrap: wrap;
}

.excel-error-list {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-sm) var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-danger);
  background: var(--jg-color-bg-panel);
  border: 1px solid var(--jg-color-border);
  font-size: var(--jg-font-size-mini);
  line-height: 1.6;
}

.section-title-with-action h2 {
  margin: 0;
}

.pricing-editor-row,
.pricing-readonly-row {
  padding: var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-panel);
}

.pricing-grid {
  margin-top: var(--jg-space-sm);
}

.pricing-checkbox {
  align-content: end;
}

.pricing-readonly-row {
  display: grid;
  grid-template-columns: minmax(160px, 1.3fr) minmax(180px, 1fr) repeat(3, minmax(110px, 0.7fr));
  gap: var(--jg-space-xs) var(--jg-space-sm);
  align-items: center;
  font-size: var(--jg-font-size-table-secondary);
}

.pricing-readonly-row small {
  grid-column: 1 / -1;
  color: var(--jg-color-text-secondary);
}

.upload-feedback {
  grid-column: 1 / -1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.evidence-uploader {
  display: grid;
  grid-template-columns: minmax(140px, 0.8fr) minmax(180px, 1fr) auto;
  gap: 10px;
  align-items: end;
}

.evidence-download-panel {
  display: grid;
  grid-template-columns: repeat(3, minmax(160px, 1fr)) auto;
  gap: 10px;
  align-items: end;
  padding: 10px 12px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
}

.evidence-gap-summary {
  padding: 10px 12px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
  color: #424955;
  font-size: 12px;
  line-height: 1.6;
}

.evidence-checklist {
  display: grid;
  gap: 8px;
}

.evidence-checklist-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 10px 12px;
  border: 1px solid #e2e7ee;
  background: #fff;
}

.evidence-checklist-row span {
  min-width: 0;
  display: grid;
  gap: 3px;
}

.evidence-checklist-row strong {
  color: #151922;
  font-size: 13px;
}

.evidence-checklist-row small {
  color: #5f6673;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.evidence-uploader label,
.evidence-download-panel label {
  min-width: 0;
  display: grid;
  gap: 6px;
}

.evidence-uploader label span,
.evidence-download-panel label span {
  color: #565f6d;
  font-size: 12px;
  font-weight: 600;
}

.evidence-uploader input[type="file"] {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  font-size: 12px;
}

@container takeover-detail (max-width: 720px) {
  .pricing-readonly-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .detail-list.compact,
  .post-verification-counts,
  .evidence-uploader,
  .evidence-download-panel {
    grid-template-columns: 1fr;
  }
}

.correction-form {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid #e2e7ee;
  background: #f8fafc;
}

.correction-hint {
  margin: 0;
  color: #424955;
  font-size: 12px;
  line-height: 1.6;
}

.correction-history {
  display: grid;
  gap: 8px;
}

.correction-history-item {
  display: grid;
  gap: 5px;
  padding: 10px;
  border: 1px solid #e2e7ee;
  background: #fff;
}

.correction-history-item strong {
  color: #151922;
  font-size: 13px;
}

.correction-history-item p {
  margin: 0;
  color: #424955;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.correction-form label {
  min-width: 0;
  display: grid;
  gap: 6px;
}

.correction-form label span {
  color: #565f6d;
  font-size: 12px;
  font-weight: 600;
}

.correction-form input[type="file"] {
  min-width: 0;
  font-size: 12px;
}

.empty-detail {
  min-height: 120px;
  display: grid;
  place-items: center;
  font-size: 13px;
}

.batch-abandon-preview {
  display: grid;
  gap: var(--jg-space-md);
  max-height: min(60vh, 520px);
  overflow-y: auto;
}

@container jg-page (max-width: 1120px) {
  .content-grid {
    grid-template-columns: 1fr;
  }

  .pricing-readonly-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 1080px) {
  .toolbar,
  .form-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .project-picker {
    grid-column: span 2;
  }

  .takeover-flow {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .operation-section-nav {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .department-workspace {
    grid-template-columns: 1fr;
  }
}

@container jg-page (max-width: 620px) {
  .page-head,
  .form-grid,
  .form-grid.two,
  .detail-list div,
  .detail-list.money div,
  .evidence-checklist-row,
  .evidence-uploader,
  .evidence-download-panel {
    grid-template-columns: 1fr;
  }

  .toolbar {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .toolbar .project-picker {
    grid-column: 1 / -1;
  }

  .takeover-flow,
  .operation-section-nav,
  .detail-list.compact,
  .confirm-summary-list,
  .post-verification-counts {
    grid-template-columns: 1fr;
  }

  .page-head {
    display: grid;
  }

  .project-picker {
    grid-column: auto;
  }

  .form-actions {
    flex-wrap: wrap;
  }

  .excel-import-actions,
  .section-title-with-action,
  .pricing-editor-head,
  .pricing-readonly-row {
    display: grid;
    grid-template-columns: 1fr;
  }

  .pricing-readonly-row small {
    grid-column: auto;
  }
}

.takeover-page--editing {
  overflow: clip;
}

.takeover-page--editing .page-head {
  margin-block-end: var(--jg-space-sm);
}

.takeover-view-nav {
  display: flex;
  gap: var(--jg-space-md);
  border-block-end: var(--jg-border-width-base) solid var(--jg-border);
  margin-block-end: var(--jg-space-md);
}

.takeover-view-nav .t-button {
  color: var(--jg-text-main);
  padding-inline: 0;
  border-radius: 0;
}

.takeover-view-nav .t-button[aria-pressed="true"] {
  color: var(--jg-text-strong);
  border-block-end: var(--jg-border-width-accent) solid currentColor;
  font-weight: 600;
}

.takeover-entry {
  display: grid;
  gap: 0;
  min-width: 0;
}

.takeover-entry .form-grid {
  gap: var(--jg-space-md) var(--jg-space-lg);
}

.takeover-entry .form-grid label:not(.t-checkbox),
.takeover-entry .wide-field {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: var(--jg-space-xs);
  color: var(--jg-text-main);
  font-size: var(--jg-font-size-meta);
}

.takeover-entry-fields,
.takeover-original-fields {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.takeover-entry-fields {
  margin-block-end: var(--jg-space-md);
}

.takeover-entry-section {
  border-block-start: var(--jg-border-width-base) solid var(--jg-border);
}

.takeover-entry-section > summary {
  padding-block: var(--jg-space-md);
  cursor: pointer;
  color: var(--jg-text-strong);
  font-size: var(--jg-font-body);
}

.takeover-entry-section > summary small {
  margin-inline-start: var(--jg-space-xs);
  color: var(--jg-text-subtle);
  font-size: var(--jg-font-size-mini);
}

.takeover-pricing {
  border-block-start: 0;
}

.takeover-pricing > summary,
.takeover-original h2 {
  font-size: var(--jg-font-size-section-title);
  font-weight: 700;
}

.takeover-entry-section-content {
  display: grid;
  gap: var(--jg-space-sm);
  padding-block-end: var(--jg-space-md);
}

.takeover-entry-section-content > .t-button {
  justify-self: start;
}

.takeover-original {
  display: grid;
  gap: var(--jg-space-sm);
  padding-block: var(--jg-space-md) var(--jg-space-xl);
}

.takeover-original h2 {
  margin: 0;
}

.takeover-original-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-subtle);
  border-block-end: var(--jg-border-width-base) solid var(--jg-border);
}

.takeover-original-entry span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.takeover-entry-actions {
  position: sticky;
  inset-block-end: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) 0;
  border-block-start: var(--jg-border-width-base) solid var(--jg-border);
  background: var(--jg-color-bg-panel);
}

@media (min-width: 721px) {
  .takeover-entry-actions {
    padding-inline-end: min(9rem, 20%);
  }
}

.takeover-entry-actions > span {
  margin-inline-end: auto;
  color: var(--jg-text-subtle);
  font-size: var(--jg-font-meta);
}

.takeover-task-card,
.takeover-signed-originals {
  display: grid;
  gap: var(--jg-space-sm);
}

.takeover-task-card {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-border);
  background: var(--jg-color-bg-panel);
}

.takeover-task-card header,
.takeover-task-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.takeover-task-card header {
  justify-content: space-between;
}

.takeover-task-card p {
  margin: 0;
  color: var(--jg-text-main);
}

@container jg-page (max-width: 1080px) {
  .takeover-entry .takeover-entry-fields,
  .takeover-entry .takeover-original-fields {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .takeover-entry .takeover-entry-fields {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }

  .takeover-entry .takeover-entry-fields label {
    grid-template-columns: minmax(100px, 0.6fr) minmax(0, 1.1fr);
    align-items: center;
    border-block-end: var(--jg-border-width-base) solid var(--jg-border);
  }

  .takeover-entry .takeover-original-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-sm);
  }
}
</style>
