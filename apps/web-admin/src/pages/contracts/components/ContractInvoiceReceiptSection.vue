<template>
  <section
    class="invoice-receipt-section"
    aria-label="合同收票与期初已收票台账"
    data-testid="contract-invoice-receipt-section"
  >
    <t-card
      title="收票金额登记与台账"
      :bordered="true"
    >
      <template #actions>
        <t-space
          size="small"
          break-line
        >
          <t-button
            v-if="canEditHistoricalInvoiced"
            size="small"
            variant="outline"
            data-testid="invoice-edit-historical-btn"
            @click="openHistoricalDialog"
          >
            补录期初已收票
          </t-button>
          <t-button
            v-if="canCreateReceipt"
            size="small"
            theme="warning"
            variant="outline"
            data-testid="invoice-create-red-offset-btn"
            @click="openCreateDialog('red_offset')"
          >
            红冲收票
          </t-button>
          <t-button
            v-if="canCreateReceipt"
            size="small"
            theme="primary"
            data-testid="invoice-create-receipt-btn"
            @click="openCreateDialog('receipt')"
          >
            登记收票
          </t-button>
        </t-space>
      </template>

      <t-alert
        v-if="loadError"
        theme="error"
        :message="loadError"
        class="invoice-banner"
      />

      <t-alert
        v-if="ledger?.isUpwardContract"
        theme="info"
        message="对上合同不适用下游进项收票登记。"
        class="invoice-banner"
      />
      <t-alert
        v-else-if="ledger && !ledger.isEligibleForReceipt && ledger.ineligibleReason"
        theme="warning"
        :message="ledger.ineligibleReason"
        class="invoice-banner"
      />

      <t-alert
        v-for="warning in recentWarnings"
        :key="warning.code"
        theme="warning"
        :message="warning.message"
        close
        class="invoice-banner"
        @close="dismissWarning(warning.code)"
      />

      <div
        v-if="ledger && !ledger.isUpwardContract"
        class="invoice-kpi-grid"
      >
        <div
          class="invoice-kpi-item"
          data-testid="kpi-historical-invoiced"
        >
          <span class="invoice-kpi-label">期初已收票</span>
          <strong class="invoice-kpi-value">{{ formatCentsDisplay(ledger.historicalInvoicedCents) }}</strong>
        </div>
        <div
          class="invoice-kpi-item"
          data-testid="kpi-active-receipts"
        >
          <span class="invoice-kpi-label">系统累计收票（含红冲净额）</span>
          <strong class="invoice-kpi-value">{{ formatCentsDisplay(ledger.activeReceiptsNetCents) }}</strong>
        </div>
        <div
          v-if="hasLegacyInvoices"
          class="invoice-kpi-item"
          data-testid="kpi-legacy-invoiced"
        >
          <span class="invoice-kpi-label">历史只读发票</span>
          <strong class="invoice-kpi-value">{{ formatCentsDisplay(ledger.legacyInvoiceRecordCents) }}</strong>
        </div>
        <div
          class="invoice-kpi-item invoice-kpi-item--emphasis"
          data-testid="kpi-total-invoiced"
        >
          <span class="invoice-kpi-label">合计已收票</span>
          <strong class="invoice-kpi-value">{{ formatCentsDisplay(ledger.totalInvoicedCents) }}</strong>
        </div>
        <div
          v-if="missingInvoiceCents !== null"
          class="invoice-kpi-item"
          data-testid="kpi-missing-invoice"
        >
          <span class="invoice-kpi-label">已付欠票</span>
          <strong
            class="invoice-kpi-value"
            :class="BigInt(missingInvoiceCents) > 0n ? 'invoice-tone-warning' : undefined"
          >
            {{ formatCentsDisplay(missingInvoiceCents) }}
          </strong>
        </div>
        <div
          v-if="unbilledSettledCents !== null"
          class="invoice-kpi-item"
          data-testid="kpi-unbilled-settled"
        >
          <span class="invoice-kpi-label">已结未收票</span>
          <strong
            class="invoice-kpi-value"
            :class="BigInt(unbilledSettledCents) > 0n ? 'invoice-tone-warning' : undefined"
          >
            {{ formatCentsDisplay(unbilledSettledCents) }}
          </strong>
        </div>
      </div>

      <div
        v-if="ledger && !ledger.isUpwardContract"
        class="invoice-table-wrap"
      >
        <div
          v-if="!isMobile && ledger.items.length > 0"
          class="jg-table-region jg-table-region--wide jg-desktop-record-list"
        >
          <t-table
            row-key="id"
            size="small"
            :loading="loading"
            :columns="receiptColumns"
            :data="ledger.items"
            data-testid="invoice-receipt-table"
          >
            <template #entryKind="{ row }">
              <t-tag
                size="small"
                variant="light"
                :theme="row.entryKind === 'red_offset' ? 'warning' : 'primary'"
              >
                {{ row.entryKind === "red_offset" ? "红冲收票" : "收票登记" }}
              </t-tag>
            </template>
            <template #invoiceType="{ row }">
              <span>{{ formatInvoiceTypeLabel(row.invoiceType) }}</span>
            </template>
            <template #amountCents="{ row }">
              <span
                class="invoice-amount-num"
                :class="row.entryKind === 'red_offset' ? 'invoice-tone-danger' : undefined"
              >
                {{ formatCentsDisplay(row.amountCents) }}
              </span>
            </template>
            <template #taxInfo="{ row }">
              <span class="jg-money">{{ formatTaxInfo(row) }}</span>
            </template>
            <template #status="{ row }">
              <t-tag
                size="small"
                variant="light"
                :theme="row.status === 'active' ? 'success' : 'default'"
              >
                {{ row.status === "active" ? "有效" : "已作废" }}
              </t-tag>
              <div
                v-if="row.status === 'voided' && row.voidReason"
                class="invoice-meta-sub"
              >
                作废原因：{{ row.voidReason }}
              </div>
            </template>
            <template #note="{ row }">
              <div>{{ row.note || "—" }}</div>
              <div
                v-if="row.reversesReceipt"
                class="invoice-meta-sub"
              >
                冲减原单：{{ row.reversesReceipt.invoiceNumber || row.reversesReceipt.invoiceDate }}
                （{{ formatCentsDisplay(row.reversesReceipt.amountCents) }}）
              </div>
              <div
                v-if="row.attachment"
                class="invoice-meta-sub"
              >
                <t-link
                  theme="primary"
                  size="small"
                  @click="handleDownloadAttachment(row)"
                >
                  附件：{{ row.attachment.originalName }}
                </t-link>
              </div>
            </template>
            <template #operation="{ row }">
              <t-space size="small">
                <t-button
                  v-if="canCreateReceipt && row.status === 'active' && row.entryKind === 'receipt' && BigInt(row.remainingReversibleCents) > 0n"
                  size="small"
                  variant="text"
                  theme="warning"
                  @click="openCreateDialog('red_offset', row)"
                >
                  关联红冲
                </t-button>
                <t-button
                  v-if="canVoidReceipt && row.status === 'active'"
                  size="small"
                  variant="text"
                  theme="danger"
                  :disabled="!row.canVoid"
                  :title="row.voidBlockedReason || undefined"
                  data-testid="invoice-void-row-btn"
                  @click="openVoidDialog(row)"
                >
                  作废
                </t-button>
              </t-space>
            </template>
          </t-table>
        </div>

        <div
          v-else-if="isMobile && ledger.items.length > 0"
          class="invoice-mobile-cards jg-mobile-record-list"
          data-testid="invoice-receipt-mobile-list"
        >
          <article
            v-for="row in ledger.items"
            :key="row.id"
            class="invoice-mobile-card"
          >
            <header class="invoice-mobile-card__head">
              <div class="invoice-mobile-card__tags">
                <t-tag
                  size="small"
                  variant="light"
                  :theme="row.entryKind === 'red_offset' ? 'warning' : 'primary'"
                >
                  {{ row.entryKind === "red_offset" ? "红冲收票" : "收票登记" }}
                </t-tag>
                <t-tag
                  size="small"
                  variant="light"
                  :theme="row.status === 'active' ? 'success' : 'default'"
                >
                  {{ row.status === "active" ? "有效" : "已作废" }}
                </t-tag>
              </div>
              <strong
                class="invoice-amount-num"
                :class="row.entryKind === 'red_offset' ? 'invoice-tone-danger' : undefined"
              >
                {{ formatCentsDisplay(row.amountCents) }}
              </strong>
            </header>
            <dl class="invoice-mobile-card__facts">
              <div>
                <dt>开票日期</dt>
                <dd>{{ row.invoiceDate || "—" }}</dd>
              </div>
              <div>
                <dt>票种</dt>
                <dd>{{ formatInvoiceTypeLabel(row.invoiceType) }}</dd>
              </div>
              <div>
                <dt>发票号码</dt>
                <dd>{{ row.invoiceNumber || "—" }}</dd>
              </div>
              <div>
                <dt>税率 / 税额</dt>
                <dd>{{ formatTaxInfo(row) }}</dd>
              </div>
              <div>
                <dt>登记人</dt>
                <dd>{{ row.createdByName || "—" }}</dd>
              </div>
              <div
                v-if="row.status === 'voided' && row.voidReason"
                class="invoice-mobile-card__wide"
              >
                <dt>作废原因</dt>
                <dd>{{ row.voidReason }}</dd>
              </div>
              <div
                v-if="row.note || row.reversesReceipt || row.attachment"
                class="invoice-mobile-card__wide"
              >
                <dt>备注与附件</dt>
                <dd>
                  <div>{{ row.note || "—" }}</div>
                  <div
                    v-if="row.reversesReceipt"
                    class="invoice-meta-sub"
                  >
                    冲减原单：{{ row.reversesReceipt.invoiceNumber || row.reversesReceipt.invoiceDate }}
                    （{{ formatCentsDisplay(row.reversesReceipt.amountCents) }}）
                  </div>
                  <div
                    v-if="row.attachment"
                    class="invoice-meta-sub"
                  >
                    <t-link
                      theme="primary"
                      size="small"
                      @click="handleDownloadAttachment(row)"
                    >
                      附件：{{ row.attachment.originalName }}
                    </t-link>
                  </div>
                </dd>
              </div>
            </dl>
            <footer
              v-if="(canCreateReceipt && row.status === 'active' && row.entryKind === 'receipt' && BigInt(row.remainingReversibleCents) > 0n) || (canVoidReceipt && row.status === 'active')"
              class="invoice-mobile-card__actions"
            >
              <t-button
                v-if="canCreateReceipt && row.status === 'active' && row.entryKind === 'receipt' && BigInt(row.remainingReversibleCents) > 0n"
                size="small"
                variant="outline"
                theme="warning"
                @click="openCreateDialog('red_offset', row)"
              >
                关联红冲
              </t-button>
              <t-button
                v-if="canVoidReceipt && row.status === 'active'"
                size="small"
                variant="outline"
                theme="danger"
                :disabled="!row.canVoid"
                :title="row.voidBlockedReason || undefined"
                data-testid="invoice-void-row-btn"
                @click="openVoidDialog(row)"
              >
                作废
              </t-button>
            </footer>
          </article>
        </div>

        <div
          v-else-if="!loading"
          class="invoice-empty-state"
        >
          <p>暂无系统收票登记记录。会计或财务主管可按实际收到发票随时登记（允许先票后款）。</p>
        </div>

        <div
          v-if="ledger.legacyInvoices.length > 0"
          class="invoice-legacy-block"
        >
          <h4 class="invoice-legacy-title">
            历史只读发票记录（{{ ledger.legacyInvoices.length }} 笔）
          </h4>
          <div
            v-if="!isMobile"
            class="jg-table-region jg-desktop-record-list"
          >
            <t-table
              row-key="id"
              size="small"
              :columns="legacyColumns"
              :data="ledger.legacyInvoices"
            >
              <template #amountCents="{ row }">
                <span class="invoice-amount-num">
                  {{ formatCentsDisplay(row.amountCents) }}
                </span>
              </template>
            </t-table>
          </div>
          <div
            v-else
            class="invoice-mobile-cards jg-mobile-record-list"
          >
            <article
              v-for="row in ledger.legacyInvoices"
              :key="row.id"
              class="invoice-mobile-card"
            >
              <header class="invoice-mobile-card__head">
                <strong>{{ row.invoiceNumber || "历史发票" }}</strong>
                <strong class="invoice-amount-num">{{ formatCentsDisplay(row.amountCents) }}</strong>
              </header>
              <dl class="invoice-mobile-card__facts">
                <div>
                  <dt>开票日期</dt>
                  <dd>{{ row.issueDate || "—" }}</dd>
                </div>
                <div>
                  <dt>票种</dt>
                  <dd>{{ row.invoiceType || "—" }}</dd>
                </div>
              </dl>
            </article>
          </div>
        </div>
      </div>
    </t-card>

    <!-- 登记收票 / 红冲收票弹窗 -->
    <t-dialog
      v-model:visible="createDialogVisible"
      attach="body"
      destroy-on-close
      :header="createForm.entryKind === 'red_offset' ? '红冲收票登记' : '登记收到发票'"
      width="560px"
      :confirm-btn="{ content: createForm.entryKind === 'red_offset' ? '确认红冲登记' : '确认登记收票', theme: createForm.entryKind === 'red_offset' ? 'warning' : 'primary', loading: submittingCreate }"
      :cancel-btn="{ content: '取消', disabled: submittingCreate }"
      @confirm="handleSubmitCreate"
    >
      <t-alert
        v-if="createError"
        theme="error"
        :message="createError"
        class="invoice-banner"
      />
      <t-alert
        v-if="createForm.entryKind === 'red_offset'"
        theme="warning"
        message="红冲金额请填写正数，系统将自动以负数（红字）冲减合同累计已收票金额，并校验红冲后净收票不小于 0。"
        class="invoice-banner"
      />
      <t-form
        label-align="top"
        class="invoice-dialog-form"
      >
        <t-form-item
          v-if="createForm.entryKind === 'red_offset' && reversibleReceipts.length > 0"
          label="关联原收票单（选填）"
        >
          <t-select
            v-model="createForm.reversesReceiptId"
            clearable
            placeholder="可选指定被红冲的正向收票单（留空则按合同净收票冲减）"
            :options="reversibleReceiptOptions"
          />
        </t-form-item>

        <div class="invoice-form-row">
          <t-form-item
            label="发票类型"
            required-mark
          >
            <t-select
              v-model="createForm.invoiceType"
              :options="invoiceTypeOptions"
            />
          </t-form-item>
          <t-form-item
            label="开票日期"
            required-mark
          >
            <t-date-picker
              v-model="createForm.invoiceDate"
              format="YYYY-MM-DD"
              value-type="YYYY-MM-DD"
              placeholder="请选择开票日期"
            />
          </t-form-item>
        </div>

        <div class="invoice-form-row">
          <t-form-item
            :label="createForm.entryKind === 'red_offset' ? '红冲含税金额（填正数）' : '含税金额'"
            required-mark
          >
            <JgMoneyInput
              v-model="createForm.amountYuanText"
              unit="yuan"
              :max-decimals="2"
              required
              placeholder="例如 12800.50"
              data-testid="invoice-amount-input"
            />
          </t-form-item>
          <t-form-item label="发票号码（选填）">
            <t-input
              v-model="createForm.invoiceNumber"
              :maxlength="100"
              placeholder="例如 24312000000123456789"
            />
          </t-form-item>
        </div>

        <div class="invoice-form-row">
          <t-form-item label="税率（选填）">
            <t-select
              v-model="createForm.taxRateBps"
              clearable
              placeholder="选填常见税率"
              :options="taxRateOptions"
            />
          </t-form-item>
          <t-form-item :label="createForm.entryKind === 'red_offset' ? '红冲税额（选填正数）' : '税额（选填）'">
            <JgMoneyInput
              v-model="createForm.taxAmountYuanText"
              unit="yuan"
              :max-decimals="2"
              placeholder="可选，不超过含税金额"
            />
          </t-form-item>
        </div>

        <t-form-item label="销方名称（选填）">
          <t-input
            v-model="createForm.sellerName"
            :maxlength="200"
            placeholder="默认可填合同对方单位名称"
          />
        </t-form-item>

        <t-form-item
          :label="createForm.entryKind === 'red_offset' ? '红冲原因说明（必填）' : '备注说明（选填）'"
          :required-mark="createForm.entryKind === 'red_offset'"
        >
          <t-textarea
            v-model="createForm.note"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            :placeholder="createForm.entryKind === 'red_offset' ? '请说明退票、开错重开或红字信息表原因' : '选填备注'"
            data-testid="invoice-note-input"
          />
        </t-form-item>

        <t-form-item label="发票附件（选填，PDF/JPG/PNG/WebP）">
          <JgFileUploader
            :key="attachmentUploadKey"
            v-model="attachmentFiles"
            variant="compact"
            :max="1"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            :upload="uploadInvoiceAttachment"
            :disabled="submittingCreate"
            :enable-paste="createDialogVisible"
            select-button-text="选择发票附件"
            hint="支持 PDF / JPG / PNG / WebP，支持拖拽或粘贴截图自动上传预览"
            preview-reason="合同收票附件在线预览"
            download-reason="合同收票附件下载"
            @remove="handleAttachmentRemove"
          />
        </t-form-item>
      </t-form>
    </t-dialog>

    <!-- 财务主管作废二次确认弹窗 -->
    <SensitiveActionDialog
      v-model="voidDialogVisible"
      title="确认作废收票记录（不可撤销）"
      description="作废后该笔收票记录将永久锁定不可恢复，并记入审计日志。请核对单据信息并填写作废原因。"
      :facts="voidDialogFacts"
      confirm-text="二次确认并作废"
      confirm-theme="danger"
      require-reason
      reason-label="作废原因"
      :loading="submittingVoid"
      :error="voidError"
      @confirm="handleSubmitVoid"
    />

    <!-- 历史合同接管期初已收票补录弹窗 -->
    <t-dialog
      v-model:visible="historicalDialogVisible"
      attach="body"
      header="补录 / 调整期初已收票金额"
      width="480px"
      :confirm-btn="{ content: '保存期初已收票', theme: 'primary', loading: submittingHistorical }"
      :cancel-btn="{ content: '取消', disabled: submittingHistorical }"
      @confirm="handleSubmitHistorical"
    >
      <t-alert
        v-if="historicalError"
        theme="error"
        :message="historicalError"
        class="invoice-banner"
      />
      <t-alert
        theme="info"
        message="仅调整历史合同接管时的「期初已收票金额」，不会触动经营成本、现金池、历史结算或付款上限，并记录变更前后审计日志。"
        class="invoice-banner"
      />
      <t-form
        label-align="top"
        class="invoice-dialog-form"
      >
        <t-form-item label="当前期初已收票">
          <strong>{{ formatCentsDisplay(ledger?.historicalInvoicedCents ?? "0") }}</strong>
        </t-form-item>
        <t-form-item
          label="更新后期初已收票金额（非负）"
          required-mark
        >
          <JgMoneyInput
            v-model="historicalAmountYuanText"
            unit="yuan"
            :max-decimals="2"
            required
            placeholder="例如 50000.00"
            data-testid="invoice-historical-amount-input"
          />
        </t-form-item>
        <t-form-item
          label="补录 / 调整原因（必填）"
          required-mark
        >
          <t-textarea
            v-model="historicalReason"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请说明核对依据或补录原因"
            data-testid="invoice-historical-reason-input"
          />
        </t-form-item>
      </t-form>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { MessagePlugin } from "tdesign-vue-next";
import { useAuthStore } from "../../../auth/auth.store";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  createContractInvoiceReceipt,
  fetchContractInvoiceReceiptAttachmentBlob,
  fetchContractInvoiceReceipts,
  uploadContractInvoiceReceiptFile,
  voidContractInvoiceReceipt,
  type ContractInvoiceReceiptEntryKind,
  type ContractInvoiceReceiptInvoiceType,
  type ContractInvoiceReceiptItemView,
  type ContractInvoiceReceiptLedgerView,
  type ContractInvoiceReceiptWarning
} from "../../../api/contract-invoice-receipt.api";
import { updateSimpleTakeoverHistoricalInvoiced } from "../../../api/simple-contract-takeover.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  centsTextToInputYuanText,
  formatCentsDisplay,
  yuanTextToCentsText
} from "../../../lib/money";
import JgFileUploader, { type JgFileUploadResult, type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../../components/sensitive-action-dialog.config";
import { discardUnlinkedPrivateFileWithCapability } from "../../../lib/unlinked-file-cleanup";

const props = withDefaults(
  defineProps<{
    contractId: string;
    paidTotalCents?: string | null;
    settledTotalCents?: string | null;
    counterpartyName?: string | null;
    userRoleKeys?: readonly string[];
  }>(),
  {
    paidTotalCents: null,
    settledTotalCents: null,
    counterpartyName: null,
    userRoleKeys: undefined
  }
);

const emit = defineEmits<{
  (event: "changed"): void;
}>();

const authStore = useAuthStore();
const isMobile = useCompactViewport();

const loading = ref(false);
const loadError = ref("");
const ledger = ref<ContractInvoiceReceiptLedgerView | null>(null);
const recentWarnings = ref<ContractInvoiceReceiptWarning[]>([]);

const effectiveRoleKeys = computed<readonly string[]>(
  () => props.userRoleKeys ?? authStore.user?.roleKeys ?? []
);

const hasWriteRole = computed(() =>
  effectiveRoleKeys.value.some(
    (role) => role === "finance_accountant" || role === "finance_director"
  )
);

const hasVoidRole = computed(() =>
  effectiveRoleKeys.value.includes("finance_director")
);

const canCreateReceipt = computed(
  () => Boolean(ledger.value?.canCreate) && hasWriteRole.value
);

const canVoidReceipt = computed(
  () => Boolean(ledger.value?.canVoid) && hasVoidRole.value
);

const canEditHistoricalInvoiced = computed(
  () =>
    Boolean(ledger.value?.canEditHistoricalInvoiced) &&
    Boolean(ledger.value?.confirmedTakeoverId) &&
    hasWriteRole.value
);

const hasLegacyInvoices = computed(
  () =>
    Boolean(ledger.value) &&
    (BigInt(ledger.value!.legacyInvoiceRecordCents) !== 0n ||
      ledger.value!.legacyInvoices.length > 0)
);

function parseOptionalBigInt(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined || value.trim() === "") return null;
  if (!/^-?\d+$/u.test(value.trim())) return null;
  return BigInt(value.trim());
}

const missingInvoiceCents = computed<string | null>(() => {
  if (!ledger.value) return null;
  const paid = parseOptionalBigInt(props.paidTotalCents);
  if (paid === null) return null;
  const invoiced = BigInt(ledger.value.totalInvoicedCents);
  const diff = paid > invoiced ? paid - invoiced : 0n;
  return diff.toString();
});

const unbilledSettledCents = computed<string | null>(() => {
  if (!ledger.value) return null;
  const settled = parseOptionalBigInt(props.settledTotalCents);
  if (settled === null) return null;
  const invoiced = BigInt(ledger.value.totalInvoicedCents);
  const diff = settled > invoiced ? settled - invoiced : 0n;
  return diff.toString();
});

const reversibleReceipts = computed(() =>
  (ledger.value?.items ?? []).filter(
    (item) =>
      item.status === "active" &&
      item.entryKind === "receipt" &&
      BigInt(item.remainingReversibleCents) > 0n
  )
);

const reversibleReceiptOptions = computed(() =>
  reversibleReceipts.value.map((item) => ({
    value: item.id,
    label: `${item.invoiceDate} · ${item.invoiceNumber || "无票号"} · 可红冲 ${formatCentsDisplay(item.remainingReversibleCents)}`
  }))
);

const invoiceTypeOptions = [
  { label: "增值税专用发票", value: "vat_special" },
  { label: "增值税普通发票", value: "vat_general" },
  { label: "其他收据/票据", value: "other_receipt" }
];

const taxRateOptions = [
  { label: "13%", value: 1300 },
  { label: "9%", value: 900 },
  { label: "6%", value: 600 },
  { label: "3%", value: 300 },
  { label: "1%", value: 100 },
  { label: "0% / 免税", value: 0 }
];

const receiptColumns = [
  { colKey: "invoiceDate", title: "开票日期", width: 112 },
  { colKey: "entryKind", title: "类型", width: 96 },
  { colKey: "invoiceType", title: "票种", width: 120 },
  { colKey: "invoiceNumber", title: "发票号码", width: 150 },
  { colKey: "amountCents", title: "含税金额", width: 130, align: "right" as const },
  { colKey: "taxInfo", title: "税率 / 税额", width: 130, align: "right" as const },
  { colKey: "status", title: "状态", width: 100 },
  { colKey: "note", title: "备注与附件", minWidth: 180 },
  { colKey: "createdByName", title: "登记人", width: 92 },
  { colKey: "operation", title: "操作", width: 136 }
];

const legacyColumns = [
  { colKey: "issueDate", title: "开票日期", width: 120 },
  { colKey: "invoiceNumber", title: "发票号码", minWidth: 160 },
  { colKey: "invoiceType", title: "票种", width: 140 },
  { colKey: "amountCents", title: "金额", width: 140, align: "right" as const }
];

function formatInvoiceTypeLabel(invoiceType: ContractInvoiceReceiptInvoiceType): string {
  if (invoiceType === "vat_special") return "增值税专票";
  if (invoiceType === "vat_general") return "增值税普票";
  return "其他票据";
}

function formatTaxInfo(row: ContractInvoiceReceiptItemView): string {
  const parts: string[] = [];
  if (row.taxRateBps !== null && row.taxRateBps !== undefined) {
    const whole = Math.floor(row.taxRateBps / 100);
    const frac = row.taxRateBps % 100;
    parts.push(frac === 0 ? `${whole}%` : `${(row.taxRateBps / 100).toFixed(2)}%`);
  }
  if (row.taxAmountCents !== null && row.taxAmountCents !== undefined) {
    parts.push(formatCentsDisplay(row.taxAmountCents));
  }
  return parts.length ? parts.join(" / ") : "—";
}

function todayShanghaiDate(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  return formatter.format(new Date());
}

function extractErrorText(error: unknown, fallback: string): string {
  return formatUnknownApiError(error, fallback);
}

async function reload() {
  if (!props.contractId) return;
  loading.value = true;
  loadError.value = "";
  try {
    ledger.value = await fetchContractInvoiceReceipts(props.contractId);
  } catch (error) {
    loadError.value = extractErrorText(error, "读取合同收票台账失败");
  } finally {
    loading.value = false;
  }
}

function dismissWarning(code: ContractInvoiceReceiptWarning["code"]) {
  recentWarnings.value = recentWarnings.value.filter((item) => item.code !== code);
}

// 登记 / 红冲弹窗状态
const createDialogVisible = ref(false);
const submittingCreate = ref(false);
const createError = ref("");
const attachmentFiles = ref<JgUploaderFileItem[]>([]);
const attachmentUploadKey = ref(0);
const createForm = reactive<{
  entryKind: ContractInvoiceReceiptEntryKind;
  invoiceType: ContractInvoiceReceiptInvoiceType;
  invoiceDate: string;
  amountYuanText: string;
  taxRateBps: number | undefined;
  taxAmountYuanText: string;
  invoiceNumber: string;
  sellerName: string;
  note: string;
  reversesReceiptId: string;
  attachmentFileId: string;
}>({
  entryKind: "receipt",
  invoiceType: "vat_special",
  invoiceDate: todayShanghaiDate(),
  amountYuanText: "",
  taxRateBps: undefined,
  taxAmountYuanText: "",
  invoiceNumber: "",
  sellerName: "",
  note: "",
  reversesReceiptId: "",
  attachmentFileId: ""
});

function resetCreateAttachmentPicker(options?: { discardUncommitted?: boolean }) {
  if (options?.discardUncommitted !== false) {
    const uncommittedId = createForm.attachmentFileId.trim();
    if (uncommittedId) {
      void discardUnlinkedPrivateFileWithCapability(uncommittedId);
    }
  }
  attachmentFiles.value = [];
  createForm.attachmentFileId = "";
  attachmentUploadKey.value += 1;
}

watch(
  () => props.contractId,
  () => {
    recentWarnings.value = [];
    createDialogVisible.value = false;
    resetCreateAttachmentPicker();
    void reload();
  },
  { immediate: true }
);

watch(createDialogVisible, (visible) => {
  if (!visible) {
    resetCreateAttachmentPicker();
  }
});

onBeforeUnmount(() => {
  resetCreateAttachmentPicker();
});

function openCreateDialog(
  kind: ContractInvoiceReceiptEntryKind,
  targetReceipt?: ContractInvoiceReceiptItemView
) {
  createError.value = "";
  createForm.entryKind = kind;
  createForm.invoiceType = targetReceipt?.invoiceType ?? "vat_special";
  createForm.invoiceDate = todayShanghaiDate();
  createForm.amountYuanText = targetReceipt
    ? centsTextToInputYuanText(targetReceipt.remainingReversibleCents)
    : "";
  createForm.taxRateBps = targetReceipt?.taxRateBps ?? undefined;
  createForm.taxAmountYuanText = "";
  createForm.invoiceNumber = "";
  createForm.sellerName = targetReceipt?.sellerName ?? props.counterpartyName ?? "";
  createForm.note = "";
  createForm.reversesReceiptId = kind === "red_offset" && targetReceipt ? targetReceipt.id : "";
  resetCreateAttachmentPicker();
  createDialogVisible.value = true;
}

async function uploadInvoiceReceiptFileWithCapability(contractId: string, file: File) {
  const latest = await fetchContractInvoiceReceipts(contractId);
  const sameContract = latest.contractId === contractId;
  if (!sameContract) throw new Error("读取的合同收票台账与当前合同不一致");
  const operationAllowed = latest.canCreate;
  if (!operationAllowed) throw new Error("当前账号无权上传该合同的发票附件");
  return uploadContractInvoiceReceiptFile(contractId, file);
}

async function createInvoiceReceiptWithCapability(
  contractId: string,
  payload: Parameters<typeof createContractInvoiceReceipt>[1]
) {
  const latest = await fetchContractInvoiceReceipts(contractId);
  const sameContract = latest.contractId === contractId;
  if (!sameContract) throw new Error("读取的合同收票台账与当前合同不一致");
  const operationAllowed = latest.canCreate;
  if (!operationAllowed) throw new Error("当前账号无权登记或红冲该合同收票");
  return createContractInvoiceReceipt(contractId, payload);
}

async function voidInvoiceReceiptWithCapability(
  contractId: string,
  receiptId: string,
  payload: Parameters<typeof voidContractInvoiceReceipt>[2]
) {
  const latest = await fetchContractInvoiceReceipts(contractId);
  const sameContract = latest.contractId === contractId;
  if (!sameContract) throw new Error("读取的合同收票台账与当前合同不一致");
  const operationAllowed = latest.canVoid;
  if (!operationAllowed) throw new Error("当前账号无权作废该合同的收票记录");
  return voidContractInvoiceReceipt(contractId, receiptId, payload);
}

async function updateHistoricalInvoicedWithCapability(
  contractId: string,
  takeoverId: string,
  payload: Parameters<typeof updateSimpleTakeoverHistoricalInvoiced>[1]
) {
  const latest = await fetchContractInvoiceReceipts(contractId);
  const sameContract = latest.contractId === contractId;
  if (!sameContract) throw new Error("读取的合同收票台账与当前合同不一致");
  const operationAllowed = latest.canEditHistoricalInvoiced;
  if (!operationAllowed) throw new Error("当前账号无权补录或调整该合同期初已收票金额");
  return updateSimpleTakeoverHistoricalInvoiced(takeoverId, payload);
}

async function uploadInvoiceAttachment(file: File): Promise<JgFileUploadResult> {
  const targetContractId = props.contractId;
  const uploadSessionKey = attachmentUploadKey.value;
  try {
    const uploaded = await uploadInvoiceReceiptFileWithCapability(targetContractId, file);
    if (props.contractId !== targetContractId || attachmentUploadKey.value !== uploadSessionKey) {
      void discardUnlinkedPrivateFileWithCapability(uploaded.fileId);
      throw new Error("收票弹窗已关闭或切换合同");
    }
    createForm.attachmentFileId = uploaded.fileId;
    return {
      fileId: uploaded.fileId,
      fileName: uploaded.originalName || file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size
    };
  } catch (error) {
    const msg = extractErrorText(error, "上传发票附件失败");
    if (props.contractId === targetContractId && attachmentUploadKey.value === uploadSessionKey) {
      createError.value = msg;
    }
    throw error;
  }
}

async function handleAttachmentUpload(file: { raw?: File }) {
  if (!file.raw) {
    return { status: "fail", error: "未读取到待上传文件" };
  }
  try {
    const uploaded = await uploadInvoiceAttachment(file.raw);
    return { status: "success", response: { url: uploaded.fileId } };
  } catch (error) {
    const msg = extractErrorText(error, "上传发票附件失败");
    return { status: "fail", error: msg };
  }
}

function handleAttachmentRemove() {
  createForm.attachmentFileId = "";
  attachmentFiles.value = [];
}

async function handleSubmitCreate() {
  createError.value = "";
  if (!createForm.invoiceDate.trim()) {
    createError.value = "请选择开票日期";
    return;
  }

  let positiveAmountCents: string;
  try {
    positiveAmountCents = yuanTextToCentsText(createForm.amountYuanText.trim());
  } catch {
    createError.value = "含税金额必须是非负数字，最多保留两位小数";
    return;
  }
  if (BigInt(positiveAmountCents) <= 0n) {
    createError.value = "含税金额必须大于 0";
    return;
  }

  let taxAmountCents: string | undefined;
  if (createForm.taxAmountYuanText.trim()) {
    try {
      const positiveTaxCents = yuanTextToCentsText(createForm.taxAmountYuanText.trim());
      if (BigInt(positiveTaxCents) > BigInt(positiveAmountCents)) {
        createError.value = "税额不能超过含税金额";
        return;
      }
      taxAmountCents =
        createForm.entryKind === "red_offset" && BigInt(positiveTaxCents) > 0n
          ? `-${positiveTaxCents}`
          : positiveTaxCents;
    } catch {
      createError.value = "税额必须是非负数字，最多保留两位小数";
      return;
    }
  }

  const trimmedNote = createForm.note.trim();
  if (createForm.entryKind === "red_offset" && !trimmedNote) {
    createError.value = "登记红冲收票时必须填写红冲原因说明";
    return;
  }

  const signedAmountCents =
    createForm.entryKind === "red_offset" ? `-${positiveAmountCents}` : positiveAmountCents;

  submittingCreate.value = true;
  try {
    const result = await createInvoiceReceiptWithCapability(props.contractId, {
      entryKind: createForm.entryKind,
      invoiceType: createForm.invoiceType,
      invoiceDate: createForm.invoiceDate.trim(),
      amountCents: signedAmountCents,
      ...(createForm.taxRateBps !== undefined ? { taxRateBps: createForm.taxRateBps } : {}),
      ...(taxAmountCents !== undefined ? { taxAmountCents } : {}),
      ...(createForm.invoiceNumber.trim() ? { invoiceNumber: createForm.invoiceNumber.trim() } : {}),
      ...(createForm.sellerName.trim() ? { sellerName: createForm.sellerName.trim() } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...(createForm.entryKind === "red_offset" && createForm.reversesReceiptId
        ? { reversesReceiptId: createForm.reversesReceiptId }
        : {}),
      ...(createForm.attachmentFileId ? { attachmentFileId: createForm.attachmentFileId } : {})
    });
    resetCreateAttachmentPicker({ discardUncommitted: false });
    createDialogVisible.value = false;
    recentWarnings.value = result.warnings;
    MessagePlugin.success(
      createForm.entryKind === "red_offset" ? "红冲收票已登记" : "收票金额已登记"
    );
    await reload();
    emit("changed");
  } catch (error) {
    createError.value = extractErrorText(error, "提交收票登记失败");
  } finally {
    submittingCreate.value = false;
  }
}

// 作废弹窗状态
const voidDialogVisible = ref(false);
const submittingVoid = ref(false);
const voidError = ref("");
const voidReason = ref("");
const voidTarget = ref<ContractInvoiceReceiptItemView | null>(null);
const voidDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (!voidTarget.value) return [];
  return [
    {
      label: "单据类型",
      value: voidTarget.value.entryKind === "red_offset" ? "红冲收票" : "收票登记"
    },
    { label: "开票日期", value: voidTarget.value.invoiceDate || "—" },
    { label: "发票号码", value: voidTarget.value.invoiceNumber || "—" },
    {
      label: "含税金额",
      value: formatCentsDisplay(voidTarget.value.amountCents),
      emphasis: true
    }
  ];
});

function openVoidDialog(row: ContractInvoiceReceiptItemView) {
  voidError.value = "";
  voidReason.value = "";
  voidTarget.value = row;
  voidDialogVisible.value = true;
}

async function handleSubmitVoid(payload?: { reason?: string; password?: string }) {
  if (!voidTarget.value) return;
  const rawReason = payload?.reason !== undefined ? payload.reason : voidReason.value;
  const trimmedReason = rawReason.trim();
  if (!trimmedReason) {
    voidError.value = "请填写作废原因";
    return;
  }
  voidReason.value = trimmedReason;
  voidError.value = "";
  submittingVoid.value = true;
  try {
    await voidInvoiceReceiptWithCapability(props.contractId, voidTarget.value.id, {
      voidReason: trimmedReason
    });
    voidDialogVisible.value = false;
    MessagePlugin.success("收票记录已作废");
    await reload();
    emit("changed");
  } catch (error) {
    voidError.value = extractErrorText(error, "作废收票记录失败");
  } finally {
    submittingVoid.value = false;
  }
}

// 期初已收票补录弹窗状态
const historicalDialogVisible = ref(false);
const submittingHistorical = ref(false);
const historicalError = ref("");
const historicalAmountYuanText = ref("");
const historicalReason = ref("");

function openHistoricalDialog() {
  historicalError.value = "";
  historicalAmountYuanText.value = centsTextToInputYuanText(
    ledger.value?.historicalInvoicedCents ?? "0"
  );
  historicalReason.value = "";
  historicalDialogVisible.value = true;
}

async function handleSubmitHistorical() {
  const takeoverId = ledger.value?.confirmedTakeoverId;
  if (!takeoverId) {
    historicalError.value = "当前合同没有已确认的历史接管记录，无法补录期初已收票";
    return;
  }
  let centsText: string;
  try {
    centsText = yuanTextToCentsText(historicalAmountYuanText.value.trim());
  } catch {
    historicalError.value = "期初已收票金额必须是非负数字，最多保留两位小数";
    return;
  }
  const trimmedReason = historicalReason.value.trim();
  if (!trimmedReason) {
    historicalError.value = "请填写补录或调整原因";
    return;
  }

  historicalError.value = "";
  submittingHistorical.value = true;
  try {
    await updateHistoricalInvoicedWithCapability(props.contractId, takeoverId, {
      historicalInvoicedCents: centsText,
      reason: trimmedReason
    });
    historicalDialogVisible.value = false;
    MessagePlugin.success("期初已收票金额已更新");
    await reload();
    emit("changed");
  } catch (error) {
    historicalError.value = extractErrorText(error, "更新期初已收票金额失败");
  } finally {
    submittingHistorical.value = false;
  }
}

async function handleDownloadAttachment(row: ContractInvoiceReceiptItemView) {
  if (!row.attachment) return;
  try {
    const blob = await fetchContractInvoiceReceiptAttachmentBlob(props.contractId, row.id, true);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = row.attachment.originalName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch (error) {
    MessagePlugin.error(extractErrorText(error, "下载发票附件失败"));
  }
}

defineExpose({
  reload,
  ledger,
  canCreateReceipt,
  canVoidReceipt,
  canEditHistoricalInvoiced,
  missingInvoiceCents,
  unbilledSettledCents,
  createDialogVisible,
  createForm,
  createError,
  attachmentFiles,
  attachmentUploadKey,
  handleAttachmentUpload,
  handleAttachmentRemove,
  openCreateDialog,
  handleSubmitCreate,
  voidDialogVisible,
  voidTarget,
  voidReason,
  voidError,
  openVoidDialog,
  handleSubmitVoid,
  historicalDialogVisible,
  historicalAmountYuanText,
  historicalReason,
  historicalError,
  openHistoricalDialog,
  handleSubmitHistorical
});
</script>

<style scoped>
.invoice-receipt-section {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.invoice-banner {
  margin-bottom: var(--jg-space-md);
}

.invoice-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-summary-item-min-width), 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-lg);
}

.invoice-kpi-item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.invoice-kpi-item--emphasis {
  background: var(--jg-color-bg-brand-soft);
}

.invoice-kpi-label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
}

.invoice-kpi-value {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.invoice-amount-num {
  font-variant-numeric: tabular-nums;
  font-weight: var(--jg-font-weight-medium);
}

.invoice-tone-warning {
  color: var(--jg-color-warning);
}

.invoice-tone-danger {
  color: var(--jg-color-danger);
}

.invoice-table-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  min-width: 0;
}

.invoice-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.invoice-mobile-card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow-wrap: anywhere;
}

.invoice-mobile-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.invoice-mobile-card__tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.invoice-mobile-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.invoice-mobile-card__facts > div {
  min-width: 0;
}

.invoice-mobile-card__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.invoice-mobile-card__facts dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.invoice-mobile-card__wide {
  grid-column: 1 / -1;
}

.invoice-mobile-card__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.invoice-meta-sub {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.invoice-empty-state {
  padding: var(--jg-space-lg);
  text-align: center;
  border: 1px dashed var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.invoice-legacy-block {
  margin-top: var(--jg-space-sm);
}

.invoice-legacy-title {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-subtitle);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
}

.invoice-dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.invoice-form-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

@media (max-width: 767px) {
  .invoice-form-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
