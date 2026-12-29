<template>
  <section class="signed-settlements jg-responsive-flow">
    <JgPageHeader title="已签结算登记">
      <template #actions>
        <JgBusinessRecordLink
          to="/结算工作台"
          appearance="button-outline"
          size="medium"
          label="返回结算工作台"
        />
      </template>
    </JgPageHeader>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <t-alert
      v-if="notice"
      theme="info"
      :message="notice"
    />
    <div class="signed-settlements__surface jg-surface-panel">
    <nav class="signed-settlements__nav" aria-label="已签结算分区">
      <a href="#signed-settlement-basis">关联单据</a>
      <a href="#signed-settlement-files">双方已签附件</a>
      <a href="#signed-settlement-records">已签结算单</a>
    </nav>
    <t-form label-align="top">
      <section class="signed-settlements__section" aria-labelledby="signed-settlement-basis">
        <h2 id="signed-settlement-basis">关联单据</h2>
        <div class="signed-settlements__fields">
          <t-form-item label="项目">
            <t-select
              v-model="projectId"
              :options="projectOptions"
              :disabled="busy"
              @change="changeProject"
            />
          </t-form-item>
          <t-form-item label="合同">
            <t-select
              v-model="contractKey"
              :options="contractOptions"
              :disabled="!projectId || busy || readOnly"
              @change="handleContractChange"
            />
          </t-form-item>
          <t-form-item label="手填结算编号">
            <t-input
              v-model="number"
              :disabled="busy || readOnly"
            />
          </t-form-item>
          <t-form-item label="本期金额（元）">
            <JgMoneyInput
              v-model="amount"
              unit="yuan"
              :max-decimals="4"
              signed
              required
              :error="amountValidationError"
              :disabled="busy || readOnly"
              placeholder="例如：30000.00（负数冲减须 ≤ -0.01 元）"
              aria-label="本期金额（元）"
            />
          </t-form-item>
        </div>
        <div v-if="overview" class="signed-settlements__facts">
          <p>签约双方：{{ overview.party }}、{{ overview.counterparty }}</p>
          <p>
            已确认累计：{{ formatYuanDisplay(overview.confirmedYuan) }}
            <span v-if="hasNonZeroYuan(overview.retentionWithheldYuan)">
              · 累计质保金扣留：{{ formatYuanDisplay(overview.retentionWithheldYuan) }}
              · 累计应付：{{ formatYuanDisplay(overview.payableYuan ?? overview.confirmedYuan) }}
            </span>
            <span v-if="expectedYuan"> · 预计累计：{{ formatYuanDisplay(expectedYuan) }}</span>
          </p>
        </div>
        <div class="signed-settlements__aux">
          <div class="signed-settlements__aux-header">
            <div class="signed-settlements__aux-title">
              <strong>结算分类、扣款与质保金扣留（随结算单正式入库）</strong>
              <t-tag
                size="small"
                variant="light"
                :theme="auxSummaryText ? 'primary' : 'default'"
              >
                {{ settlementCategoryLabel }}
              </t-tag>
            </div>
            <t-button
              size="small"
              variant="text"
              theme="primary"
              :aria-expanded="auxExpanded"
              @click="auxExpanded = !auxExpanded"
            >
              {{ auxExpanded ? "收起核算明细" : "展开分类、扣款与质保金" }}
            </t-button>
          </div>
          <p
            v-if="!auxExpanded && auxSummaryText"
            class="signed-settlements__aux-preview"
          >
            {{ auxSummaryText }}
          </p>
          <div
            v-if="auxExpanded"
            class="signed-settlements__aux-body"
          >
            <div class="signed-settlements__fields">
              <t-form-item label="结算分类">
                <t-radio-group
                  v-model="settlementCategory"
                  :disabled="busy || readOnly"
                >
                  <t-radio value="progress">
                    进度结算
                  </t-radio>
                  <t-radio value="final">
                    最终结算
                  </t-radio>
                </t-radio-group>
              </t-form-item>
              <t-form-item label="送审/扣前金额（元，选填）">
                <JgMoneyInput
                  v-model="grossAmountYuan"
                  unit="yuan"
                  :max-decimals="4"
                  placeholder="填写后自动计算：审定净额 = 扣前 − 扣款"
                  :disabled="busy || readOnly || (isNegativeSettlement && !grossAmountYuan.trim())"
                  aria-label="送审/扣前金额（元，选填）"
                />
              </t-form-item>
              <t-form-item label="扣款金额（元，选填）">
                <JgMoneyInput
                  v-model="deductionAmountYuan"
                  unit="yuan"
                  :max-decimals="4"
                  placeholder="例如：500.00"
                  :disabled="busy || readOnly || (isNegativeSettlement && !deductionAmountYuan.trim())"
                  aria-label="扣款金额（元，选填）"
                />
              </t-form-item>
              <t-form-item
                label="质保金扣留（元，选填）"
                :help="isUpwardContract ? '对上合同不可扣留质保金' : undefined"
              >
                <JgMoneyInput
                  v-model="retentionAmountYuan"
                  unit="yuan"
                  :max-decimals="4"
                  placeholder="例如：1500.00"
                  :disabled="busy || readOnly || (isNegativeSettlement && !retentionAmountYuan.trim()) || isUpwardContract"
                  aria-label="质保金扣留（元，选填）"
                />
              </t-form-item>
            </div>
            <t-form-item label="扣款 / 质保金及核算备注（选填）">
              <t-textarea
                v-model="auxDetailNote"
                :disabled="busy || readOnly"
                :maxlength="1000"
                :autosize="{ minRows: 2, maxRows: 4 }"
                placeholder="可填写计量周期、扣款原因或质保期说明"
              />
            </t-form-item>
            <p
              v-if="accountingValidationError"
              class="signed-settlements__inline-error"
              role="alert"
            >
              {{ accountingValidationError }}
            </p>
            <div
              v-if="auxSummaryText || computedPayableDisplay"
              class="signed-settlements__aux-summary"
            >
              <p v-if="computedNetFormulaDisplay">
                审定净额核算：<strong>{{ computedNetFormulaDisplay }}</strong>
              </p>
              <p v-if="computedPayableDisplay">
                本期应付金额（审定净额 − 质保金扣留）：<strong>{{ computedPayableDisplay }}</strong>
              </p>
              <p v-if="auxSummaryText">
                核算摘要：{{ auxSummaryText }}
              </p>
              <t-button
                v-if="auxSummaryText"
                size="small"
                variant="outline"
                @click="copyAuxSummary"
              >
                复制核算摘要
              </t-button>
            </div>
            <p class="signed-settlements__aux-hint">
              说明：以上结算分类、扣前金额、扣款金额、质保金扣留、核算备注及下方发票信息将随已签结算单正式保存并提交入库；质保金扣留将自动扣减合同可付上限。正式票据影像请随双方已签附件一并上传。
            </p>
          </div>
        </div>
        <JgInvoiceSlotCard
          v-model="invoiceSlotDraft"
          :reference-amount-yuan="amount"
          :disabled="busy"
          :readonly="readOnly"
        />
      </section>
      <section class="signed-settlements__section" aria-labelledby="signed-settlement-files">
        <h2 id="signed-settlement-files">签署文件</h2>
        <t-form-item label="双方已签附件">
          <div class="signed-settlements__files">
            <t-alert
              v-if="!projectId"
              theme="info"
              message="请先在上方选择「项目」与「合同」，选定后即可在此上传双方已签 PDF 或照片并启用保存、提交按钮。"
            />
            <t-alert
              v-else-if="!contractKey"
              theme="info"
              message="请先在上方选择「合同」；系统将自动加载签约双方、已确认累计金额、附件上传入口与提交操作。"
            />
            <t-alert
              v-else-if="overview && !overview.canRegister && !readOnly"
              theme="warning"
              message="当前账号对该合同暂无已签结算登记权限，如需补录或上传附件请联系本项目合同员或合同部主管。"
            />
            <JgFileUploader
              v-if="overview?.canRegister"
              :model-value="[]"
              variant="dropzone"
              multiple
              accept="application/pdf,image/*"
              :disabled="!projectId || busy || readOnly"
              :disabled-reason="!projectId ? '请先在上方选择项目后再上传附件' : readOnly ? '当前记录为只读状态' : ''"
              :defer-upload="true"
              :show-gallery="false"
              :compress-images="true"
              :enable-paste="true"
              :enable-mobile-camera="true"
              select-button-text="选择已签 PDF 或照片"
              label="上传双方已签 PDF 或照片"
              hint="支持拖拽、Ctrl+V 粘贴或移动端拍照；支持 PDF 与常见图片格式"
              @select-files="addFiles"
            />
            <JgInlineFileGallery
              v-if="signedAttachmentGalleryItems.length"
              :items="signedAttachmentGalleryItems"
              :busy="busy"
              :confirm-remove="false"
              pdf-preview-mode="dialog"
              use-download-event
              preview-reason="已签结算附件在线预览"
              download-reason="已签结算附件下载"
              @download="accessAttachment"
              @remove="removeFile"
            />
          </div>
        </t-form-item>
      </section>
      <div v-if="!readOnly" class="signed-settlements__actions">
        <p
          v-if="!overview?.canRegister"
          class="signed-settlements__actions-guide"
        >
          {{
            !projectId
              ? "请先选择项目与关联合同，随后将显示「保存草稿 / 提交主管复核」操作按钮。"
              : !contractKey
                ? "请选择关联合同以开启「保存草稿 / 提交主管复核」操作按钮。"
                : "当前账号暂无登记权限，仅供查阅。"
          }}
        </p>
        <t-form-item v-if="overview?.canRegister">
          <t-space break-line>
            <t-button
              variant="outline"
              :disabled="!contractKey || Boolean(formValidationError)"
              :loading="busy"
              @click="save(false)"
            >
              保存草稿
            </t-button>
            <t-button
              theme="primary"
              :disabled="!contractKey || Boolean(formValidationError)"
              :loading="busy"
              @click="save(true)"
            >
              提交主管复核
            </t-button>
            <t-popconfirm
              v-if="selected?.canUpdate"
              content="确认删除这份草稿？删除后无法恢复。"
              :confirm-btn="{ content: '确认删除', theme: 'danger' }"
              cancel-btn="保留草稿"
              @confirm="removeDraft"
            >
              <t-button
                theme="danger"
                variant="outline"
                :loading="busy"
              >
                删除草稿
              </t-button>
            </t-popconfirm>
          </t-space>
          <p
            v-if="formValidationError"
            class="signed-settlements__inline-error"
            role="alert"
          >
            {{ formValidationError }}
          </p>
        </t-form-item>
      </div>
      <div
        v-if="overview?.canRegister && selected?.state === 'pending_review' && selected?.selfReview"
        class="signed-settlements__actions"
      >
        <t-popconfirm
          content="确认撤回为草稿重新修改？"
          confirm-btn="确认撤回"
          cancel-btn="取消"
          @confirm="withdrawPending"
        >
          <t-button
            variant="outline"
            :loading="busy"
          >
            撤回为草稿重新修改
          </t-button>
        </t-popconfirm>
      </div>
      <section v-if="selected?.canReview" class="signed-settlements__section" aria-label="主管复核">
        <h2>主管复核</h2>
        <t-alert
          v-if="selected.selfReview"
          theme="warning"
          message="当前账号为本单制单人，执行「通过并入账」或「驳回」均属于主管自审，将在确认弹窗中填写原因并核验当前登录密码。"
        />
        <t-form-item :label="selected.selfReview ? '自审原因（也可在确认弹窗中填写）' : '驳回原因（驳回时必填）'">
          <t-textarea
            v-model="reason"
            :disabled="busy"
          />
        </t-form-item>
        <t-form-item>
          <t-space break-line>
            <t-button
              theme="primary"
              :loading="busy"
              @click="openReviewConfirm('confirm')"
            >
              通过并入账
            </t-button>
            <t-button
              theme="danger"
              variant="outline"
              :loading="busy"
              @click="openReviewConfirm('return')"
            >
              驳回
            </t-button>
          </t-space>
        </t-form-item>
      </section>
    </t-form>
    <section class="signed-settlements__section" aria-labelledby="signed-settlement-records">
      <header class="signed-settlements__records-heading">
        <h2 id="signed-settlement-records">已签结算单</h2>
        <t-button
          variant="text"
          :disabled="!projectId || busy"
          @click="clearForm"
        >
          新建
        </t-button>
      </header>
      <ul
        v-if="rows.length"
        class="signed-settlements__records"
      >
        <li
          v-for="row in rows"
          :key="row.id"
        >
          <span>{{ formatSettlementRecordSummary(row) }}</span>
          <t-button
            theme="primary"
            variant="text"
            size="small"
            :disabled="busy"
            @click="open(row)"
          >
            {{ row.canReview ? "复核" : row.canUpdate ? "继续填写" : "查看详情" }}
          </t-button>
        </li>
      </ul>
      <p v-else>
        暂无结算单
      </p>
    </section>
    </div>

    <ApprovalProgressPanel
      v-if="selected?.id"
      business-type="signed_contract_settlement"
      :business-id="selected.id"
      :refresh-key="`${selected.id}:${selected.state}:${selected.revision}`"
    />

    <SensitiveActionDialog
      :model-value="reviewDialogDecision !== null"
      :title="reviewDialogDecision === 'confirm' ? '确认通过并入账已签结算' : '确认驳回已签结算'"
      :description="
        reviewDialogDecision === 'confirm'
          ? '确认通过后，本笔已签结算将正式生效入账并计入合同累计结算金额，请核对以下关键要素并输入当前登录密码确认。'
          : '驳回后本笔已签结算将退回给原制单人修改，请说明明确的驳回原因。'
      "
      :facts="reviewConfirmFacts"
      :confirm-text="reviewDialogDecision === 'confirm' ? '确认通过并入账' : '确认驳回'"
      :confirm-theme="reviewDialogDecision === 'confirm' ? 'primary' : 'danger'"
      :require-reason="
        reviewDialogDecision === 'confirm' && Boolean(selected?.selfReview) && !reason.trim()
      "
      :require-password="reviewDialogDecision === 'confirm' || Boolean(selected?.selfReview)"
      reason-label="自审原因"
      :loading="busy"
      :error="reviewDialogError"
      @update:model-value="(visible) => { if (!visible) closeReviewConfirm(); }"
      @cancel="closeReviewConfirm"
      @confirm="confirmReview"
    >
      <label
        v-if="reviewDialogDecision === 'return' && !reason.trim()"
        class="signed-settlements__dialog-reason"
      >
        <span>驳回原因 <b aria-hidden="true">*</b></span>
        <t-textarea
          v-model="rejectDialogReason"
          :disabled="busy"
          :status="rejectDialogReasonError ? 'error' : 'default'"
          :autosize="{ minRows: 3, maxRows: 5 }"
          placeholder="说明本次驳回原因"
        />
        <span
          v-if="rejectDialogReasonError"
          class="signed-settlements__inline-error"
          role="alert"
        >{{ rejectDialogReasonError }}</span>
      </label>
    </SensitiveActionDialog>

    <t-dialog
      attach="body"
      v-model:visible="switchConfirmVisible"
      :header="switchConfirmMode === 'project' ? '确认跨项目切换' : '确认切换关联合同'"
      :confirm-btn="{
        content: '确认切换',
        theme: switchConfirmMode === 'project' ? 'warning' : 'primary',
        loading: busy
      }"
      cancel-btn="取消"
      @confirm="confirmPendingSwitch"
      @close="cancelPendingSwitch"
      @cancel="cancelPendingSwitch"
    >
      <p v-if="switchConfirmMode === 'project'">
        跨项目切换将清空原项目已上传附件并重新选择合同，确认切换？
      </p>
      <p v-else>
        同项目切换关联合同将保留当前已上传附件，并按新合同重新核对累计结算金额，确认切换？
      </p>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute } from "vue-router";
import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFileUploader from "../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgInvoiceSlotCard, {
  createEmptyInvoiceSlotDraft,
  formatInvoiceSlotSummary,
  type InvoiceSlotDraft
} from "../../components/JgInvoiceSlotCard.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { fetchProjects, saveBlob } from "../../api/core-flow-read.api";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { formatUnknownApiError } from "../../api/error-message";
import { formatCompressionFeedback, smartCompressFiles } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { formatYuanDisplay } from "../../lib/money";
import { parseYuanToTenThousandthsBigInt } from "../../lib/rmb-uppercase";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import {
  deleteSignedSettlement,
  fetchSignedSettlementContracts, fetchSignedSettlementOverview, fetchSignedSettlements,
  readSignedSettlementAttachment, reviewSignedSettlement, saveSignedSettlement, submitSignedSettlement, uploadSignedSettlementFile,
  withdrawSignedSettlement,
  type SignedContractOption, type SignedSettlementFile, type SignedSettlementRow
} from "../../api/signed-contract-settlement.api";

const route = useRoute();
const auth = useAuthStore();
const projectId = ref("");
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const contracts = ref<SignedContractOption[]>([]);
const rows = ref<SignedSettlementRow[]>([]);
const contractKey = ref("");
const switchConfirmVisible = ref(false);
const switchConfirmMode = ref<"project" | "contract" | null>(null);
const pendingProjectId = ref("");
const pendingContractKey = ref("");
const editingOriginProjectId = ref("");
const number = ref("");
const amount = ref("");
const attachments = ref<SignedSettlementFile[]>([]);
const localFilesByFileId = ref<Record<string, File>>({});
const uploadingLocalItems = ref<InlineFileGalleryItem[]>([]);
const compressionFeedback = ref("");
const selected = ref<SignedSettlementRow>();
const overview = ref<Awaited<ReturnType<typeof fetchSignedSettlementOverview>>>();
const reason = ref("");
const reviewDialogDecision = ref<"confirm" | "return" | null>(null);
const reviewDialogError = ref("");
const rejectDialogReason = ref("");
const rejectDialogReasonError = ref("");
const auxExpanded = ref(false);
const settlementCategory = ref<"progress" | "final">("progress");
const grossAmountYuan = ref("");
const deductionAmountYuan = ref("");
const retentionAmountYuan = ref("");
const auxDetailNote = ref("");
let hydratingForm = false;
const invoiceSlotDraft = ref<InvoiceSlotDraft>({
  ...createEmptyInvoiceSlotDraft(),
  taxRatePercent: ""
});
const error = ref("");
const notice = ref("");
const busy = ref(false);
const statusLabel = { draft: "草稿", pending_review: "待复核", returned: "已驳回", confirmed: "已确认" };
const relationshipLabel = { inside: "表内", outside: "表外", upward: "对上" };
const categoryLabels: Record<"progress" | "final", string> = { progress: "进度结算", final: "最终结算" };
const settlementCategoryLabel = computed(() => categoryLabels[settlementCategory.value]);
const key = (option: SignedContractOption) => `${option.kind}:${option.id}`;
const contractOptions = computed(() => contracts.value.map(option => ({
  label: `${relationshipLabel[option.relationship]} · ${option.label}`, value: key(option)
})));
const selectedContractKind = computed<SignedContractOption["kind"] | null>(() => {
  if (!contractKey.value) return null;
  const prefix = contractKey.value.split(":")[0];
  if (prefix === "downstream" || prefix === "outside_fact" || prefix === "upward") {
    return prefix;
  }
  return contracts.value.find(item => key(item) === contractKey.value)?.kind ?? null;
});
const isUpwardContract = computed(() => selectedContractKind.value === "upward");
const readOnly = computed(() => !!selected.value && !selected.value.canUpdate);

function safeNormalizeBusinessAmount(value: string, allowNegative = true): { normalized: string | null; error: string } {
  try {
    return {
      normalized: normalizeBusinessAmount(value, { allowNegative }),
      error: ""
    };
  } catch (failure) {
    return {
      normalized: null,
      error: failure instanceof Error && failure.message
        ? failure.message
        : "请输入有效的结算金额（最多支持 4 位小数）"
    };
  }
}

function scaledAmount(value: string) {
  const { normalized } = safeNormalizeBusinessAmount(value);
  return normalized === null ? 0n : BigInt(normalized.replace(".", ""));
}

function formatUnitsForInput(units: bigint): string {
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const integerPart = absolute / 10000n;
  const fracPart = String(absolute % 10000n).padStart(4, "0");
  const trimmedFrac = fracPart.endsWith("00") ? fracPart.slice(0, 2) : fracPart;
  return `${negative ? "-" : ""}${integerPart.toString()}.${trimmedFrac}`;
}

function hasNonZeroYuan(value: string | null | undefined): boolean {
  if (!value || !value.trim()) return false;
  const units = parseYuanToTenThousandthsBigInt(value);
  return units !== null && units !== 0n;
}

function normalizeOptionalYuanForDirtyCheck(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const { normalized } = safeNormalizeBusinessAmount(raw, true);
  if (normalized === null) return raw;
  const units = BigInt(normalized.replace(".", ""));
  return units === 0n ? "" : normalized;
}

const INVOICE_NOTE_PREFIX = "【发票信息】";
const INVOICE_TYPE_LABEL_BY_CODE: Record<Exclude<InvoiceSlotDraft["invoiceType"], "">, string> = {
  vat_special: "增值税专用发票",
  vat_general: "增值税普通发票",
  none: "暂无需发票"
};
const INVOICE_TYPE_CODE_BY_LABEL: Record<string, InvoiceSlotDraft["invoiceType"]> = {
  增值税专用发票: "vat_special",
  增值税普通发票: "vat_general",
  暂无需发票: "none"
};

function hasInvoiceSlotContent(draft: InvoiceSlotDraft): boolean {
  return Boolean(
    draft.invoiceType ||
      draft.invoiceNumber.trim() ||
      draft.taxRatePercent.trim() ||
      draft.taxInclusiveAmountYuan.trim() ||
      draft.attachmentNote.trim()
  );
}

function serializeInvoiceSlotLine(draft: InvoiceSlotDraft): string {
  if (!hasInvoiceSlotContent(draft)) return "";
  const segments: string[] = [];
  if (draft.invoiceType) {
    segments.push(`票种：${INVOICE_TYPE_LABEL_BY_CODE[draft.invoiceType]}`);
  }
  if (draft.invoiceNumber.trim()) {
    segments.push(`发票号：${draft.invoiceNumber.trim().replace(/\r?\n/gu, " ")}`);
  }
  if (draft.invoiceType !== "none") {
    const rate = draft.taxRatePercent.trim().replace(/%$/u, "");
    if (rate) segments.push(`税率：${rate}%`);
    if (draft.taxInclusiveAmountYuan.trim()) {
      segments.push(`含税金额：${draft.taxInclusiveAmountYuan.trim()}`);
    }
  }
  if (draft.attachmentNote.trim()) {
    segments.push(`票据备注：${draft.attachmentNote.trim().replace(/\r?\n/gu, " ")}`);
  }
  return segments.length ? `${INVOICE_NOTE_PREFIX}${segments.join("｜")}` : "";
}

function composeAccountingNoteWithInvoice(noteText: string, draft: InvoiceSlotDraft): string | null {
  const cleanNote = noteText.trim();
  const invoiceLine = serializeInvoiceSlotLine(draft);
  const parts = [cleanNote, invoiceLine].filter(Boolean);
  return parts.length ? parts.join("\n") : null;
}

function parseAccountingNoteWithInvoice(rawNote: string | null | undefined): {
  noteText: string;
  invoiceDraft: InvoiceSlotDraft;
} {
  const invoiceDraft: InvoiceSlotDraft = {
    ...createEmptyInvoiceSlotDraft(),
    taxRatePercent: ""
  };
  const trimmed = (rawNote ?? "").trim();
  if (!trimmed) return { noteText: "", invoiceDraft };
  const keptLines: string[] = [];
  for (const line of trimmed.split(/\r?\n/u)) {
    const trimmedLine = line.trim();
    if (trimmedLine.startsWith(INVOICE_NOTE_PREFIX)) {
      const body = trimmedLine.slice(INVOICE_NOTE_PREFIX.length);
      for (const segment of body.split("｜")) {
        const part = segment.trim();
        if (part.startsWith("票种：")) {
          const label = part.slice("票种：".length).trim();
          invoiceDraft.invoiceType = INVOICE_TYPE_CODE_BY_LABEL[label] ?? "";
        } else if (part.startsWith("发票号：")) {
          invoiceDraft.invoiceNumber = part.slice("发票号：".length).trim();
        } else if (part.startsWith("税率：")) {
          invoiceDraft.taxRatePercent = part.slice("税率：".length).trim().replace(/%$/u, "");
        } else if (part.startsWith("含税金额：")) {
          invoiceDraft.taxInclusiveAmountYuan = part.slice("含税金额：".length).trim().replace(/元$/u, "");
        } else if (part.startsWith("票据备注：")) {
          invoiceDraft.attachmentNote = part.slice("票据备注：".length).trim();
        }
      }
    } else {
      keptLines.push(line);
    }
  }
  return {
    noteText: keptLines.join("\n").trim(),
    invoiceDraft
  };
}

function echoOptionalNonZeroYuan(value: string | null | undefined): string {
  if (!value || !value.trim()) return "";
  const units = parseYuanToTenThousandthsBigInt(value);
  if (units === null || units === 0n) return "";
  return value.trim();
}

const isNegativeSettlement = computed(() => {
  const raw = amount.value.trim();
  if (!raw) return false;
  const units = parseYuanToTenThousandthsBigInt(raw);
  return units !== null && units < 0n;
});

const amountValidationError = computed(() => {
  const raw = amount.value.trim();
  if (!raw) return "";
  const { normalized, error: normalizeError } = safeNormalizeBusinessAmount(raw);
  if (normalized === null) {
    return normalizeError || "请输入有效的结算金额（最多支持 4 位小数）";
  }
  const units = BigInt(normalized.replace(".", ""));
  if (units === 0n) {
    return "本期结算金额不能为 0 元，请填写至少 0.01 元（负数冲减请至少填写 -0.01 元）";
  }
  const absUnits = units < 0n ? -units : units;
  if (absUnits < 100n) {
    return "本期结算金额绝对值不能小于 0.01 元（不足 1 分无法登记或冲减）";
  }
  return "";
});

const accountingValidationError = computed(() => {
  const grossRaw = grossAmountYuan.value.trim();
  const deductionRaw = deductionAmountYuan.value.trim();
  const retentionRaw = retentionAmountYuan.value.trim();
  let grossUnits: bigint | null = null;
  let deductionUnits = 0n;
  let retentionUnits = 0n;

  if (grossRaw) {
    const res = safeNormalizeBusinessAmount(grossRaw, false);
    if (res.normalized === null) return "送审/扣前金额须为非负数（最多 4 位小数）";
    grossUnits = BigInt(res.normalized.replace(".", ""));
    if (grossUnits < 0n) return "送审/扣前金额不能为负数";
  }
  if (deductionRaw) {
    const res = safeNormalizeBusinessAmount(deductionRaw, false);
    if (res.normalized === null) return "扣款金额须为非负数（最多 4 位小数）";
    deductionUnits = BigInt(res.normalized.replace(".", ""));
    if (deductionUnits < 0n) return "扣款金额不能为负数";
  }
  if (retentionRaw) {
    const res = safeNormalizeBusinessAmount(retentionRaw, false);
    if (res.normalized === null) return "质保金扣留金额须为非负数（最多 4 位小数）";
    retentionUnits = BigInt(res.normalized.replace(".", ""));
    if (retentionUnits < 0n) return "质保金扣留金额不能为负数";
  }
  const composedAccountingNote = composeAccountingNoteWithInvoice(
    auxDetailNote.value,
    invoiceSlotDraft.value
  );
  if ((composedAccountingNote ?? "").length > 1000) {
    return "核算备注与发票信息合计不能超过 1000 个字符";
  }
  if (isUpwardContract.value && retentionUnits > 0n) {
    return "对上合同结算不能扣留质保金";
  }
  if (grossUnits !== null && grossUnits < deductionUnits) {
    return "扣款金额不能大于送审/扣前金额";
  }

  const amountRaw = amount.value.trim();
  if (amountRaw && !amountValidationError.value) {
    const amountUnits = scaledAmount(amountRaw);
    if (amountUnits <= 0n && (grossUnits !== null || deductionUnits > 0n || retentionUnits > 0n)) {
      return "负向冲减结算不能填写扣前金额、扣款或质保金扣留";
    }
    if (grossUnits !== null && grossUnits - deductionUnits !== amountUnits) {
      return "送审/扣前金额减去扣款金额必须等于本期审定净额";
    }
    if (amountUnits >= 0n && retentionUnits > amountUnits) {
      return "质保金扣留金额不能大于本期审定金额";
    }
  }
  return "";
});

const formValidationError = computed(
  () => amountValidationError.value || accountingValidationError.value
);

watch([grossAmountYuan, deductionAmountYuan], () => {
  if (hydratingForm || readOnly.value) return;
  const grossRaw = grossAmountYuan.value.trim();
  if (!grossRaw) return;
  const grossRes = safeNormalizeBusinessAmount(grossRaw, false);
  if (grossRes.normalized === null) return;
  const deductionRaw = deductionAmountYuan.value.trim();
  let deductionUnits = 0n;
  if (deductionRaw) {
    const deductionRes = safeNormalizeBusinessAmount(deductionRaw, false);
    if (deductionRes.normalized === null) return;
    deductionUnits = BigInt(deductionRes.normalized.replace(".", ""));
  }
  const grossUnits = BigInt(grossRes.normalized.replace(".", ""));
  if (grossUnits >= deductionUnits) {
    const netUnits = grossUnits - deductionUnits;
    if (netUnits >= 100n) {
      amount.value = formatUnitsForInput(netUnits);
    }
  }
});

watch(isUpwardContract, (upward) => {
  if (upward && !hydratingForm && !readOnly.value && retentionAmountYuan.value.trim()) {
    retentionAmountYuan.value = "";
  }
});

watch(isNegativeSettlement, (negative) => {
  if (negative && !hydratingForm && !readOnly.value) {
    if (grossAmountYuan.value.trim()) grossAmountYuan.value = "";
    if (deductionAmountYuan.value.trim()) deductionAmountYuan.value = "";
    if (retentionAmountYuan.value.trim()) retentionAmountYuan.value = "";
  }
});

function formatTenThousandthsYuan(units: bigint): string {
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const raw = `${negative ? "-" : ""}${absolute / 10000n}.${String(absolute % 10000n).padStart(4, "0")}`;
  return formatYuanDisplay(raw);
}

const computedNetFormulaDisplay = computed(() => {
  const grossRaw = grossAmountYuan.value.trim();
  if (!grossRaw) return "";
  const grossUnits = parseYuanToTenThousandthsBigInt(grossRaw);
  const deductionUnits = deductionAmountYuan.value.trim()
    ? parseYuanToTenThousandthsBigInt(deductionAmountYuan.value)
    : 0n;
  if (grossUnits === null || deductionUnits === null || grossUnits < deductionUnits) return "";
  const netUnits = grossUnits - deductionUnits;
  return `${formatTenThousandthsYuan(grossUnits)} − ${formatTenThousandthsYuan(deductionUnits)} = ${formatTenThousandthsYuan(netUnits)}`;
});

const computedPayableDisplay = computed(() => {
  const baseUnits = parseYuanToTenThousandthsBigInt(amount.value);
  if (baseUnits === null || baseUnits <= 0n) return "";
  const retentionUnits = retentionAmountYuan.value.trim()
    ? parseYuanToTenThousandthsBigInt(retentionAmountYuan.value)
    : 0n;
  if (retentionUnits === null || retentionUnits < 0n || retentionUnits > baseUnits) return "";
  return formatTenThousandthsYuan(baseUnits - retentionUnits);
});

const auxSummaryText = computed(() => {
  const parts = [`分类：${settlementCategoryLabel.value}`];
  if (grossAmountYuan.value.trim()) {
    parts.push(`扣前：${formatYuanDisplay(grossAmountYuan.value)}`);
  }
  if (hasNonZeroYuan(deductionAmountYuan.value)) {
    parts.push(`扣款：${formatYuanDisplay(deductionAmountYuan.value)}`);
  }
  if (hasNonZeroYuan(retentionAmountYuan.value)) {
    parts.push(`质保金扣留：${formatYuanDisplay(retentionAmountYuan.value)}`);
  }
  if (computedPayableDisplay.value && hasNonZeroYuan(retentionAmountYuan.value)) {
    parts.push(`本期应付：${computedPayableDisplay.value}`);
  }
  if (auxDetailNote.value.trim()) {
    parts.push(`说明：${auxDetailNote.value.trim()}`);
  }
  const invoiceSummary = formatInvoiceSlotSummary(invoiceSlotDraft.value);
  if (invoiceSummary) {
    parts.push(invoiceSummary);
  }
  if (parts.length === 1 && settlementCategory.value === "progress" && !auxExpanded.value) return "";
  return parts.join("；");
});

function formatSettlementRecordSummary(row: SignedSettlementRow): string {
  const parts: string[] = [row.number || "未填写编号"];
  if (row.settlementCategory) {
    parts.push(categoryLabels[row.settlementCategory] ?? row.settlementCategory);
  }
  parts.push(row.amountYuan ? `审定 ${formatYuanDisplay(row.amountYuan)}` : "金额待填");
  if (hasNonZeroYuan(row.deductionAmountYuan)) {
    parts.push(`扣款 ${formatYuanDisplay(row.deductionAmountYuan)}`);
  }
  if (hasNonZeroYuan(row.retentionWithheldYuan)) {
    parts.push(`质保金 ${formatYuanDisplay(row.retentionWithheldYuan)}`);
    if (row.payableAmountYuan) {
      parts.push(`应付 ${formatYuanDisplay(row.payableAmountYuan)}`);
    }
  }
  parts.push(statusLabel[row.state]);
  return parts.join(" · ");
}

watch(rejectDialogReason, (val) => {
  if (val.trim()) rejectDialogReasonError.value = "";
});

async function copyAuxSummary() {
  if (!auxSummaryText.value) return;
  try {
    await navigator.clipboard.writeText(auxSummaryText.value);
    notice.value = "核算摘要已复制到剪贴板。";
  } catch {
    error.value = "当前浏览器不支持自动复制，请手动选中核算摘要复制。";
  }
}

const expectedYuan = computed(() => {
  const raw = amount.value.trim();
  if (!overview.value || !raw || selected.value?.state === "confirmed") return "";
  if (safeNormalizeBusinessAmount(raw).normalized === null) return "";
  try {
    const projected = scaledAmount(overview.value.confirmedYuan) + scaledAmount(raw);
    const absolute = projected < 0n ? -projected : projected;
    return `${projected < 0n ? "-" : ""}${absolute / 10000n}.${String(absolute % 10000n).padStart(4, "0")}`;
  } catch { return ""; }
});

async function syncSelectionFromRouteQuery() {
  const queryProjectId = readSingleRouteQuery(route.query, "projectId");
  const queryContractId = readSingleRouteQuery(route.query, "contractId");
  const queryTargetSettlementId =
    readSingleRouteQuery(route.query, "recordId") ||
    readSingleRouteQuery(route.query, "settlementId");

  reviewDialogDecision.value = null;
  reviewDialogError.value = "";
  rejectDialogReason.value = "";
  rejectDialogReasonError.value = "";
  reason.value = "";

  if (!queryProjectId || !projectOptions.value.some((p) => p.value === queryProjectId)) {
    return;
  }
  const projectChanged = projectId.value !== queryProjectId || !rows.value.length;
  projectId.value = queryProjectId;
  lastSelectedProjectId = queryProjectId;
  if (projectChanged) {
    await readProject();
  }
  if (queryTargetSettlementId) {
    const matchedRow = rows.value.find((item) => item.id === queryTargetSettlementId);
    if (matchedRow) {
      show(matchedRow);
      await readOverview();
      return;
    }
  }
  if (!queryContractId) return;
  const contract = contracts.value.find((option) => option.id === queryContractId);
  if (!contract) {
    notice.value = "原合同当前无法继续结算，请核对接管状态及签约主体。";
    return;
  }
  const isContinuousQueue = readSingleRouteQuery(route.query, "approvalQueue") === "1";
  const pendingReviewRow = isContinuousQueue
    ? rows.value.find(
        (item) =>
          item.contractId === queryContractId &&
          item.state === "pending_review" &&
          item.canReview
      )
    : undefined;
  if (pendingReviewRow) {
    show(pendingReviewRow);
    await readOverview();
    return;
  }
  selected.value = undefined;
  contractKey.value = key(contract);
  lastSelectedContractKey = contractKey.value;
  await readOverview();
}

onMounted(() => run(async () => {
  projectOptions.value = (await fetchProjects()).map(project => ({ label: project.name, value: project.id }));
  await syncSelectionFromRouteQuery();
}));

watch(
  () => [
    readSingleRouteQuery(route.query, "projectId"),
    readSingleRouteQuery(route.query, "contractId"),
    readSingleRouteQuery(route.query, "settlementId"),
    readSingleRouteQuery(route.query, "recordId")
  ],
  (nextVals, prevVals) => {
    if (nextVals.every((val, idx) => val === prevVals[idx])) return;
    if (!projectOptions.value.length) return;
    void run(syncSelectionFromRouteQuery);
  }
);

async function run(operation: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try { await operation(); }
  catch (failure) {
    notice.value = "";
    error.value = formatUnknownApiError(failure, "办理结算失败");
  }
  finally { busy.value = false; }
}

let lastSelectedContractKey = "";
let lastSelectedProjectId = "";

function resetAuxiliaryAndInvoiceDraft() {
  hydratingForm = true;
  try {
    auxExpanded.value = false;
    settlementCategory.value = "progress";
    grossAmountYuan.value = "";
    deductionAmountYuan.value = "";
    retentionAmountYuan.value = "";
    auxDetailNote.value = "";
    invoiceSlotDraft.value = {
      ...createEmptyInvoiceSlotDraft(),
      taxRatePercent: ""
    };
  } finally {
    hydratingForm = false;
  }
}

function clearForm() {
  selected.value = undefined;
  editingOriginProjectId.value = "";
  overview.value = undefined;
  contractKey.value = "";
  lastSelectedContractKey = "";
  number.value = "";
  amount.value = "";
  reason.value = "";
  reviewDialogDecision.value = null;
  reviewDialogError.value = "";
  rejectDialogReason.value = "";
  rejectDialogReasonError.value = "";
  resetAuxiliaryAndInvoiceDraft();
  notice.value = "";
  attachments.value = [];
  localFilesByFileId.value = {};
  uploadingLocalItems.value = [];
  compressionFeedback.value = "";
}

function changeProject() {
  const nextProjectId = projectId.value;
  if (selected.value?.canUpdate && lastSelectedProjectId && nextProjectId && nextProjectId !== lastSelectedProjectId) {
    pendingProjectId.value = nextProjectId;
    switchConfirmMode.value = "project";
    switchConfirmVisible.value = true;
    projectId.value = lastSelectedProjectId;
    return;
  }
  lastSelectedProjectId = nextProjectId;
  clearForm();
  contracts.value = [];
  rows.value = [];
  if (!projectId.value) return;
  return run(readProject);
}

async function readProject() {
  [contracts.value, rows.value] = await Promise.all([
    fetchSignedSettlementContracts(projectId.value), fetchSignedSettlements(projectId.value)
  ]);
}

async function readOverview() {
  const option = contracts.value.find(item => key(item) === contractKey.value);
  overview.value = option ? await fetchSignedSettlementOverview(projectId.value, option) : undefined;
}

const loadOverview = () => run(readOverview);

function handleContractChange() {
  const nextContractKey = contractKey.value;
  const switchedBetweenContracts = Boolean(lastSelectedContractKey && lastSelectedContractKey !== nextContractKey);
  if (selected.value?.canUpdate && switchedBetweenContracts && nextContractKey) {
    pendingContractKey.value = nextContractKey;
    switchConfirmMode.value = "contract";
    switchConfirmVisible.value = true;
    contractKey.value = lastSelectedContractKey;
    return;
  }
  lastSelectedContractKey = nextContractKey;
  resetAuxiliaryAndInvoiceDraft();
  if (switchedBetweenContracts && !selected.value) {
    number.value = "";
    amount.value = "";
    attachments.value = [];
    localFilesByFileId.value = {};
    uploadingLocalItems.value = [];
    compressionFeedback.value = "";
    notice.value = "";
    error.value = "";
  }
  return loadOverview();
}

function cancelPendingSwitch() {
  switchConfirmVisible.value = false;
  switchConfirmMode.value = null;
  pendingProjectId.value = "";
  pendingContractKey.value = "";
}

async function confirmPendingSwitch() {
  const mode = switchConfirmMode.value;
  if (mode === "project") {
    const nextProjectId = pendingProjectId.value;
    cancelPendingSwitch();
    if (!nextProjectId) return;
    projectId.value = nextProjectId;
    lastSelectedProjectId = nextProjectId;
    contractKey.value = "";
    lastSelectedContractKey = "";
    overview.value = undefined;
    attachments.value = [];
    localFilesByFileId.value = {};
    uploadingLocalItems.value = [];
    compressionFeedback.value = "";
    resetAuxiliaryAndInvoiceDraft();
    contracts.value = [];
    rows.value = [];
    await run(readProject);
    if (!error.value) {
      notice.value = "已切换目标项目并清空原项目已上传附件，请重新选择合同并重新上传已签附件后保存草稿。";
    }
    return;
  }
  if (mode === "contract") {
    const nextContractKey = pendingContractKey.value;
    cancelPendingSwitch();
    if (!nextContractKey) return;
    contractKey.value = nextContractKey;
    lastSelectedContractKey = nextContractKey;
    resetAuxiliaryAndInvoiceDraft();
    await loadOverview();
    if (!error.value) {
      notice.value = "已切换关联合同并保留原已上传附件，请核对后保存草稿。";
    }
  }
}

function show(row: SignedSettlementRow) {
  hydratingForm = true;
  try {
    selected.value = row;
    editingOriginProjectId.value = projectId.value;
    lastSelectedProjectId = projectId.value;
    contractKey.value = `${row.contractKind}:${row.contractId}`;
    lastSelectedContractKey = contractKey.value;
    number.value = row.number ?? "";
    amount.value = row.amountYuan ?? "";
    attachments.value = [...(row.attachments ?? [])];
    localFilesByFileId.value = {};
    uploadingLocalItems.value = [];
    compressionFeedback.value = "";
    reason.value = "";
    reviewDialogDecision.value = null;
    reviewDialogError.value = "";
    rejectDialogReason.value = "";
    rejectDialogReasonError.value = "";
    settlementCategory.value = row.settlementCategory === "final" ? "final" : "progress";
    grossAmountYuan.value = row.grossAmountYuan?.trim() ?? "";
    deductionAmountYuan.value = echoOptionalNonZeroYuan(row.deductionAmountYuan);
    retentionAmountYuan.value = echoOptionalNonZeroYuan(row.retentionWithheldYuan);
    const parsedAccountingNote = parseAccountingNoteWithInvoice(row.accountingNote);
    auxDetailNote.value = parsedAccountingNote.noteText;
    invoiceSlotDraft.value = parsedAccountingNote.invoiceDraft;
    auxExpanded.value = Boolean(
      row.settlementCategory === "final" ||
      grossAmountYuan.value ||
      deductionAmountYuan.value ||
      retentionAmountYuan.value ||
      auxDetailNote.value
    );
    notice.value = row.reviewReason ?? "";
  } finally {
    hydratingForm = false;
  }
}

function open(row: SignedSettlementRow) {
  settlementLeaveGuard.resetSubmitted();
  show(row);
  return loadOverview();
}

const hasUnsavedSettlementDraft = computed(() => {
  if (!overview.value?.canRegister) return false;
  const savedNumber = selected.value?.number ?? "";
  const savedAmount = selected.value?.amountYuan ?? "";
  const savedCategory = selected.value?.settlementCategory === "final" ? "final" : "progress";
  const savedGross = normalizeOptionalYuanForDirtyCheck(selected.value?.grossAmountYuan);
  const savedDeduction = normalizeOptionalYuanForDirtyCheck(selected.value?.deductionAmountYuan);
  const savedRetention = normalizeOptionalYuanForDirtyCheck(selected.value?.retentionWithheldYuan);
  const savedNote = (selected.value?.accountingNote ?? "").trim();
  const savedFileIds = (selected.value?.attachments ?? []).map((item) => item.fileId).join(",");
  const currentFileIds = attachments.value.map((item) => item.fileId).join(",");
  const contractChanged = Boolean(
    selected.value && `${selected.value.contractKind}:${selected.value.contractId}` !== contractKey.value
  );
  const projectChanged = Boolean(
    selected.value && editingOriginProjectId.value && editingOriginProjectId.value !== projectId.value
  );
  return (
    contractChanged ||
    projectChanged ||
    number.value.trim() !== savedNumber.trim() ||
    amount.value.trim() !== savedAmount.trim() ||
    settlementCategory.value !== savedCategory ||
    normalizeOptionalYuanForDirtyCheck(grossAmountYuan.value) !== savedGross ||
    normalizeOptionalYuanForDirtyCheck(deductionAmountYuan.value) !== savedDeduction ||
    normalizeOptionalYuanForDirtyCheck(retentionAmountYuan.value) !== savedRetention ||
    (composeAccountingNoteWithInvoice(auxDetailNote.value, invoiceSlotDraft.value) ?? "") !== savedNote ||
    currentFileIds !== savedFileIds
  );
});

const settlementLeaveGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedSettlementDraft,
  message: "当前已签结算登记有尚未保存的内容，离开后已填写的信息将丢失，确定要离开吗？"
});

async function accessAttachment(
  fileId: string,
  accessMode: "download" | "preview" = "download"
) {
  const local = localFilesByFileId.value[fileId];
  if (accessMode === "download" && !isSavedAttachment(fileId) && local) {
    saveBlob(local, local.name);
    return undefined;
  }
  const settlement = selected.value;
  if (!settlement?.canReadAttachments) {
    if (accessMode === "preview") {
      throw new Error("当前账号无权查看该已签结算附件");
    }
    return undefined;
  }
  try {
    const result = await readSignedSettlementAttachment(
      projectId.value,
      settlement.id,
      fileId,
      {
        downloadReason: accessMode === "preview" ? "已签结算附件在线预览" : "已签结算附件下载",
        accessMode
      }
    );
    if (accessMode === "download") {
      saveBlob(result.blob, result.fileName);
    }
    return result;
  } catch (cause) {
    if (accessMode === "download") {
      error.value = formatUnknownApiError(cause, "读取已签结算附件失败");
      return undefined;
    }
    throw cause;
  }
}

const signedAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const savedItems: InlineFileGalleryItem[] = attachments.value.map((file) => {
    const localFile = localFilesByFileId.value[file.fileId] ?? null;
    const savedReadable = isSavedAttachment(file.fileId) && Boolean(selected.value?.canReadAttachments);
    const unsavedCreatorPreviewable = !isSavedAttachment(file.fileId) && Boolean(overview.value?.canRegister);
    const settlement = selected.value;
    return {
      id: file.fileId,
      fileId: savedReadable || unsavedCreatorPreviewable ? file.fileId : undefined,
      fileName: file.originalName,
      mimeType: file.mimeType,
      localFile,
      canDownload: savedReadable || unsavedCreatorPreviewable || Boolean(localFile),
      canRemove: !readOnly.value,
      loadPreviewBlob:
        !localFile && savedReadable && settlement
          ? async () => {
              const res = await accessAttachment(file.fileId, "preview");
              if (!res) throw new Error("读取预览内容失败");
              return res;
            }
          : undefined
    };
  });
  return [...savedItems, ...uploadingLocalItems.value];
});

function addFiles(input: File[] | Event) {
  if (!overview.value?.canRegister) return;
  const picker = Array.isArray(input) ? null : (input.target as HTMLInputElement | null);
  const files = Array.isArray(input) ? input : Array.from(picker?.files ?? []);
  if (!files.length) return;
  return run(async () => {
    try {
      compressionFeedback.value = "";
      uploadingLocalItems.value = files.map((file, idx) => ({
        id: `signed-local-${Date.now()}-${idx}`,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        localFile: file,
        uploadState: "uploading",
        uploadProgressText: "上传中…",
        canDownload: false
      }));
      const compressed = await smartCompressFiles(files);
      compressionFeedback.value = formatCompressionFeedback(compressed);
      for (const entry of compressed) {
        const uploaded = await uploadSignedSettlementFile(projectId.value, entry.file);
        localFilesByFileId.value = { ...localFilesByFileId.value, [uploaded.id]: entry.file };
        attachments.value.push({ fileId: uploaded.id, originalName: uploaded.originalName, mimeType: uploaded.mimeType });
      }
    } finally {
      uploadingLocalItems.value = [];
      if (picker) picker.value = "";
    }
  });
}

function isSavedAttachment(fileId: string) {
  return (selected.value?.attachments ?? []).some(file => file.fileId === fileId);
}

function removeFile(id: string) {
  const wasSaved = isSavedAttachment(id);
  attachments.value = attachments.value.filter(file => file.fileId !== id);
  const nextLocal = { ...localFilesByFileId.value };
  delete nextLocal[id];
  localFilesByFileId.value = nextLocal;
  if (!wasSaved) {
    void discardUnlinkedPrivateFileWithCapability(id);
  }
}

function save(submit: boolean) {
  return run(async () => {
    if (!overview.value?.canRegister) return;
    if (formValidationError.value) {
      notice.value = "";
      error.value = formValidationError.value;
      return;
    }
    if (submit && !amount.value.trim()) {
      notice.value = "";
      error.value = "请先填写本期结算金额（至少 0.01 元，负数冲减须至少 -0.01 元）";
      return;
    }
    const option = contracts.value.find(item => key(item) === contractKey.value);
    if (!option) return;
    const negative = isNegativeSettlement.value;
    const saved = await saveSignedSettlement(projectId.value, {
      contractKind: option.kind,
      contractId: option.id,
      number: number.value,
      amountYuan: amount.value,
      fileIds: attachments.value.map(file => file.fileId),
      settlementCategory: settlementCategory.value,
      grossAmountYuan: negative ? null : (grossAmountYuan.value.trim() || null),
      deductionAmountYuan: negative ? "0" : (deductionAmountYuan.value.trim() || "0"),
      retentionWithheldYuan: negative || isUpwardContract.value ? "0" : (retentionAmountYuan.value.trim() || "0"),
      accountingNote: composeAccountingNoteWithInvoice(auxDetailNote.value, invoiceSlotDraft.value)
    }, selected.value);
    show(saved);
    if (submit) {
      selected.value = await submitSignedSettlement(projectId.value, saved);
      settlementLeaveGuard.markSubmitted();
    }
    notice.value = [submit ? "已提交主管复核" : "草稿已保存", saved.duplicateNumber ? "该合同已有同号结算，请核对原单" : ""].filter(Boolean).join("。");
    rows.value = await fetchSignedSettlements(projectId.value);
  });
}

function removeDraft() {
  return run(async () => {
    if (!selected.value?.canUpdate) return;
    if (!projectId.value) return;
    const target = selected.value;
    await deleteSignedSettlement(projectId.value, target);
    selected.value = undefined;
    number.value = "";
    amount.value = "";
    attachments.value = [];
    localFilesByFileId.value = {};
    resetAuxiliaryAndInvoiceDraft();
    settlementLeaveGuard.markSubmitted();
    notice.value = "草稿已删除";
    rows.value = await fetchSignedSettlements(projectId.value);
  });
}

function withdrawPending() {
  return run(async () => {
    if (!overview.value?.canRegister) return;
    if (!selected.value || !projectId.value) return;
    const previous = selected.value;
    const withdrawn = await withdrawSignedSettlement(projectId.value, previous);
    const nextAttachments = withdrawn.attachments ?? previous.attachments ?? [];
    selected.value = {
      ...previous,
      ...withdrawn,
      attachments: nextAttachments,
      canReadAttachments: withdrawn.canReadAttachments ?? previous.canReadAttachments ?? false
    };
    attachments.value = [...nextAttachments];
    notice.value = "已撤回为草稿，可修改后重新提交复核";
    rows.value = await fetchSignedSettlements(projectId.value);
  });
}

const reviewConfirmFacts = computed<SensitiveActionFact[]>(() => {
  const row = selected.value;
  if (!row) return [];
  const projectLabel = projectOptions.value.find((item) => item.value === projectId.value)?.label ?? "";
  const contractLabel = contractOptions.value.find((item) => item.value === contractKey.value)?.label ?? "";
  const facts: SensitiveActionFact[] = [];
  if (projectLabel) facts.push({ label: "所属项目", value: projectLabel });
  if (contractLabel) facts.push({ label: "关联合同", value: contractLabel });
  if (overview.value) {
    facts.push({ label: "签约双方", value: `${overview.value.party} / ${overview.value.counterparty}` });
  }
  facts.push({ label: "结算编号", value: number.value.trim() || row.number || "未填写编号" });
  if (row.settlementCategory || settlementCategory.value) {
    const cat = row.settlementCategory ?? settlementCategory.value;
    facts.push({ label: "结算分类", value: categoryLabels[cat] ?? cat });
  }
  const grossVal = grossAmountYuan.value.trim() || row.grossAmountYuan || "";
  if (grossVal) {
    facts.push({ label: "送审/扣前金额", value: formatYuanDisplay(grossVal) });
  }
  const deductionVal = deductionAmountYuan.value.trim() || row.deductionAmountYuan || "";
  if (hasNonZeroYuan(deductionVal)) {
    facts.push({ label: "扣款金额", value: formatYuanDisplay(deductionVal) });
  }
  facts.push({
    label: "本期结算金额",
    value: formatYuanDisplay(amount.value.trim() || row.amountYuan || "0.00"),
    emphasis: true
  });
  const retentionVal = retentionAmountYuan.value.trim() || row.retentionWithheldYuan || "";
  if (hasNonZeroYuan(retentionVal)) {
    facts.push({ label: "质保金扣留", value: formatYuanDisplay(retentionVal) });
    const payableVal = row.payableAmountYuan || computedPayableDisplay.value;
    if (payableVal) {
      facts.push({
        label: "本期应付金额",
        value: payableVal.startsWith("¥") ? payableVal : formatYuanDisplay(payableVal),
        emphasis: true
      });
    }
  }
  if (expectedYuan.value) {
    facts.push({ label: "入账后预计累计", value: formatYuanDisplay(expectedYuan.value) });
  }
  const parsedRowNote = parseAccountingNoteWithInvoice(row.accountingNote);
  const noteVal = auxDetailNote.value.trim() || parsedRowNote.noteText || "";
  if (noteVal) {
    facts.push({ label: "核算备注", value: noteVal });
  }
  const invoiceSummaryVal =
    formatInvoiceSlotSummary(invoiceSlotDraft.value) ||
    formatInvoiceSlotSummary(parsedRowNote.invoiceDraft);
  if (invoiceSummaryVal) {
    facts.push({ label: "发票信息", value: invoiceSummaryVal });
  }
  if (reason.value.trim()) {
    facts.push({
      label: reviewDialogDecision.value === "return" ? "驳回原因" : "复核说明",
      value: reason.value.trim()
    });
  }
  return facts;
});

function openReviewConfirm(decision: "confirm" | "return") {
  if (!selected.value?.canReview || busy.value) return;
  reviewDialogError.value = "";
  rejectDialogReason.value = "";
  rejectDialogReasonError.value = "";
  reviewDialogDecision.value = decision;
}

function closeReviewConfirm() {
  if (busy.value) return;
  reviewDialogError.value = "";
  rejectDialogReason.value = "";
  rejectDialogReasonError.value = "";
  reviewDialogDecision.value = null;
}

async function confirmReview(values: { reason: string; password: string }) {
  const decision = reviewDialogDecision.value;
  if (!decision || !selected.value?.canReview || busy.value) return;
  const finalReason =
    decision === "return"
      ? (reason.value.trim() || rejectDialogReason.value.trim() || values.reason.trim())
      : (values.reason.trim() || reason.value.trim());
  if (decision === "return" && !finalReason) {
    rejectDialogReasonError.value = "请填写驳回原因";
    return;
  }
  const reviewedSettlementId = selected.value.id;
  busy.value = true;
  reviewDialogError.value = "";
  rejectDialogReasonError.value = "";
  error.value = "";
  try {
    if (decision === "confirm" && !selected.value.selfReview) {
      await auth.verifyUnlockPassword(values.password);
    }
    selected.value = await reviewSignedSettlement(
      projectId.value,
      selected.value,
      decision,
      finalReason,
      decision === "confirm" || selected.value.selfReview ? values.password : ""
    );
    reason.value = "";
    rejectDialogReason.value = "";
    reviewDialogDecision.value = null;
    notice.value = decision === "confirm" ? "已确认入账" : "已驳回给原制单人";
    rows.value = await fetchSignedSettlements(projectId.value);
    await readOverview();
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: decision,
          businessType: "signed_contract_settlement",
          businessId: reviewedSettlementId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  } catch (failure) {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(failure, {
        action: decision,
        businessType: "signed_contract_settlement",
        businessId: reviewedSettlementId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        reviewDialogDecision.value = null;
        reviewDialogError.value = "";
        return;
      }
    }
    reviewDialogError.value = formatUnknownApiError(failure, "办理结算失败");
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.signed-settlements,
.signed-settlements__files,
.signed-settlements__section {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.signed-settlements {
  container-type: inline-size;
}

.signed-settlements {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  width: 100%;
  max-width: var(--jg-layout-form-max-width);
  margin-inline: auto;
  min-width: 0;
}

.signed-settlements__surface {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  min-width: 0;
}

.signed-settlements__nav {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.signed-settlements__nav a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--jg-color-brand);
  text-decoration: none;
}

.signed-settlements__nav a:hover {
  text-decoration: underline;
}

.signed-settlements__section {
  padding-block: var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.signed-settlements__section h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  scroll-margin-block-start: var(--jg-space-xl);
}

.signed-settlements__section :deep(.t-form__item) {
  margin-bottom: 0;
  min-width: 0;
}

.signed-settlements__fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.signed-settlements__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-xl);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
}

.signed-settlements__facts p {
  margin: 0;
  overflow-wrap: anywhere;
}

.signed-settlements__actions {
  margin-block-start: var(--jg-space-md);
}

.signed-settlements__actions-guide {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.signed-settlements__inline-error {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.signed-settlements__aux {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.signed-settlements__aux-header,
.signed-settlements__aux-title,
.signed-settlements__aux-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.signed-settlements__aux-header {
  justify-content: space-between;
}

.signed-settlements__aux-body {
  display: grid;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.signed-settlements__aux-preview,
.signed-settlements__aux-hint,
.signed-settlements__aux-summary p {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.signed-settlements__dialog-reason {
  display: grid;
  gap: var(--jg-space-xs);
}

.signed-settlements__dialog-reason > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.signed-settlements__dialog-reason b {
  color: var(--jg-color-danger);
}

.signed-settlements__files input {
  max-width: 100%;
}

.signed-settlements__files ul,
.signed-settlements__records {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.signed-settlements__files li,
.signed-settlements__records li,
.signed-settlements__records-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-md);
  overflow-wrap: anywhere;
}

.signed-settlements__records li,
.signed-settlements__records-heading {
  justify-content: space-between;
}

.signed-settlements__records li {
  padding-block: var(--jg-space-xs);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.signed-settlements__preview {
  display: block;
  max-width: 100%;
  max-height: 70vh;
  margin-inline: auto;
}

@container (max-width: 800px) {
  .signed-settlements__fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (max-width: 580px) {
  .signed-settlements__fields {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .signed-settlements__fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
