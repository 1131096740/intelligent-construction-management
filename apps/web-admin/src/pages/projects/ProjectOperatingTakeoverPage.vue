<template>
  <section class="operating-takeover-page jg-responsive-detail">
    <JgPageHeader title="老项目期初补录">
      <template #actions>
        <t-button
          v-if="POL_215_WRITE_UI_ENABLED && canWriteTakeover"
          variant="outline"
          :disabled="!selectedProjectId"
          @click="downloadTemplate"
        >
          下载组合模板
        </t-button>
        <t-button
          v-if="POL_215_WRITE_UI_ENABLED && canWriteTakeover"
          theme="primary"
          :disabled="!selectedProjectId"
          @click="focusImportSection"
        >
          新建补录批次
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="message"
      theme="error"
      :close="false"
    >
      {{ message }}
    </t-alert>

    <t-alert
      v-if="successMessage"
      theme="success"
      :close="false"
    >
      {{ successMessage }}
    </t-alert>

    <section class="jg-ledger-card takeover-ledger-card">
      <div class="jg-ledger-card__toolbar takeover-toolbar">
        <div class="takeover-filters filters">
          <label class="takeover-project-select">
            <span class="sr-only">项目</span>
            <t-select
              v-model="selectedProjectId"
              :options="projectOptions"
              :loading="loadingProjects"
              placeholder="选择项目"
              @change="handleProjectSelectChange"
            />
          </label>
          <label class="takeover-scene-select">
            <span class="sr-only">接管场景</span>
            <t-select
              :model-value="selectedSceneKey"
              :options="sceneOptions"
              :disabled="!selectedProjectId"
              placeholder="选择补录场景"
              data-testid="takeover-scene-select"
              @change="handleSceneSelectChange"
            />
          </label>
          <span v-if="selectedScene" class="takeover-summary">
            {{ selectedScene.description }}
          </span>
          <span v-else class="takeover-summary">
            共 {{ batches.length }} 个补录批次 · 历史应付与资金资料 {{ financialBatches.length }} 批
          </span>
        </div>
      </div>

      <div
        v-if="selectedProjectId"
        class="takeover-pane takeover-section-block"
      >
        <div class="takeover-section-head">
          <h2>历史应付与资金资料</h2>
          <span class="helper-text">历史应付与资金资料在本页只供查询；完成复核并激活后正式进入项目经营账。</span>
        </div>
        <p v-if="mobile && loading" class="helper-text takeover-mobile-status" role="status">正在读取历史应付与资金资料…</p>
        <div v-else-if="mobile && financialBatches.length" class="financial-cards" aria-label="历史应付与资金资料">
          <article v-for="row in financialBatches" :key="row.id" class="financial-card">
            <header>
              <strong>截止日 {{ row.asOfDate }}</strong>
              <t-tag size="small" variant="light">{{ financialBatchStatusLabel(row.status) }}</t-tag>
            </header>
            <dl>
              <div><dt>总行数</dt><dd>{{ row.totalRows }}</dd></div>
              <div><dt>修订</dt><dd>{{ row.revision }}</dd></div>
              <div><dt>冲突阻断</dt><dd>{{ row.blockedRows }}</dd></div>
            </dl>
          </article>
        </div>
        <t-empty v-else-if="mobile" title="暂无历史应付与资金资料" />
        <div v-if="!mobile" class="jg-table-region">
          <JgLedgerTable
            row-key="id"
            scroll-mode="viewport"
            :preferences="financialBatchTablePrefs"
            :data="sortedFinancialBatches"
            :loading="loading"
            size="small"
            hover
            empty="暂无历史应付与资金资料"
            @sort-change="handleFinancialBatchSortChange"
            @reset-preferences="handleResetFinancialBatchPreferences"
          >
            <template #status="{ row }">
              <t-tag size="small" variant="light" :theme="row.status === 'activated' ? 'success' : 'default'">
                {{ financialBatchStatusLabel(row.status) }}
              </t-tag>
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
            </template>
          </JgLedgerTable>
        </div>
      </div>

      <div
        v-if="selectedProjectId && POL_215_WRITE_UI_ENABLED && canWriteTakeover"
        ref="importSectionRef"
        class="panel takeover-pane takeover-form-pane takeover-section-block"
      >
        <div class="takeover-section-head">
          <h2>页面录入 / 粘贴 / Excel 预检</h2>
        </div>
        <div class="takeover-import-inner">
          <div class="form-actions takeover-import-head">
            <t-button
              variant="outline"
              :disabled="!selectedSceneKey"
              @click="openDraftCreate"
            >
              新增页面业务行
            </t-button>
            <span class="helper-text">可直接录入多行；批量复制粘贴和 Excel 预检使用同一套场景字段与校验。</span>
          </div>
          <div v-if="draftRows.length" class="jg-table-region">
            <JgLedgerTable
              row-key="_draftKey"
              :preferences="draftTablePrefs"
              :data="draftTableRows"
              size="small"
              class="draft-table"
              @sort-change="handleDraftSortChange"
              @reset-preferences="handleResetDraftPreferences"
            >
            <template #sceneKey="{ row }">
              {{ sceneLabel(row.sceneKey) }}
            </template>
            <template #businessRef="{ row }">
              {{ String(row.values.businessRef ?? "—") }}
            </template>
            <template #occurredAt="{ row }">
              {{ row.values.occurredAt ? formatBeijingDate(String(row.values.occurredAt)) : "—" }}
            </template>
            <template #amountYuan="{ row }">
              <span class="jg-money">{{ String(row.values.amountYuan ?? "—") }}</span>
            </template>
            <template #actions="{ row }">
              <t-space>
                <t-link @click="openDraftEdit(row._draftIndex)">
                  编辑
                </t-link>
                <t-link
                  theme="danger"
                  @click="removeDraftRow(row._draftIndex)"
                >
                  删除
                </t-link>
              </t-space>
            </template>
            </JgLedgerTable>
          </div>
          <t-upload
            :model-value="excelFiles"
            theme="file-flow"
            :show-thumbnail="false"
            :multiple="false"
            :auto-upload="false"
            :upload-button="null"
            :cancel-upload-button="null"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            :size-limit="{ size: 10 * 1024 * 1024, unit: 'B' }"
            tips="选好 Excel 后，点击下方「Excel 预检（零写入）」校验，并在生成批次草稿时自动上传。"
            @update:model-value="excelFiles = $event"
          />
          <div class="form-actions">
            <t-button
              variant="outline"
              :loading="submitting"
              @click="precheck"
            >
              预检（零写入）
            </t-button>
            <t-button
              variant="outline"
              :loading="submitting"
              :disabled="!excelFiles.length"
              @click="precheckExcel"
            >
              Excel 预检（零写入）
            </t-button>
            <t-button
              theme="primary"
              :loading="submitting"
              :disabled="!precheckResult || !canCreate"
              @click="createBatch"
            >
              {{ sourceError ? "重试生成整批草稿" : "生成整批草稿" }}
            </t-button>
          </div>
          <div
            v-if="sourceError"
            ref="sourceFeedback"
            class="upload-feedback"
          >
            <t-alert
              theme="error"
              :message="sourceError"
              role="alert"
            />
          </div>
          <t-alert
            v-if="precheckResult"
            theme="info"
            :close="false"
            class="precheck-result"
          >
            预检结果：{{ precheckResult.summary?.totalRows ?? 0 }} 行，阻断 {{ precheckResult.summary?.blockedRows ?? 0 }} 行，警告 {{ precheckResult.summary?.warningRows ?? 0 }} 行。
          </t-alert>
        </div>
      </div>

      <div
        v-if="selectedProjectId"
        class="takeover-pane takeover-section-block"
      >
        <div class="takeover-section-head">
          <h2>补录批次</h2>
        </div>
        <div v-if="mobile" class="batch-mobile-list">
          <BusinessMobileCards
            :items="mobileBatches"
            :loading="loading"
            empty-text="暂无老项目补录批次"
            @open="openBatchById"
          />
        </div>
        <div v-else class="jg-table-region">
          <JgLedgerTable
            row-key="id"
            scroll-mode="viewport"
            :preferences="batchTablePrefs"
            :data="sortedBatches"
            :loading="loading"
            size="small"
            hover
            empty="暂无老项目补录批次"
            @row-click="openBatch"
            @sort-change="handleBatchSortChange"
            @reset-preferences="handleResetBatchPreferences"
          >
          <template #status="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="row.status === 'activated' ? 'success' : row.status === 'under_review' ? 'warning' : 'default'"
            >
              {{ batchStatusLabel(row.status) }}
            </t-tag>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
          </template>
          <template #actions="{ row }">
            <t-button size="small" variant="text" theme="primary" @click.stop="openBatchById(row.id)">查看批次</t-button>
          </template>
          </JgLedgerTable>
        </div>

        <div
          v-if="detail"
          class="takeover-detail-section"
        >
          <div class="detail-head">
            <div class="detail-head__title">
              <h2>批次行复核</h2>
              <span class="helper-text">{{ detail.batchNo }} · {{ batchStatusLabel(detail.status) }} · 修订 {{ detail.revision }}</span>
            </div>
            <div class="detail-head__actions">
              <t-button
                v-if="detail.canWithdraw"
                theme="warning"
                variant="outline"
                :disabled="actionSubmitting"
                @click="openWithdrawBatchDialog"
              >
                撤回至草稿
              </t-button>
              <t-button
                v-if="detail.canResubmit"
                theme="primary"
                :loading="actionSubmitting"
                @click="resubmitBatchDraft"
              >
                重新提交复核
              </t-button>
              <t-popconfirm
                v-if="detail.canDeleteDraft"
                content="彻底删除此未确认接管草稿及其明细、附件关联？审计记录保留，删除后无法恢复。"
                confirm-btn="确认删除"
                cancel-btn="保留草稿"
                @confirm="deleteBatchDraft"
              >
                <t-button
                  theme="danger"
                  variant="outline"
                  :disabled="actionSubmitting"
                >
                  删除批次草稿
                </t-button>
              </t-popconfirm>
              <template v-if="POL_215_WRITE_UI_ENABLED">
                <t-button
                  v-if="canShowConfirmButton('finance')"
                  :theme="isProfessionPendingForUser('finance') ? 'primary' : 'default'"
                  :variant="isProfessionPendingForUser('finance') ? 'base' : 'outline'"
                  :disabled="actionSubmitting || isProfessionConfirmed('finance')"
                  @click="requestConfirm('finance')"
                >
                  {{ isProfessionConfirmed("finance") ? "财务已确认" : "财务确认" }}
                </t-button>
                <t-button
                  v-if="canShowConfirmButton('contract')"
                  :theme="isProfessionPendingForUser('contract') ? 'primary' : 'default'"
                  :variant="isProfessionPendingForUser('contract') ? 'base' : 'outline'"
                  :disabled="actionSubmitting || isProfessionConfirmed('contract')"
                  @click="requestConfirm('contract')"
                >
                  {{ isProfessionConfirmed("contract") ? "合同已确认" : "合同确认" }}
                </t-button>
                <t-button
                  v-if="canActivate"
                  :theme="canActivateNow ? 'primary' : 'default'"
                  :variant="canActivateNow ? 'base' : 'outline'"
                  :disabled="actionSubmitting || !canActivateNow"
                  @click="requestActivate"
                >
                  激活批次
                </t-button>
              </template>
            </div>
          </div>
          <div
            v-if="confirmationStatusTags.length"
            class="detail-confirmation-status"
            aria-label="专业确认进度"
          >
            <span class="detail-confirmation-status__label">专业确认进度</span>
            <t-tag
              v-for="item in confirmationStatusTags"
              :key="item.profession"
              size="small"
              variant="light"
              :theme="item.confirmed ? 'success' : 'warning'"
              :title="item.tooltip || undefined"
            >
              {{ item.label }}
            </t-tag>
          </div>
          <t-alert
            v-if="detail.status !== 'activated' && !canActivateNow && activateBlockedReason"
            theme="warning"
            :close="false"
            :message="activateBlockedReason"
            class="detail-activate-hint"
          />
          <t-alert
            v-if="deleteBatchError"
            theme="error"
            :message="deleteBatchError"
            role="alert"
          />
          <JgLedgerTable
            row-key="id"
            :preferences="rowTablePrefs"
            :data="sortedDetailRows"
            size="small"
            hover
            empty="暂无接管行"
            @sort-change="handleRowSortChange"
            @reset-preferences="handleResetRowPreferences"
          >
            <template #sceneKey="{ row }">
              {{ sceneLabel(row.sceneKey) }}
            </template>
            <template #values="{ row }">
              {{ String(row.values.businessRef ?? "—") }}
            </template>
            <template #counterparty="{ row }">
              {{ takeoverRowCounterparty(row) }}
            </template>
            <template #summary="{ row }">
              <JgLedgerSummaryCell :text="takeoverRowSummary(row)" />
            </template>
            <template #occurredAt="{ row }">
              {{ row.values.occurredAt ? formatBeijingDate(String(row.values.occurredAt)) : "—" }}
            </template>
            <template #amountYuan="{ row }">
              <span class="jg-amount jg-money">{{ row.amountYuan ?? "—" }}</span>
            </template>
            <template #issues="{ row }">
              <JgLedgerSummaryCell :text="issueMessages(row)" />
            </template>
            <template #reviewStatus="{ row }">
              {{ reviewStatusLabel(row.reviewStatus) }}
            </template>
            <template #actions="{ row }">
              <t-space v-if="POL_215_WRITE_UI_ENABLED && (canManage || canUploadAttachments)">
                <t-link
                  v-if="canManage"
                  :disabled="detail.status === 'activated'"
                  @click="openRowEdit(row)"
                >
                  编辑
                </t-link>
                <t-link
                  v-if="canUploadAttachments"
                  :disabled="detail.status === 'activated'"
                  @click="selectAttachmentTarget(row)"
                >
                  附件
                </t-link>
              </t-space>
              <span v-else>—</span>
            </template>
          </JgLedgerTable>
          <div
            v-if="POL_215_WRITE_UI_ENABLED && (canUploadAttachments || attachedGroups.length)"
            class="attachment-panel"
          >
            <h3 class="attachment-panel__title">批次附件与证据来源</h3>
            <p class="helper-text">
              原始 Excel 已绑定到批次；可继续补充批次或具体行的依据文件。附件只保存文件关联，不把附件文件名写入 Excel 字段。
            </p>
            <div
              v-if="canUploadAttachments"
              class="attachment-form"
            >
              <div
                v-if="attachmentTargetRow"
                class="attachment-target"
              >
                当前附件目标：第 {{ attachmentTargetRow.rowNo }} 行 · {{ String(attachmentTargetRow.values.businessRef ?? "—") }}
                <t-link @click="clearAttachmentTarget">
                  改为批次附件
                </t-link>
              </div>
              <label class="attachment-field">
                <span class="attachment-field__label">
                  附件用途 <span class="attachment-field__required">* 必填</span>
                </span>
                <t-input
                  v-model="attachmentPurpose"
                  :disabled="actionSubmitting"
                  placeholder="附件用途，例如：付款凭据、对账单"
                />
              </label>
              <t-upload
                :model-value="attachmentFiles"
                :disabled="actionSubmitting"
                theme="file-flow"
                :show-thumbnail="false"
                :multiple="true"
                :auto-upload="false"
                :upload-button="null"
                :cancel-upload-button="null"
                tips="选好文件并填写上方「附件用途」后，点击下方按钮一并上传并关联。"
                @update:model-value="attachmentFiles = $event"
              />
              <div class="attachment-actions">
                <t-button
                  theme="primary"
                  :loading="actionSubmitting"
                  :disabled="!attachmentFiles.length"
                  @click="attachFiles"
                >
                  {{ attachmentError ? "重试上传" : attachmentTargetRow ? "关联到当前行" : "关联到批次" }}
                </t-button>
                <span
                  v-if="attachmentFiles.length && !attachmentPurpose.trim()"
                  class="helper-text"
                >
                  请先填写上方「附件用途」再点击{{ attachmentTargetRow ? "关联到当前行" : "关联到批次" }}
                </span>
              </div>
            </div>
            <t-alert
              v-if="attachmentValidationError"
              theme="warning"
              :message="attachmentValidationError"
            />
            <div
              v-if="attachmentError"
              ref="attachmentFeedback"
              class="upload-feedback"
            >
              <t-alert
                theme="error"
                :message="attachmentError"
                role="alert"
              />
            </div>
            <t-alert
              v-if="attachmentSuccess"
              theme="success"
              :message="attachmentSuccess"
            />
            <ul v-if="attachedGroups.length" class="attachment-list">
              <li v-for="group in attachedGroups" :key="group.id">
                {{ group.scopeLabel }} · {{ group.purpose }} · {{ group.fileCount }} 份文件
              </li>
            </ul>
          </div>
        </div>
      </div>

    </section>

    <ApprovalProgressPanel
      v-if="detail?.id"
      business-type="operating_takeover_batch"
      :business-id="detail.id"
      :refresh-key="`${detail.id}:${detail.status}:${detail.revision ?? ''}`"
    />

    <ContractRelationshipLedger :project-id="selectedProjectId" />
  </section>

  <t-dialog
    attach="body"
    v-model:visible="draftDialogVisible"
    :header="draftRowIndex === null ? '新增页面业务行' : '编辑页面业务行'"
    width="min(720px, 94vw)"
    :confirm-btn="{ content: '保存行', loading: actionSubmitting }"
    @confirm="saveDraftRow"
  >
    <div class="takeover-dialog-stack">
      <t-alert
        theme="info"
        :close="false"
        message="如「相对方」下拉显示暂无数据，请先前往「合作单位档案」新建该单位后再刷新选择。"
      />
      <t-alert
        v-if="draftDialogError"
        theme="error"
        :close="false"
        :message="draftDialogError"
        role="alert"
      />
      <t-form label-align="top">
        <t-form-item label="接管场景">
          <t-select
            v-model="draftSceneKey"
            :options="sceneOptions"
            :disabled="draftRowIndex !== null"
          />
        </t-form-item>
        <BusinessEntryForm
          v-if="draftScene"
          v-model="draftPayload"
          :definition="draftScene"
          :options-by-field="draftEntryOptionsByField"
        />
      </t-form>
    </div>
  </t-dialog>

  <t-dialog
    attach="body"
    v-model:visible="rowEditDialogVisible"
    header="编辑接管批次行"
    width="min(720px, 94vw)"
    :confirm-btn="{ content: '保存复核行', loading: actionSubmitting }"
    @confirm="saveRowEdit"
  >
    <div class="takeover-dialog-stack">
      <t-alert
        theme="info"
        :close="false"
        message="如「相对方」下拉显示暂无数据，请先前往「合作单位档案」新建该单位后再刷新选择。"
      />
      <t-alert
        v-if="rowEditError"
        theme="error"
        :close="false"
        :message="rowEditError"
        role="alert"
      />
      <t-form label-align="top">
        <BusinessEntryForm
          v-if="editingScene"
          v-model="editingPayload"
          :definition="editingScene"
          :options-by-field="editingEntryOptionsByField"
        />
        <t-form-item label="重复说明">
          <t-input v-model="editingDuplicateNote" />
        </t-form-item>
        <t-form-item label="复核结论">
          <t-textarea
            v-model="editingReviewConclusion"
            :autosize="{ minRows: 2, maxRows: 4 }"
          />
        </t-form-item>
      </t-form>
    </div>
  </t-dialog>

  <t-dialog
    attach="body"
    v-model:visible="confirmationDialogVisible"
    header="确认专业复核"
    :confirm-btn="{ content: '确认提交', loading: actionSubmitting }"
    @confirm="confirm"
  >
    <div class="takeover-dialog-stack">
      <t-alert
        theme="warning"
        :close="false"
      >
        本次将以当前批次版本提交{{ professionLabel(confirmationProfession) }}确认；提交后如需修改行，必须重新复核。
      </t-alert>
      <t-alert
        v-if="confirmError"
        theme="error"
        :close="false"
        :message="confirmError"
        role="alert"
      />
    </div>
  </t-dialog>

  <t-dialog
    attach="body"
    v-model:visible="activationDialogVisible"
    header="确认激活历史经营接管"
    :confirm-btn="{ content: '确认激活', loading: actionSubmitting }"
    @confirm="activate"
  >
    <div class="takeover-dialog-stack">
      <t-alert
        theme="warning"
        :close="false"
      >
        激活后全部业务行将写入正式经营账；已激活原始行不能直接修改。
      </t-alert>
      <t-alert
        v-if="activateError"
        theme="error"
        :close="false"
        :message="activateError"
        role="alert"
      />
    </div>
  </t-dialog>

  <t-dialog
    attach="body"
    :visible="sceneSwitchDialogVisible"
    header="确认切换补录场景"
    width="min(92vw, 480px)"
    :close-on-overlay-click="false"
    destroy-on-close
    :confirm-btn="{ content: '确认切换并清空草稿', theme: 'warning' }"
    cancel-btn="保留当前草稿"
    data-testid="takeover-scene-switch-dialog"
    @confirm="confirmSceneSwitch"
    @cancel="cancelSceneSwitch"
    @close="cancelSceneSwitch"
  >
    <div class="takeover-dialog-stack">
      <t-alert
        theme="warning"
        :close="false"
      >
        当前已有未保存的补录草稿（页面业务行、已选 Excel 或预检结果）；切换到「{{ pendingSwitchSceneLabel }}」后将清空当前未保存草稿，确认继续切换吗？
      </t-alert>
    </div>
  </t-dialog>

  <ApprovalWithdrawDialog
    v-model:visible="withdrawDialogVisible"
    title="撤回历史经营接管批次"
    :facts="withdrawDialogFacts"
    extra-hint="撤回后批次将回到草稿状态，您可继续编辑行明细并重新提交复核，或删除该草稿批次。"
    :loading="actionSubmitting"
    :error="withdrawError"
    confirm-text="确认撤回"
    cancel-text="继续等待确认"
    @confirm="confirmWithdrawBatch"
  />
</template>

<script setup lang="ts">
import { useRoute } from "vue-router";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import ContractRelationshipLedger from "../../components/ContractRelationshipLedger.vue";
import type { BusinessEntryDraftPayload } from "@jiangkong/shared-domain";
import type { TableSort, UploadFile } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import BusinessMobileCards, { type BusinessMobileCard } from "../../components/BusinessMobileCards.vue";
import { usePersonnelMobile } from "../organization/use-personnel-mobile";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { listBusinessParties } from "../../api/contract-workbench.api";
import { fetchProjectOperatingProfile } from "../../api/project-operating-profile.api";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import {
  parseSortableNumber,
  parseSortableTimestamp,
  resolveNextProjectTableSort
} from "./project-ledger-table.helpers";
import {
  activateOperatingTakeover,
  addOperatingTakeoverAttachmentGroup,
  confirmOperatingTakeover,
  createOperatingTakeoverBatch,
  downloadOperatingTakeoverTemplate,
  fetchOperatingTakeoverBatches,
  fetchOperatingTakeoverCapability,
  fetchOperatingTakeoverDetail,
  deleteOperatingTakeoverDraft,
  fetchHistoricalFinancialTakeoverBatches,
  precheckOperatingTakeoverXlsx,
  submitOperatingTakeoverBatch,
  updateOperatingTakeoverRow,
  uploadOperatingTakeoverSourceFile,
  withdrawOperatingTakeoverBatch,
  type OperatingTakeoverBatchReadModel,
  type OperatingTakeoverConfirmedProfessionReadModel,
  type OperatingTakeoverDetailReadModel,
  type OperatingTakeoverPrecheckReadModel,
  type OperatingTakeoverProfession,
  type OperatingTakeoverRowReadModel,
  type OperatingTakeoverSceneReadModel,
  type HistoricalFinancialTakeoverBatchReadModel,
  precheckOperatingTakeover
} from "../../api/operating-takeover.api";

const POL_215_WRITE_UI_ENABLED = true;
const importSectionRef = ref<HTMLElement | null>(null);
function focusImportSection() {
  importSectionRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const projects = ref<ProjectOptionReadModel[]>([]);
const scenes = ref<OperatingTakeoverSceneReadModel[]>([]);
const batches = ref<OperatingTakeoverBatchReadModel[]>([]);
const financialBatches = ref<HistoricalFinancialTakeoverBatchReadModel[]>([]);
const mobile = usePersonnelMobile();
const mobileBatches = computed<BusinessMobileCard[]>(() => batches.value.map(row => ({
  id: row.id,
  title: row.batchNo,
  status: batchStatusLabel(row.status),
  facts: [
    { label: "总行数", value: String(row.totalRows) },
    { label: "阻断", value: String(row.blockedRows) },
    { label: "警告", value: String(row.warningRows) }
  ],
  nextAction: "查看批次"
})));
const detail = ref<OperatingTakeoverDetailReadModel | null>(null);
function readRouteQueryString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const route = useRoute();
const selectedProjectId = ref(readRouteQueryString(route.query.projectId));
const selectedSceneKey = ref("");
const excelFiles = ref<UploadFile[]>([]);
const sourceError = ref("");
const attachmentValidationError = ref("");
const attachmentError = ref("");
const attachmentSuccess = ref("");
const sourceFeedback = ref<HTMLElement | null>(null);
const attachmentFeedback = ref<HTMLElement | null>(null);
watch(sourceError, (value) => {
  if (value) sourceFeedback.value?.scrollIntoView({ block: "center", inline: "nearest" });
}, { flush: "post" });
watch(attachmentError, (value) => {
  if (value) attachmentFeedback.value?.scrollIntoView({ block: "center", inline: "nearest" });
}, { flush: "post" });
let uploadGeneration = 0;
let uploadedFiles = new WeakMap<File, { key: string; id?: string }>();
async function uploadRetainedFile(projectId: string, file: File) {
  let receipt = uploadedFiles.get(file);
  if (!receipt) { receipt = { key: crypto.randomUUID() }; uploadedFiles.set(file, receipt); }
  if (!receipt.id) receipt.id = (await uploadOperatingTakeoverFileWithCapability(projectId, file, receipt.key)).id;
  return receipt.id;
}
function localUploadError(error: unknown, fallback: string) {
  return `${formatUnknownApiError(error, fallback)} 已保留所选文件，请重试；文件过大时请压缩后重新选择。`;
}
const pendingSourceFile = ref<File | null>(null);
const pendingSceneKey = ref<string | undefined>();
const draftRows = ref<Array<{ sceneKey: string; definitionVersion?: number; values: Record<string, unknown> }>>([]);
const pendingRows = ref<Array<{ sceneKey?: string; definitionVersion?: number; values: Record<string, unknown> }>>([]);
const precheckResult = ref<OperatingTakeoverPrecheckReadModel | null>(null);
const actions = ref<Record<string, boolean>>({});
const confirmationProfessions = ref<Record<OperatingTakeoverProfession, boolean>>({ contract: false, finance: false });
const loading = ref(false);
const loadingProjects = ref(false);
const submitting = ref(false);
const message = ref("");
const successMessage = ref("");
const draftDialogVisible = ref(false);
const draftDialogError = ref("");
const draftInitialSnapshot = ref("");
const draftRowIndex = ref<number | null>(null);
const draftSceneKey = ref("");
const draftValues = ref<Record<string, string>>({});
const rowEditDialogVisible = ref(false);
const rowEditError = ref("");
const editingInitialSnapshot = ref("");
const editingRow = ref<OperatingTakeoverRowReadModel | null>(null);
const editingValues = ref<Record<string, string>>({});
const editingReviewConclusion = ref("");
const businessPartyNames = ref<string[]>([]);
const participatingCompanyNames = ref<string[]>([]);
const attachmentFiles = ref<UploadFile[]>([]);
const attachmentPurpose = ref("");
const attachmentTargetRowId = ref<string | null>(null);
const confirmationDialogVisible = ref(false);
const confirmationProfession = ref<OperatingTakeoverProfession>("finance");
const confirmError = ref("");
const activationDialogVisible = ref(false);
const activateError = ref("");
const actionSubmitting = ref(false);
const sceneSwitchDialogVisible = ref(false);
const pendingSwitchSceneKey = ref("");
const hasUnsavedImportDraft = computed(
  () =>
    draftRows.value.length > 0 ||
    pendingRows.value.length > 0 ||
    excelFiles.value.length > 0 ||
    Boolean(pendingSourceFile.value) ||
    Boolean(precheckResult.value)
);
const pendingSwitchSceneLabel = computed(
  () => scenes.value.find((scene) => scene.key === pendingSwitchSceneKey.value)?.name ?? "目标场景"
);

function handleSceneSelectChange(rawNextSceneKey: unknown) {
  const nextSceneKey =
    typeof rawNextSceneKey === "string" ? rawNextSceneKey : String(rawNextSceneKey ?? "");
  if (!nextSceneKey || nextSceneKey === selectedSceneKey.value) return;
  if (hasUnsavedImportDraft.value) {
    pendingSwitchSceneKey.value = nextSceneKey;
    sceneSwitchDialogVisible.value = true;
    return;
  }
  selectedSceneKey.value = nextSceneKey;
}

function cancelSceneSwitch() {
  sceneSwitchDialogVisible.value = false;
  pendingSwitchSceneKey.value = "";
}

function confirmSceneSwitch() {
  const nextSceneKey = pendingSwitchSceneKey.value;
  sceneSwitchDialogVisible.value = false;
  pendingSwitchSceneKey.value = "";
  if (!nextSceneKey || nextSceneKey === selectedSceneKey.value) return;
  selectedSceneKey.value = nextSceneKey;
}

const deleteBatchError = ref("");
const draftDialogDirty = computed(
  () =>
    draftDialogVisible.value &&
    Boolean(draftInitialSnapshot.value) &&
    JSON.stringify({ sceneKey: draftSceneKey.value, values: nonEmptyValues(draftValues.value) }) !==
      draftInitialSnapshot.value
);
const rowEditDialogDirty = computed(
  () =>
    rowEditDialogVisible.value &&
    Boolean(editingInitialSnapshot.value) &&
    JSON.stringify({
      values: nonEmptyValues(editingValues.value),
      duplicateNote: editingDuplicateNote.value,
      reviewConclusion: editingReviewConclusion.value
    }) !== editingInitialSnapshot.value
);
const operatingTakeoverLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      draftDialogDirty.value ||
      rowEditDialogDirty.value ||
      draftRows.value.length > 0 ||
      pendingRows.value.length > 0 ||
      Boolean(pendingSourceFile.value)
  ),
  message: "当前历史经营接管有尚未生成批次的录入内容，离开后将丢失，确定要离开吗？"
});

const PROFESSION_ORDER: readonly OperatingTakeoverProfession[] = ["contract", "finance"];
const sceneOptions = computed(() => scenes.value.map((scene) => ({ label: scene.name, value: scene.key })));
const selectedScene = computed(() => scenes.value.find((scene) => scene.key === selectedSceneKey.value));
const canActivate = computed(() => actions.value.activate === true && detail.value?.status !== "activated");
const effectiveRequiredProfessions = computed<OperatingTakeoverProfession[]>(() => {
  if (!detail.value) return [];
  if (Array.isArray(detail.value.requiredProfessions)) {
    return detail.value.requiredProfessions;
  }
  const derived = new Set<OperatingTakeoverProfession>();
  const sceneKeys = detail.value.rows.length
    ? detail.value.rows.map((row) => row.sceneKey)
    : detail.value.sceneKeys;
  for (const key of sceneKeys) {
    const scene = scenes.value.find((item) => item.key === key);
    for (const profession of scene?.requiredProfessions ?? []) {
      derived.add(profession);
    }
  }
  return PROFESSION_ORDER.filter((profession) => derived.has(profession));
});
const effectiveConfirmedProfessions = computed<OperatingTakeoverConfirmedProfessionReadModel[]>(() => {
  if (!detail.value) return [];
  if (Array.isArray(detail.value.confirmedProfessions)) {
    return detail.value.confirmedProfessions;
  }
  if (detail.value.status === "activated") {
    return effectiveRequiredProfessions.value.map((profession) => {
      const match = detail.value?.confirmations.find((item) => item.profession === profession);
      return {
        profession,
        confirmedByUserId: "",
        confirmedByName: "",
        confirmedAt: match?.confirmedAt ?? "",
        revision: match?.revision ?? detail.value?.revision ?? 0
      };
    });
  }
  return [];
});
const effectiveMissingProfessions = computed<OperatingTakeoverProfession[]>(() => {
  if (!detail.value) return [];
  if (Array.isArray(detail.value.missingProfessions)) {
    return detail.value.missingProfessions;
  }
  const confirmedSet = new Set(effectiveConfirmedProfessions.value.map((item) => item.profession));
  return effectiveRequiredProfessions.value.filter((profession) => !confirmedSet.has(profession));
});
const canActivateNow = computed(() => {
  if (!canActivate.value || !detail.value) return false;
  if (typeof detail.value.canActivateNow === "boolean") {
    return detail.value.canActivateNow;
  }
  return detail.value.blockedRows === 0 && effectiveMissingProfessions.value.length === 0;
});
const activateBlockedReason = computed(() => {
  if (!detail.value || detail.value.status === "activated") return "";
  if (typeof detail.value.activateBlockedReason === "string" && detail.value.activateBlockedReason.trim()) {
    return detail.value.activateBlockedReason.trim();
  }
  if (detail.value.canActivateNow === true) return "";
  if (effectiveMissingProfessions.value.length > 0) {
    return `需先完成${effectiveMissingProfessions.value.map((profession) => professionLabel(profession)).join("、")}确认后才能激活`;
  }
  if (detail.value.blockedRows > 0) {
    return "存在未解决的阻断行，暂不能激活";
  }
  return "";
});
const confirmationStatusTags = computed(() => {
  if (!detail.value) return [];
  return effectiveRequiredProfessions.value.map((profession) => {
    const record = effectiveConfirmedProfessions.value.find((item) => item.profession === profession);
    const shortLabel = profession === "contract" ? "合同" : "财务";
    const roleLabel = profession === "contract" ? "合同主管" : "财务主管";
    if (record) {
      const confirmerName = record.confirmedByName?.trim() ?? "";
      return {
        profession,
        confirmed: true,
        label: `${shortLabel}确认：已确认${confirmerName ? `（${confirmerName}）` : ""}`,
        tooltip: record.confirmedAt ? `确认时间：${formatBeijingDateTime(record.confirmedAt)}` : ""
      };
    }
    return {
      profession,
      confirmed: false,
      label: `${shortLabel}确认：待${roleLabel}确认`,
      tooltip: ""
    };
  });
});
const canCreate = computed(() => actions.value.create === true);
const canManage = computed(() => actions.value.manage === true);
const canWriteTakeover = computed(() => canManage.value || canCreate.value);
const canUploadAttachments = computed(
  () => actions.value.fileUpload === true || actions.value.file_upload === true || canManage.value
);
const draftScene = computed(() => scenes.value.find((scene) => scene.key === draftSceneKey.value));
const editingScene = computed(() => scenes.value.find((scene) => scene.key === editingRow.value?.sceneKey));
const draftPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: draftSceneKey.value, definitionVersion: draftScene.value?.version ?? 0, values: draftValues.value }),
  set: (payload) => { draftValues.value = stringValues(payload.values); }
});
const editingPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: editingRow.value?.sceneKey ?? "", definitionVersion: editingScene.value?.version ?? 0, values: editingValues.value }),
  set: (payload) => { editingValues.value = stringValues(payload.values); }
});
function buildNamedSelectOptions(names: readonly string[], currentValue: string | undefined) {
  const seen = new Set<string>();
  const options: Array<{ label: string; value: string }> = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    options.push({ label: name, value: name });
  }
  const existing = currentValue?.trim() ?? "";
  if (existing && !seen.has(existing)) {
    options.unshift({ label: `${existing}（未在合作单位档案中）`, value: existing });
  }
  return options;
}
function buildEntryOptionsByField(values: Record<string, string>) {
  const combinedPartyAndCompany = [...businessPartyNames.value, ...participatingCompanyNames.value];
  return {
    counterpartyName: buildNamedSelectOptions(businessPartyNames.value, values.counterpartyName),
    costBearingCompanyName: buildNamedSelectOptions(participatingCompanyNames.value, values.costBearingCompanyName),
    actualPayerName: buildNamedSelectOptions(combinedPartyAndCompany, values.actualPayerName),
    payeeName: buildNamedSelectOptions(combinedPartyAndCompany, values.payeeName)
  };
}
const draftEntryOptionsByField = computed(() => buildEntryOptionsByField(draftValues.value));
const editingEntryOptionsByField = computed(() => buildEntryOptionsByField(editingValues.value));
const attachmentTargetRow = computed(() => detail.value?.rows.find((row) => row.id === attachmentTargetRowId.value) ?? null);
const attachedGroups = computed(() => {
  if (!detail.value) return [];
  const batchGroups = (detail.value.attachmentGroups ?? []).map((group) => ({
    id: group.id,
    scopeLabel: "批次附件",
    purpose: group.purpose,
    fileCount: group.links.length
  }));
  const rowGroups = detail.value.rows.flatMap((row) =>
    row.attachmentGroups.map((group) => ({
      id: group.id,
      scopeLabel: `第 ${row.rowNo} 行`,
      purpose: group.purpose,
      fileCount: group.links.length
    }))
  );
  return [...batchGroups, ...rowGroups];
});
const auth = getActiveStoreRegistry() ? useAuthStore() : null;

interface DraftTableRow {
  _draftKey: string;
  _draftIndex: number;
  sceneKey: string;
  definitionVersion?: number;
  values: Record<string, unknown>;
}

const DEFAULT_TAKEOVER_BATCH_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};
const DEFAULT_TAKEOVER_FINANCIAL_SORT: PersonalTableSort = {
  key: "asOfDate",
  direction: "desc"
};
const DEFAULT_TAKEOVER_ROW_SORT: PersonalTableSort = {
  key: "rowNo",
  direction: "asc"
};
const DEFAULT_TAKEOVER_DRAFT_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};

const batchColumns: readonly JgLedgerColumnDefinition<OperatingTakeoverBatchReadModel>[] = [
  { key: "batchNo", label: "批次编号", required: true, fixed: "left", defaultWidth: 192, minWidth: 160, cellRole: "code" },
  { key: "status", label: "状态", defaultWidth: 120, minWidth: 96, cellRole: "short" },
  { key: "totalRows", label: "总行数", defaultWidth: 96, minWidth: 80, align: "right", cellRole: "short", sortable: true },
  { key: "blockedRows", label: "阻断", defaultWidth: 92, minWidth: 76, align: "right", cellRole: "short", sortable: true },
  { key: "warningRows", label: "警告", defaultWidth: 92, minWidth: 76, align: "right", cellRole: "short", sortable: true },
  { key: "createdAt", label: "创建时间", defaultWidth: 168, minWidth: 140, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 112, minWidth: 96, cellRole: "actions", resizable: false }
];
const financialBatchColumns: readonly JgLedgerColumnDefinition<HistoricalFinancialTakeoverBatchReadModel>[] = [
  { key: "asOfDate", label: "截止日", required: true, fixed: "left", defaultWidth: 124, minWidth: 108, cellRole: "time", sortable: true },
  { key: "status", label: "状态", defaultWidth: 124, minWidth: 100, cellRole: "short" },
  { key: "totalRows", label: "总行数", defaultWidth: 96, minWidth: 80, align: "right", cellRole: "short", sortable: true },
  { key: "blockedRows", label: "冲突阻断", defaultWidth: 104, minWidth: 88, align: "right", cellRole: "short", sortable: true },
  { key: "revision", label: "修订", defaultWidth: 84, minWidth: 72, align: "right", cellRole: "short", sortable: true },
  { key: "createdAt", label: "创建时间", defaultWidth: 168, minWidth: 140, cellRole: "time", sortable: true }
];
const rowColumns: readonly JgLedgerColumnDefinition<OperatingTakeoverRowReadModel>[] = [
  { key: "rowNo", label: "行", required: true, fixed: "left", defaultWidth: 72, minWidth: 64, cellRole: "short", sortable: true },
  { key: "sceneKey", label: "场景", defaultWidth: 168, minWidth: 140, cellRole: "full-name" },
  { key: "values", label: "业务编号", defaultWidth: 160, minWidth: 136, cellRole: "code" },
  { key: "counterparty", label: "相对方", defaultWidth: 168, minWidth: 132, cellRole: "full-name" },
  { key: "summary", label: "摘要说明", defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "occurredAt", label: "发生日期", defaultWidth: 120, minWidth: 108, cellRole: "time", sortable: true },
  { key: "amountYuan", label: "金额（元）", defaultWidth: 136, minWidth: 116, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "reviewStatus", label: "复核", defaultWidth: 104, minWidth: 88, cellRole: "short" },
  { key: "issues", label: "问题", defaultWidth: 240, minWidth: 180, cellRole: "summary" },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 112, minWidth: 96, cellRole: "actions", resizable: false }
];
const draftColumns: readonly JgLedgerColumnDefinition<DraftTableRow>[] = [
  { key: "sceneKey", label: "场景", required: true, fixed: "left", defaultWidth: 168, minWidth: 140, cellRole: "full-name" },
  { key: "businessRef", label: "业务整理编号", defaultWidth: 160, minWidth: 136, cellRole: "code" },
  { key: "occurredAt", label: "发生日期", defaultWidth: 124, minWidth: 108, cellRole: "time", sortable: true },
  { key: "amountYuan", label: "金额（元）", defaultWidth: 136, minWidth: 116, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 124, minWidth: 104, cellRole: "actions", resizable: false }
];

const batchTablePrefs = useTablePreferences<OperatingTakeoverBatchReadModel>({
  pageId: "operating-takeover-batches",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: batchColumns,
  defaultSort: DEFAULT_TAKEOVER_BATCH_SORT
});
const financialBatchTablePrefs = useTablePreferences<HistoricalFinancialTakeoverBatchReadModel>({
  pageId: "operating-takeover-financial-batches",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: financialBatchColumns,
  defaultSort: DEFAULT_TAKEOVER_FINANCIAL_SORT
});
const rowTablePrefs = useTablePreferences<OperatingTakeoverRowReadModel>({
  pageId: "operating-takeover-detail-rows",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: rowColumns,
  defaultSort: DEFAULT_TAKEOVER_ROW_SORT
});
const draftTablePrefs = useTablePreferences<DraftTableRow>({
  pageId: "operating-takeover-draft-rows",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: draftColumns,
  defaultSort: DEFAULT_TAKEOVER_DRAFT_SORT
});

const lastBatchSort = ref(batchTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_BATCH_SORT });
const lastFinancialBatchSort = ref(financialBatchTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_FINANCIAL_SORT });
const lastRowSort = ref(rowTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_ROW_SORT });
const lastDraftSort = ref(draftTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_DRAFT_SORT });

watch(
  () => batchTablePrefs.storageKey.value,
  () => {
    lastBatchSort.value = batchTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_BATCH_SORT };
    lastFinancialBatchSort.value = financialBatchTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_FINANCIAL_SORT };
    lastRowSort.value = rowTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_ROW_SORT };
    lastDraftSort.value = draftTablePrefs.sort.value ?? { ...DEFAULT_TAKEOVER_DRAFT_SORT };
  }
);

function handleBatchSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastBatchSort.value, DEFAULT_TAKEOVER_BATCH_SORT);
  lastBatchSort.value = resolved;
  batchTablePrefs.setSort(resolved);
}
function handleResetBatchPreferences() {
  lastBatchSort.value = { ...DEFAULT_TAKEOVER_BATCH_SORT };
}
function handleFinancialBatchSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastFinancialBatchSort.value, DEFAULT_TAKEOVER_FINANCIAL_SORT);
  lastFinancialBatchSort.value = resolved;
  financialBatchTablePrefs.setSort(resolved);
}
function handleResetFinancialBatchPreferences() {
  lastFinancialBatchSort.value = { ...DEFAULT_TAKEOVER_FINANCIAL_SORT };
}
function handleRowSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastRowSort.value, DEFAULT_TAKEOVER_ROW_SORT);
  lastRowSort.value = resolved;
  rowTablePrefs.setSort(resolved);
}
function handleResetRowPreferences() {
  lastRowSort.value = { ...DEFAULT_TAKEOVER_ROW_SORT };
}
function handleDraftSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastDraftSort.value, DEFAULT_TAKEOVER_DRAFT_SORT);
  lastDraftSort.value = resolved;
  draftTablePrefs.setSort(resolved);
}
function handleResetDraftPreferences() {
  lastDraftSort.value = { ...DEFAULT_TAKEOVER_DRAFT_SORT };
}

const sortedBatches = computed(() => {
  const effective = batchTablePrefs.sort.value ?? DEFAULT_TAKEOVER_BATCH_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...batches.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "totalRows") diff = a.totalRows - b.totalRows;
    else if (effective.key === "blockedRows") diff = a.blockedRows - b.blockedRows;
    else if (effective.key === "warningRows") diff = a.warningRows - b.warningRows;
    else diff = parseSortableTimestamp(a.createdAt) - parseSortableTimestamp(b.createdAt);
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

const sortedFinancialBatches = computed(() => {
  const effective = financialBatchTablePrefs.sort.value ?? DEFAULT_TAKEOVER_FINANCIAL_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...financialBatches.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "totalRows") diff = a.totalRows - b.totalRows;
    else if (effective.key === "blockedRows") diff = a.blockedRows - b.blockedRows;
    else if (effective.key === "revision") diff = a.revision - b.revision;
    else if (effective.key === "createdAt") diff = parseSortableTimestamp(a.createdAt) - parseSortableTimestamp(b.createdAt);
    else diff = parseSortableTimestamp(a.asOfDate) - parseSortableTimestamp(b.asOfDate);
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

const sortedDetailRows = computed(() => {
  const effective = rowTablePrefs.sort.value ?? DEFAULT_TAKEOVER_ROW_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(detail.value?.rows ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "occurredAt") {
      diff =
        parseSortableTimestamp(typeof a.values.occurredAt === "string" ? a.values.occurredAt : null) -
        parseSortableTimestamp(typeof b.values.occurredAt === "string" ? b.values.occurredAt : null);
    } else if (effective.key === "amountYuan") {
      diff = parseSortableNumber(a.amountYuan) - parseSortableNumber(b.amountYuan);
    } else {
      diff = a.rowNo - b.rowNo;
    }
    if (diff !== 0) return diff * factor;
    return a.rowNo - b.rowNo;
  });
});

const draftTableRows = computed<DraftTableRow[]>(() => {
  const mapped = draftRows.value.map((row, index) => ({
    ...row,
    _draftKey: `draft-${index}`,
    _draftIndex: index
  }));
  const effective = draftTablePrefs.sort.value ?? DEFAULT_TAKEOVER_DRAFT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return mapped.sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountYuan") {
      diff =
        parseSortableNumber(typeof a.values.amountYuan === "string" ? a.values.amountYuan : null) -
        parseSortableNumber(typeof b.values.amountYuan === "string" ? b.values.amountYuan : null);
    } else {
      diff =
        parseSortableTimestamp(typeof a.values.occurredAt === "string" ? a.values.occurredAt : null) -
        parseSortableTimestamp(typeof b.values.occurredAt === "string" ? b.values.occurredAt : null);
    }
    if (diff !== 0) return diff * factor;
    return a._draftIndex - b._draftIndex;
  });
});

function takeoverRowCounterparty(row: OperatingTakeoverRowReadModel): string {
  const candidates = [
    row.values.counterpartyName,
    row.values.payeeName,
    row.values.payerName,
    row.values.supplierName,
    row.values.companyName
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "—";
}

function takeoverRowSummary(row: OperatingTakeoverRowReadModel): string {
  const candidates = [
    row.values.summary,
    row.values.description,
    row.values.purpose,
    row.values.reason,
    row.values.contractName
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

onMounted(load);
onBeforeUnmount(() => { uploadGeneration += 1; });

watch([selectedProjectId, selectedSceneKey], () => {
  sceneSwitchDialogVisible.value = false;
  pendingSwitchSceneKey.value = "";
  uploadGeneration += 1; uploadedFiles = new WeakMap(); sourceError.value = "";
  precheckResult.value = null;
  pendingRows.value = [];
  excelFiles.value = [];
  pendingSourceFile.value = null;
  pendingSceneKey.value = undefined;
  draftRows.value = [];
});

watch([selectedProjectId, () => detail.value?.id], () => {
  deleteBatchError.value = "";
  confirmError.value = "";
  activateError.value = "";
  rowEditError.value = "";
  draftDialogError.value = "";
  uploadGeneration += 1;
  attachmentFiles.value = []; attachmentPurpose.value = ""; attachmentTargetRowId.value = null;
  attachmentValidationError.value = ""; attachmentError.value = ""; attachmentSuccess.value = "";
});

watch(draftDialogVisible, (visible) => {
  if (!visible) draftDialogError.value = "";
});

watch(rowEditDialogVisible, (visible) => {
  if (!visible) rowEditError.value = "";
});

watch(confirmationDialogVisible, (visible) => {
  if (!visible) confirmError.value = "";
});

watch(activationDialogVisible, (visible) => {
  if (!visible) activateError.value = "";
});

watch(
  () => [route.query.projectId, route.query.batchId] as const,
  async ([rawProjectId, rawBatchId]) => {
    if (loadingProjects.value) return;
    const nextProjectId = readRouteQueryString(rawProjectId);
    const nextBatchId = readRouteQueryString(rawBatchId);
    if (
      nextProjectId &&
      nextProjectId !== selectedProjectId.value &&
      projects.value.some((project) => project.id === nextProjectId)
    ) {
      selectedProjectId.value = nextProjectId;
      await loadProject({ batchId: nextBatchId || undefined });
      return;
    }
    if (
      nextBatchId &&
      selectedProjectId.value &&
      (!nextProjectId || nextProjectId === selectedProjectId.value) &&
      detail.value?.id !== nextBatchId
    ) {
      await openBatchById(nextBatchId);
    }
  }
);

watch(attachmentPurpose, (value) => {
  if (value.trim()) attachmentValidationError.value = "";
});

async function load() {
  loadingProjects.value = true;
  message.value = "";
  successMessage.value = "";
  try {
    projects.value = await fetchProjects();
    projectOptions.value = projects.value.map((project) => ({ label: `${project.code} · ${project.name}`, value: project.id }));
    const requestedProjectId = readRouteQueryString(route.query.projectId);
    const requestedBatchId = readRouteQueryString(route.query.batchId);
    let initialBatchId: string | undefined;
    if (requestedProjectId) {
      if (projects.value.some((project) => project.id === requestedProjectId)) {
        selectedProjectId.value = requestedProjectId;
        initialBatchId = requestedBatchId || undefined;
      } else {
        selectedProjectId.value = projectOptions.value[0]?.value ?? "";
      }
    } else {
      if (!selectedProjectId.value && projectOptions.value[0]) {
        selectedProjectId.value = projectOptions.value[0].value;
      }
      initialBatchId = requestedBatchId || undefined;
    }
    if (selectedProjectId.value) await loadProject({ batchId: initialBatchId });
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载历史经营接管失败");
  } finally {
    loadingProjects.value = false;
  }
}

function handleProjectSelectChange() {
  void loadProject();
}

async function loadProject(options?: { batchId?: string }) {
  if (!selectedProjectId.value) return;
  const requestedProjectId = selectedProjectId.value;
  const targetBatchId =
    options && typeof options === "object" && typeof options.batchId === "string"
      ? options.batchId.trim()
      : "";
  loading.value = true;
  message.value = "";
  successMessage.value = "";
  try {
    const capability = await fetchOperatingTakeoverCapability(requestedProjectId);
    if (selectedProjectId.value !== requestedProjectId) return;
    scenes.value = capability.scenes;
    actions.value = capability.actions;
    confirmationProfessions.value = capability.confirmationProfessions;
    if (!scenes.value.some((scene) => scene.key === selectedSceneKey.value)) selectedSceneKey.value = scenes.value[0]?.key ?? "";
    [batches.value, financialBatches.value] = await Promise.all([
      fetchOperatingTakeoverBatches(requestedProjectId),
      fetchHistoricalFinancialTakeoverBatches(requestedProjectId)
    ]);
    if (selectedProjectId.value !== requestedProjectId) return;
    detail.value = null;
    if (targetBatchId) {
      await openBatchById(targetBatchId);
    }
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载历史经营接管场景失败");
  } finally {
    loading.value = false;
  }
}

async function precheck() {
  try {
    submitting.value = true;
    if (!draftRows.value.length) throw new Error("请先新增页面业务行或上传 Excel 文件");
    const values: Array<{ sceneKey?: string; definitionVersion?: number; values: Record<string, unknown> }> = draftRows.value;
    draftRows.value = values.map((row) => ({
      sceneKey: row.sceneKey ?? selectedSceneKey.value,
      definitionVersion: row.definitionVersion ?? scenes.value.find((scene) => scene.key === (row.sceneKey ?? selectedSceneKey.value))?.version,
      values: row.values
    }));
    pendingRows.value = draftRows.value.map((row) => ({
      sceneKey: row.sceneKey,
      definitionVersion: row.definitionVersion,
      values: row.values
    }));
    pendingSceneKey.value = selectedSceneKey.value || undefined;
    pendingSourceFile.value = null;
    precheckResult.value = await precheckOperatingTakeoverWithCapability(selectedProjectId.value, { sceneKey: selectedSceneKey.value, rows: pendingRows.value });
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "预检失败");
  } finally {
    submitting.value = false;
  }
}

async function precheckExcel() {
  const raw = excelFiles.value[0]?.raw;
  if (!(raw instanceof File)) {
    message.value = "请选择 Excel 文件后再预检";
    return;
  }
  try {
    submitting.value = true;
    precheckResult.value = await precheckOperatingTakeoverXlsxWithCapability(selectedProjectId.value, raw);
    pendingRows.value = precheckResult.value.rows.map((row) => ({
      sceneKey: row.sceneKey,
      definitionVersion: row.definitionVersion ?? undefined,
      values: row.values
    }));
    pendingSceneKey.value = undefined;
    pendingSourceFile.value = raw;
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "Excel 预检失败");
  } finally {
    submitting.value = false;
  }
}

async function createBatch() {
  if (!precheckResult.value || submitting.value || !pendingRows.value.length) return;
  const generation = uploadGeneration;
  const projectId = selectedProjectId.value;
  const sceneKey = pendingSceneKey.value;
  const rows = pendingRows.value;
  try {
    submitting.value = true; sourceError.value = "";
    const sourceFileId = pendingSourceFile.value ? await uploadRetainedFile(projectId, pendingSourceFile.value) : undefined;
    if (generation !== uploadGeneration) return;
    // An upload receipt also allows recovery when batch creation succeeded but its response was lost.
    const existing = sourceFileId ? (await fetchOperatingTakeoverBatches(projectId)).find(batch => batch.sourceFileId === sourceFileId) : undefined;
    if (generation !== uploadGeneration) return;
    const created = existing ? await fetchOperatingTakeoverDetail(projectId, existing.id)
      : await createOperatingTakeoverBatchWithCapability(projectId, {
        ...(sceneKey ? { sceneKey } : {}), ...(sourceFileId ? { sourceFileId } : {}), rows
      });
    if (generation !== uploadGeneration) return;
    detail.value = created; pendingSourceFile.value = null;
    operatingTakeoverLeaveGuard.markSubmitted();
    batches.value = await fetchOperatingTakeoverBatches(projectId);
    operatingTakeoverLeaveGuard.resetSubmitted();
  } catch (error) {
    if (generation === uploadGeneration) sourceError.value = localUploadError(error, "生成批次失败，请稍后重试");
  } finally { submitting.value = false; }
}

async function deleteOperatingTakeoverDraftWithCapability(projectId: string, batchId: string, revision: number) {
  const capability = await fetchOperatingTakeoverDetail(projectId, batchId);
  const matchesRequestedRevision = capability.revision === revision;
  if (!matchesRequestedRevision) throw new Error("当前接管草稿已变化，请刷新后核对");
  const operationAllowed = capability.canDeleteDraft;
  if (!operationAllowed) throw new Error("当前接管草稿不能删除，请刷新后核对");
  return deleteOperatingTakeoverDraft(projectId, batchId, revision);
}
async function deleteBatchDraft() {
  if (!detail.value || actionSubmitting.value) return;
  const context = { projectId: selectedProjectId.value, batchId: detail.value.id, revision: detail.value.revision };
  actionSubmitting.value = true; deleteBatchError.value = "";
  try {
    await deleteOperatingTakeoverDraftWithCapability(context.projectId, context.batchId, context.revision);
    if (selectedProjectId.value === context.projectId && detail.value?.id === context.batchId) {
      detail.value = null;
      batches.value = batches.value.filter(row => row.id !== context.batchId);
    }
  } catch (error) {
    if (detail.value?.id === context.batchId) deleteBatchError.value = formatUnknownApiError(error, "删除接管草稿失败，请刷新后重试");
  } finally { actionSubmitting.value = false; }
}

const withdrawDialogVisible = ref(false);
const withdrawError = ref("");

const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  if (!detail.value) return [];
  return [
    { label: "接管批次", value: detail.value.batchNo, emphasis: true },
    { label: "当前状态", value: batchStatusLabel(detail.value.status) },
    { label: "总行数", value: `${detail.value.totalRows} 行` }
  ];
});

function openWithdrawBatchDialog() {
  if (!detail.value?.canWithdraw || actionSubmitting.value) return;
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawOperatingTakeoverBatchWithCapability(
  projectId: string,
  batchId: string,
  payload: Parameters<typeof withdrawOperatingTakeoverBatch>[2]
) {
  const capability = await fetchOperatingTakeoverDetail(projectId, batchId);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前历史经营接管批次不允许撤回");
  return withdrawOperatingTakeoverBatch(projectId, batchId, payload);
}

async function submitOperatingTakeoverBatchWithCapability(
  projectId: string,
  batchId: string,
  payload: Parameters<typeof submitOperatingTakeoverBatch>[2]
) {
  const capability = await fetchOperatingTakeoverDetail(projectId, batchId);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前历史经营接管批次不允许重新提交");
  return submitOperatingTakeoverBatch(projectId, batchId, payload);
}

async function confirmWithdrawBatch(reason: string) {
  if (!detail.value?.canWithdraw || actionSubmitting.value) return;
  const projectId = selectedProjectId.value;
  const batchId = detail.value.id;
  actionSubmitting.value = true;
  withdrawError.value = "";
  try {
    detail.value = await withdrawOperatingTakeoverBatchWithCapability(projectId, batchId, {
      expectedRevision: detail.value.revision,
      reason
    });
    withdrawDialogVisible.value = false;
    batches.value = await fetchOperatingTakeoverBatches(projectId);
  } catch (error) {
    withdrawError.value = formatUnknownApiError(error, "撤回历史经营接管批次失败");
  } finally {
    actionSubmitting.value = false;
  }
}

async function resubmitBatchDraft() {
  if (!detail.value?.canResubmit || actionSubmitting.value) return;
  const projectId = selectedProjectId.value;
  const batchId = detail.value.id;
  actionSubmitting.value = true;
  deleteBatchError.value = "";
  try {
    detail.value = await submitOperatingTakeoverBatchWithCapability(projectId, batchId, {
      expectedRevision: detail.value.revision
    });
    batches.value = await fetchOperatingTakeoverBatches(projectId);
  } catch (error) {
    deleteBatchError.value = formatUnknownApiError(error, "重新提交历史经营接管批次失败");
  } finally {
    actionSubmitting.value = false;
  }
}

function openBatch(context: unknown) {
  const row = (context as { row?: OperatingTakeoverBatchReadModel } | null | undefined)?.row;
  if (row?.id) return openBatchById(row.id);
}

async function openBatchById(batchId: string) {
  const projectId = selectedProjectId.value;
  if (!projectId || !batchId) return;
  try {
    const loaded = await fetchOperatingTakeoverDetail(projectId, batchId);
    if (selectedProjectId.value === projectId) {
      detail.value = loaded;
    }
  } catch (error) {
    if (selectedProjectId.value === projectId) {
      message.value = formatUnknownApiError(error, "加载历史经营接管详情失败");
    }
  }
}

function canConfirmProfession(profession: OperatingTakeoverProfession) {
  return actions.value.confirm === true && confirmationProfessions.value[profession] === true && detail.value?.status !== "activated";
}

function isProfessionConfirmed(profession: OperatingTakeoverProfession) {
  return effectiveConfirmedProfessions.value.some((item) => item.profession === profession);
}

function canShowConfirmButton(profession: OperatingTakeoverProfession) {
  if (!canConfirmProfession(profession)) return false;
  if (
    effectiveRequiredProfessions.value.length > 0 &&
    !effectiveRequiredProfessions.value.includes(profession)
  ) {
    return false;
  }
  return true;
}

function isProfessionPendingForUser(profession: OperatingTakeoverProfession) {
  return canShowConfirmButton(profession) && !isProfessionConfirmed(profession);
}

function requestConfirm(profession: OperatingTakeoverProfession) {
  if (isProfessionConfirmed(profession)) return;
  confirmationProfession.value = profession;
  confirmError.value = "";
  confirmationDialogVisible.value = true;
}

async function confirm() {
  if (!detail.value || actionSubmitting.value) return;
  confirmError.value = "";
  try {
    actionSubmitting.value = true;
    await confirmOperatingTakeoverWithCapability(selectedProjectId.value, detail.value.id, { profession: confirmationProfession.value, expectedRevision: detail.value.revision, idempotencyKey: crypto.randomUUID() });
    detail.value = await fetchOperatingTakeoverDetail(selectedProjectId.value, detail.value.id);
    batches.value = await fetchOperatingTakeoverBatches(selectedProjectId.value);
    confirmationDialogVisible.value = false;
    confirmError.value = "";
    message.value = "";
    successMessage.value = "专业确认已提交";
  } catch (error) {
    confirmError.value = formatUnknownApiError(error, "专业确认失败");
  } finally {
    actionSubmitting.value = false;
  }
}

function requestActivate() {
  if (!canActivateNow.value) return;
  activateError.value = "";
  activationDialogVisible.value = true;
}

async function activate() {
  if (!detail.value || actionSubmitting.value) return;
  activateError.value = "";
  try {
    actionSubmitting.value = true;
    await activateOperatingTakeoverWithCapability(selectedProjectId.value, detail.value.id, crypto.randomUUID());
    detail.value = await fetchOperatingTakeoverDetail(selectedProjectId.value, detail.value.id);
    batches.value = await fetchOperatingTakeoverBatches(selectedProjectId.value);
    activationDialogVisible.value = false;
    activateError.value = "";
    message.value = "";
    successMessage.value = "历史经营接管批次已激活";
  } catch (error) {
    activateError.value = formatUnknownApiError(error, "激活历史经营接管失败");
  } finally {
    actionSubmitting.value = false;
  }
}

async function refreshDialogReferenceOptions(projectId: string) {
  if (!projectId) return;
  const [partyResult, profileResult] = await Promise.allSettled([
    listBusinessParties(""),
    fetchProjectOperatingProfile(projectId)
  ]);
  if (selectedProjectId.value !== projectId) return;
  if (partyResult.status === "fulfilled" && Array.isArray(partyResult.value)) {
    businessPartyNames.value = (partyResult.value as Array<{ name?: unknown; status?: unknown }>)
      .filter((party) => typeof party?.name === "string" && party.name.trim() && (party.status === undefined || party.status === "active"))
      .map((party) => (party.name as string).trim());
  }
  if (profileResult.status === "fulfilled" && Array.isArray(profileResult.value?.participatingCompanies)) {
    const names = profileResult.value.participatingCompanies
      .filter((company) => company.status !== "inactive")
      .map((company) => company.companyName?.trim() ?? "")
      .filter(Boolean);
    participatingCompanyNames.value = Array.from(new Set(names));
  }
}

function openDraftCreate() {
  draftRowIndex.value = null;
  draftSceneKey.value = selectedSceneKey.value;
  draftValues.value = {};
  draftInitialSnapshot.value = JSON.stringify({ sceneKey: draftSceneKey.value, values: {} });
  draftDialogError.value = "";
  draftDialogVisible.value = true;
  void refreshDialogReferenceOptions(selectedProjectId.value);
}

function openDraftEdit(rowIndex: number) {
  const row = draftRows.value[rowIndex];
  if (!row) return;
  draftRowIndex.value = rowIndex;
  draftSceneKey.value = row.sceneKey;
  draftValues.value = stringValues(row.values);
  draftInitialSnapshot.value = JSON.stringify({
    sceneKey: draftSceneKey.value,
    values: nonEmptyValues(draftValues.value)
  });
  draftDialogError.value = "";
  draftDialogVisible.value = true;
  void refreshDialogReferenceOptions(selectedProjectId.value);
}

function saveDraftRow() {
  draftDialogError.value = "";
  if (!draftSceneKey.value) {
    draftDialogError.value = "请选择接管场景";
    return;
  }
  const row = {
    sceneKey: draftSceneKey.value,
    definitionVersion: draftScene.value?.version,
    values: nonEmptyValues(draftValues.value)
  };
  if (draftRowIndex.value === null) draftRows.value.push(row);
  else draftRows.value.splice(draftRowIndex.value, 1, row);
  precheckResult.value = null;
  pendingRows.value = [];
  draftDialogVisible.value = false;
  draftDialogError.value = "";
}

function removeDraftRow(rowIndex: number) {
  draftRows.value.splice(rowIndex, 1);
  precheckResult.value = null;
  pendingRows.value = [];
}

function openRowEdit(row: OperatingTakeoverRowReadModel) {
  editingRow.value = row;
  editingValues.value = stringValues(row.values);
  editingDuplicateNote.value = row.duplicateNote ?? "";
  editingReviewConclusion.value = row.reviewConclusion ?? "";
  editingInitialSnapshot.value = JSON.stringify({
    values: nonEmptyValues(editingValues.value),
    duplicateNote: editingDuplicateNote.value,
    reviewConclusion: editingReviewConclusion.value
  });
  rowEditError.value = "";
  rowEditDialogVisible.value = true;
  void refreshDialogReferenceOptions(selectedProjectId.value);
}

function selectAttachmentTarget(row: OperatingTakeoverRowReadModel) {
  attachmentTargetRowId.value = row.id;
}

function clearAttachmentTarget() {
  attachmentTargetRowId.value = null;
}

const editingDuplicateNote = ref("");

async function saveRowEdit() {
  if (!detail.value || !editingRow.value || actionSubmitting.value) return;
  rowEditError.value = "";
  try {
    actionSubmitting.value = true;
    const capability = await fetchOperatingTakeoverCapability(selectedProjectId.value);
    if (capability.projectId !== selectedProjectId.value || !capability.availableActions.includes("manage")) {
      throw new Error("当前用户不能编辑历史经营接管行");
    }
    detail.value = await updateOperatingTakeoverRowWithCapability(selectedProjectId.value, detail.value.id, editingRow.value.id, {
      expectedRevision: editingRow.value.revision,
      values: nonEmptyValues(editingValues.value),
      duplicateNote: editingDuplicateNote.value.trim() || undefined,
      reviewConclusion: editingReviewConclusion.value.trim() || undefined
    });
    batches.value = await fetchOperatingTakeoverBatches(selectedProjectId.value);
    rowEditDialogVisible.value = false;
    rowEditError.value = "";
    message.value = "";
    successMessage.value = "接管行已保存，专业确认需要重新提交";
  } catch (error) {
    rowEditError.value = formatUnknownApiError(error, "保存接管行失败");
  } finally {
    actionSubmitting.value = false;
  }
}

async function attachFiles() {
  if (!detail.value || actionSubmitting.value) return;
  const files = attachmentFiles.value.map((item) => item.raw).filter((file): file is File => file instanceof File);
  const purpose = attachmentPurpose.value.trim();
  if (!files.length) return;
  if (!purpose) {
    attachmentValidationError.value = "请先填写附件用途（例如：进度款支付申请表、付款凭据、对账单），再点击上传关联。";
    return;
  }
  attachmentValidationError.value = "";
  const generation = uploadGeneration;
  const projectId = selectedProjectId.value;
  const batchId = detail.value.id;
  const rowId = attachmentTargetRowId.value;
  try {
    actionSubmitting.value = true; attachmentError.value = ""; attachmentSuccess.value = "";
    const capability = await fetchOperatingTakeoverCapability(projectId);
    if (capability.projectId !== projectId || !capability.availableActions.includes("file_upload")) {
      throw new Error("当前用户不能上传或关联历史经营接管附件");
    }
    const fileIds: string[] = [];
    for (const file of files) {
      if (generation !== uploadGeneration) return;
      fileIds.push(await uploadRetainedFile(projectId, file));
    }
    if (generation !== uploadGeneration) return;
    await addOperatingTakeoverAttachmentGroupWithCapability(projectId, batchId, { purpose, fileIds, ...(rowId ? { rowId } : {}) });
    if (generation !== uploadGeneration) return;
    attachmentFiles.value = []; attachmentPurpose.value = ""; attachmentTargetRowId.value = null;
    attachmentSuccess.value = "附件已关联到接管批次";
    const refreshed = await fetchOperatingTakeoverDetail(projectId, batchId);
    if (generation === uploadGeneration) detail.value = refreshed;
  } catch (error) {
    if (generation === uploadGeneration) attachmentError.value = attachmentSuccess.value
      ? "附件已关联，但列表刷新失败，请刷新批次查看。" : localUploadError(error, "附件上传或关联失败，请稍后重试");
  } finally { actionSubmitting.value = false; }
}

function stringValues(values: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === null || value === undefined ? "" : String(value)]));
}

function nonEmptyValues(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ""));
}

async function precheckOperatingTakeoverWithCapability(
  projectId: string,
  body: Parameters<typeof precheckOperatingTakeover>[1]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("manage");
  if (!operationAllowed) throw new Error("当前用户不能预检历史经营接管");
  return precheckOperatingTakeover(projectId, body);
}

async function precheckOperatingTakeoverXlsxWithCapability(
  projectId: string,
  file: File,
  sceneKey?: string
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("manage");
  if (!operationAllowed) throw new Error("当前用户不能预检历史经营接管 Excel");
  return precheckOperatingTakeoverXlsx(projectId, file, sceneKey);
}

async function createOperatingTakeoverBatchWithCapability(
  projectId: string,
  body: Parameters<typeof createOperatingTakeoverBatch>[1]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("create");
  if (!operationAllowed) throw new Error("当前用户不能生成历史经营接管批次");
  return createOperatingTakeoverBatch(projectId, body);
}

async function confirmOperatingTakeoverWithCapability(
  projectId: string,
  batchId: string,
  body: Parameters<typeof confirmOperatingTakeover>[2]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("confirm");
  if (!operationAllowed) throw new Error("当前用户不能确认历史经营接管");
  return confirmOperatingTakeover(projectId, batchId, body);
}

async function activateOperatingTakeoverWithCapability(
  projectId: string,
  batchId: string,
  idempotencyKey: string
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("activate");
  if (!operationAllowed) throw new Error("当前用户不能激活历史经营接管");
  return activateOperatingTakeover(projectId, batchId, idempotencyKey);
}

async function uploadOperatingTakeoverFileWithCapability(projectId: string, file: File, idempotencyKey?: string) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("file_upload");
  if (!operationAllowed) throw new Error("当前用户不能上传历史经营接管附件");
  return uploadOperatingTakeoverSourceFile(projectId, file, idempotencyKey);
}

async function updateOperatingTakeoverRowWithCapability(
  projectId: string,
  batchId: string,
  rowId: string,
  body: Parameters<typeof updateOperatingTakeoverRow>[3]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("manage");
  if (!operationAllowed) throw new Error("当前用户不能编辑历史经营接管行");
  return updateOperatingTakeoverRow(projectId, batchId, rowId, body);
}

async function addOperatingTakeoverAttachmentGroupWithCapability(
  projectId: string,
  batchId: string,
  body: Parameters<typeof addOperatingTakeoverAttachmentGroup>[2]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("file_upload");
  if (!operationAllowed) throw new Error("当前用户不能关联历史经营接管附件");
  return addOperatingTakeoverAttachmentGroup(projectId, batchId, body);
}

async function downloadTemplate() {
  const blob = await downloadOperatingTakeoverTemplate(selectedProjectId.value);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "历史经营接管-组合导入模板.xlsx";
  anchor.click();
  URL.revokeObjectURL(url);
}

function sceneLabel(key: string) {
  return scenes.value.find((scene) => scene.key === key)?.name ?? "其他业务场景";
}

function issueMessages(row: OperatingTakeoverRowReadModel) {
  return row.issues.map((issue) => issue.message).join("；") || "通过";
}

function batchStatusLabel(status: string) {
  return { draft: "草稿", under_review: "待复核", activated: "已激活" }[status as "draft" | "under_review" | "activated"] ?? "待识别状态";
}

function financialBatchStatusLabel(status: HistoricalFinancialTakeoverBatchReadModel["status"]) {
  return {
    prepared: "已准备",
    applied_inactive: "已导入待激活",
    attested: "已复核",
    activated: "已激活",
    compensated: "已补偿撤销"
  }[status];
}

function reviewStatusLabel(status: string) {
  return { pending: "待复核", accepted: "已接受", blocked: "已阻断", activated: "已激活" }[status as "pending" | "accepted" | "blocked" | "activated"] ?? "待识别状态";
}

function professionLabel(profession: OperatingTakeoverProfession) {
  return profession === "contract" ? "合同专业" : "财务专业";
}
</script>

<style scoped>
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
.operating-takeover-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-md); min-width: 0; }
.takeover-ledger-card :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}
.takeover-tabs-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: var(--jg-space-xs);
}
.takeover-tab {
  position: relative;
  height: 44px;
  padding-inline: var(--jg-space-sm);
  border-radius: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.takeover-tab.is-active {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
}
.takeover-tab.is-active::after {
  content: "";
  position: absolute;
  left: var(--jg-space-sm);
  right: var(--jg-space-sm);
  bottom: 0;
  height: 2px;
  background: var(--jg-color-brand);
}
.takeover-tab__count {
  margin-left: 4px;
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
.takeover-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.takeover-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  flex: 1 1 auto;
  min-width: 0;
}
.takeover-project-select {
  width: 280px;
  max-width: 100%;
}
.takeover-scene-select {
  width: 220px;
  max-width: 100%;
}
.takeover-summary {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.takeover-pane { min-width: 0; }
.takeover-section-block + .takeover-section-block {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
.takeover-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg) var(--jg-space-sm);
}
.takeover-section-head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}
.takeover-form-pane { padding: var(--jg-space-md) var(--jg-space-lg) var(--jg-space-lg); }
.takeover-form-pane .takeover-section-head { padding: 0 0 var(--jg-space-sm); }
.takeover-import-inner {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
  width: 100%;
  max-inline-size: min(100%, var(--jg-layout-form-max-width));
}
.takeover-import-head { margin-top: 0; }
.takeover-financial-note {
  padding: var(--jg-space-sm) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.takeover-relationship-pane { padding: var(--jg-space-md); }
.takeover-detail-section {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  padding: var(--jg-space-lg);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}
.detail-head { display: flex; gap: var(--jg-space-sm); align-items: center; justify-content: space-between; flex-wrap: wrap; }
.detail-head__title, .detail-head__actions { display: flex; align-items: center; gap: var(--jg-space-sm); flex-wrap: wrap; }
.detail-head__title h2 { margin: 0; font-size: var(--jg-font-size-section-title); }
.detail-confirmation-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.detail-confirmation-status__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}
.detail-activate-hint { margin-top: 0; }
.takeover-dialog-stack { display: grid; gap: var(--jg-space-sm); }
.form-actions { display: flex; gap: var(--jg-space-sm); align-items: center; flex-wrap: wrap; }
.batch-mobile-list { padding: var(--jg-space-sm); }
.financial-cards { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-sm); }
.takeover-mobile-status { padding: var(--jg-space-md); }
.financial-card {
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}
.financial-card header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--jg-space-sm); }
.financial-card dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-sm); margin-bottom: 0; }
.financial-card dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.financial-card dd { margin: 0; font-variant-numeric: tabular-nums; }
.precheck-result { margin-top: 0; }
.helper-text { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.draft-table { margin-top: 0; }
.attachment-panel {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  padding-top: var(--jg-space-md);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  width: 100%;
  gap: var(--jg-space-sm);
  max-inline-size: min(100%, var(--jg-layout-form-max-width));
}
.attachment-panel__title { margin: 0; font-size: var(--jg-font-size-section-title); }
.upload-feedback {
  min-width: 0;
  max-width: 100%;
  scroll-margin-block: var(--jg-space-md);
}
.attachment-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-sm); }
.attachment-field { display: grid; gap: var(--jg-space-xs); }
.attachment-field__label { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.attachment-field__required { color: var(--jg-color-danger); }
.attachment-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.attachment-target { display: flex; flex-wrap: wrap; min-width: 0; gap: var(--jg-space-sm); align-items: center; overflow-wrap: anywhere; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.attachment-list { display: grid; gap: var(--jg-space-xs); margin: var(--jg-space-xs) 0 0; padding-left: var(--jg-space-lg); color: var(--jg-color-text-secondary); }
@media (max-width: 767px) {
  .takeover-project-select,
  .takeover-scene-select { width: 100%; }
  .takeover-form-pane,
  .takeover-detail-section { padding: var(--jg-space-md); }
}
</style>
