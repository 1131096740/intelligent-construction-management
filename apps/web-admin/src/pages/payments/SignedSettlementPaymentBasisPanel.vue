<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { fetchSignedSettlementPaymentBasis, readSignedSettlementAttachment, type ConfirmedPaymentSettlement } from "../../api/signed-contract-settlement.api";
import { downloadPrivateFileByTicket, saveBlob } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";

const props = defineProps<{ projectId: string; contractId: string; contractTypeKey?: string }>();
const auth = useAuthStore();
const CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_SET = new Set<string>(CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS);
const MATERIAL_MECHANICAL_CONTRACT_TYPES = new Set(["material_purchase", "equipment_rental"]);
const SUBCONTRACT_CONTRACT_TYPES = new Set(["labor_subcontract", "professional_subcontract"]);
const canReadContractAttachments = computed(() => {
  const serverCanRead = basis.value?.canReadContractAttachments;
  if (typeof serverCanRead === "boolean") return serverCanRead;
  const roles = auth.user?.roleKeys ?? [];
  if (roles.some((role) => CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_SET.has(role))) return true;
  const typeKey = props.contractTypeKey ?? "";
  if (MATERIAL_MECHANICAL_CONTRACT_TYPES.has(typeKey) && roles.includes("material_director")) {
    return true;
  }
  if (SUBCONTRACT_CONTRACT_TYPES.has(typeKey) && roles.includes("engineering_director")) {
    return true;
  }
  return false;
});
const basis = ref<Awaited<ReturnType<typeof fetchSignedSettlementPaymentBasis>>>();
const busy = ref(false);
const error = ref("");
const expanded = ref(false);
const resolvedFileMeta = ref<Record<string, { fileName?: string; mimeType?: string }>>({});
const previewCache = new Map<string, { blob: Blob; fileName: string; mimeType?: string }>();
let generation = 0;

function resetPreviewState() {
  resolvedFileMeta.value = {};
  previewCache.clear();
}

watch(() => [props.projectId, props.contractId], () => {
  generation += 1;
  basis.value = undefined;
  busy.value = false;
  expanded.value = false;
  error.value = "";
  resetPreviewState();
});

onBeforeUnmount(() => {
  previewCache.clear();
});

async function load() {
  const request = ++generation;
  busy.value = true;
  error.value = "";
  basis.value = undefined;
  resetPreviewState();
  try {
    const result = await fetchSignedSettlementPaymentBasis(props.projectId, props.contractId);
    if (request === generation) basis.value = result;
  } catch (cause) {
    if (request === generation) error.value = formatUnknownApiError(cause, "最新结算依据读取失败");
  } finally {
    if (request === generation) busy.value = false;
  }
}

function resolveSettlementForFile(fileId: string): ConfirmedPaymentSettlement | null {
  if (basis.value?.latestConfirmed?.attachmentFileIds.includes(fileId)) {
    return basis.value.latestConfirmed;
  }
  return (
    basis.value?.confirmedHistory.find((record) => record.attachmentFileIds.includes(fileId)) ??
    null
  );
}

async function openDownload(
  fileId: string,
  settlement?: ConfirmedPaymentSettlement | null,
  accessMode: "download" | "preview" = "download",
  signal?: AbortSignal
): Promise<{ blob: Blob; fileName: string; mimeType?: string } | undefined> {
  const targetSettlement = settlement === undefined ? resolveSettlementForFile(fileId) : settlement;
  const isSignedRegistration = targetSettlement?.source === "signed_registration";
  if (isSignedRegistration && !basis.value?.canReadSignedAttachments) {
    if (accessMode === "preview") {
      throw new Error("已签结算附件由本项目合同员或合同部主管查阅");
    }
    return undefined;
  }

  const cacheKey = isSignedRegistration && targetSettlement
    ? `${targetSettlement.id}:${fileId}`
    : `private:${fileId}`;
  if (accessMode === "preview") {
    const cached = previewCache.get(cacheKey);
    if (cached) return cached;
  }

  const request = generation;
  if (accessMode === "download") error.value = "";
  const input = { downloadReason: "查阅合同结算付款依据", accessMode };
  try {
    let result: { blob: Blob; fileName: string; mimeType?: string } | undefined;
    if (isSignedRegistration && targetSettlement) {
      result = await readSignedSettlementAttachment(
        props.projectId,
        targetSettlement.id,
        fileId,
        input
      );
      if (accessMode === "download") {
        if (request === generation) saveBlob(result.blob, result.fileName);
        return undefined;
      }
    } else {
      result = await downloadPrivateFileByTicket(
        fileId,
        input,
        accessMode === "preview" ? "preview-blob" : undefined,
        accessMode === "preview" ? { signal } : undefined
      );
      if (accessMode === "download") return undefined;
    }

    if (!result) throw new Error("读取结算依据预览失败");
    if (request === generation) {
      previewCache.set(cacheKey, result);
      const prev = resolvedFileMeta.value[cacheKey];
      if (prev?.fileName !== result.fileName || prev?.mimeType !== result.mimeType) {
        resolvedFileMeta.value = {
          ...resolvedFileMeta.value,
          [cacheKey]: { fileName: result.fileName, mimeType: result.mimeType }
        };
      }
    }
    return result;
  } catch (cause) {
    if (accessMode === "download") {
      if (request === generation) error.value = formatUnknownApiError(cause, "结算依据下载失败");
      return undefined;
    }
    throw cause;
  }
}

function buildSettlementGalleryItems(
  settlement: ConfirmedPaymentSettlement,
  fallbackPrefix: string
): InlineFileGalleryItem[] {
  const canRead =
    settlement.source !== "signed_registration" || Boolean(basis.value?.canReadSignedAttachments);
  return settlement.attachmentFileIds.map((fileId, index) => {
    const metaKey =
      settlement.source === "signed_registration" ? `${settlement.id}:${fileId}` : `private:${fileId}`;
    const meta = resolvedFileMeta.value[metaKey];
    return {
      id: `${settlement.source}:${settlement.id}:${fileId}`,
      fileId,
      fileName: meta?.fileName || `${fallbackPrefix} ${index + 1}.pdf`,
      mimeType: meta?.mimeType || "application/pdf",
      canDownload: canRead,
      disabledReason: canRead ? undefined : "已签结算附件由本项目合同员或合同部主管查阅",
      metaItems: [`${settlement.number}`, `本期 ${settlement.amountYuan} 元`],
      loadPreviewBlob: canRead
        ? async (signal) => {
            const res = await openDownload(fileId, settlement, "preview", signal);
            if (!res) throw new Error("读取结算依据预览失败");
            return res;
          }
        : undefined
    };
  });
}

const contractAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const canRead = canReadContractAttachments.value;
  return (basis.value?.contractAttachmentIds ?? []).map((fileId, index) => {
    const meta = resolvedFileMeta.value[`private:${fileId}`];
    return {
      id: `contract:${fileId}`,
      fileId,
      fileName: meta?.fileName || `合同原件 ${index + 1}.pdf`,
      mimeType: meta?.mimeType || "application/pdf",
      canDownload: canRead,
      disabledReason: canRead ? undefined : "当前岗位无权预览或下载该合同原件",
      loadPreviewBlob: canRead
        ? async (signal) => {
            const res = await openDownload(fileId, null, "preview", signal);
            if (!res) throw new Error("读取合同原件预览失败");
            return res;
          }
        : undefined
    };
  });
});

const latestAttachmentGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const latest = basis.value?.latestConfirmed;
  if (!latest || !latest.attachmentFileIds.length) return [];
  return buildSettlementGalleryItems(latest, "最新结算附件");
});

const historyGalleryItemsByKey = computed<Record<string, InlineFileGalleryItem[]>>(() => {
  const map: Record<string, InlineFileGalleryItem[]> = {};
  for (const record of basis.value?.confirmedHistory ?? []) {
    if (!record.attachmentFileIds.length) continue;
    map[`${record.source}:${record.id}`] = buildSettlementGalleryItems(record, `${record.number} 附件`);
  }
  return map;
});
</script>

<template>
  <t-card
    class="signed-basis-panel"
    title="合同结算依据"
  >
    <template #actions>
      <t-button
        variant="outline"
        :loading="busy"
        @click="load"
      >
        查看最新确认与累计
      </t-button>
    </template>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <template v-if="basis">
      <dl class="signed-basis-panel__summary">
        <dt>最新确认</dt>
        <dd v-if="basis.latestConfirmed">
          {{ basis.latestConfirmed.number }} · 本期 {{ basis.latestConfirmed.amountYuan }} 元
        </dd>
        <dd v-else>
          暂无已确认单据
        </dd>
        <dt>合同累计结算</dt>
        <dd>{{ basis.confirmedYuan }} 元</dd>
        <template v-if="basis.downstreamCapacity">
          <dt>已登记付款及代付</dt>
          <dd>{{ basis.downstreamCapacity.recordedPaidYuan }} 元</dd>
          <dt>未结占用</dt>
          <dd>{{ basis.downstreamCapacity.outstandingYuan }} 元</dd>
          <dt>账面未占用余额</dt>
          <dd>{{ basis.downstreamCapacity.unoccupiedYuan }} 元</dd>
          <template v-if="Number(basis.downstreamCapacity.unsettledAdvanceYuan) > 0">
            <dt>尚未结算预付款</dt>
            <dd>{{ basis.downstreamCapacity.unsettledAdvanceYuan }} 元（已付预付款，后续结算自动抵扣）</dd>
          </template>
          <template v-if="Number(basis.downstreamCapacity.overpayYuan) > 0">
            <dt>超付差额</dt>
            <dd>{{ basis.downstreamCapacity.overpayYuan }} 元</dd>
          </template>
          <template v-if="Number(basis.downstreamCapacity.abnormalOverpayYuan) > 0">
            <dt>异常超付</dt>
            <dd>{{ basis.downstreamCapacity.abnormalOverpayYuan }} 元（真实已付保留，不改写原记录）</dd>
          </template>
        </template>
      </dl>
      <t-alert
        v-if="basis.downstreamCapacity?.suspended"
        theme="warning"
        title="合同累计可付余额不足，相关未付申请已暂停"
        message="只按客观余额暂停，不自动挑选先付一笔；可撤回或调整未付部分，新结算补足余额后自动解除。"
      />
      <div class="signed-basis-panel__files">
        <p v-if="!basis.canReadSignedAttachments && (basis.latestConfirmed?.source === 'signed_registration' || basis.confirmedHistory.some(record => record.source === 'signed_registration'))">
          已签结算附件由本项目合同员或合同部主管查阅。
        </p>
        <div
          v-if="contractAttachmentGalleryItems.length"
          class="signed-basis-panel__group"
        >
          <div class="signed-basis-panel__group-title">
            合同原件（{{ contractAttachmentGalleryItems.length }} 份）
          </div>
          <JgInlineFileGallery
            :items="contractAttachmentGalleryItems"
            use-download-event
            preview-reason="查阅合同结算付款依据"
            download-reason="查阅合同结算付款依据"
            @download="openDownload"
          />
        </div>
        <div
          v-if="latestAttachmentGalleryItems.length"
          class="signed-basis-panel__group"
        >
          <div class="signed-basis-panel__group-title">
            最新结算附件（{{ latestAttachmentGalleryItems.length }} 份）
          </div>
          <JgInlineFileGallery
            :items="latestAttachmentGalleryItems"
            use-download-event
            preview-reason="查阅合同结算付款依据"
            download-reason="查阅合同结算付款依据"
            @download="openDownload"
          />
        </div>
        <div v-if="basis.confirmedHistory.length">
          <t-button
            variant="text"
            @click="expanded = !expanded"
          >
            {{ expanded ? "收起历史附件" : "展开历史附件" }}
          </t-button>
        </div>
        <ul
          v-if="expanded"
          class="signed-basis-panel__history-list"
        >
          <li
            v-for="record in basis.confirmedHistory"
            :key="`${record.source}:${record.id}`"
            class="signed-basis-panel__history-item"
          >
            <div class="signed-basis-panel__history-header">
              {{ record.number }} · {{ record.amountYuan }} 元
            </div>
            <JgInlineFileGallery
              v-if="record.attachmentFileIds.length"
              :items="historyGalleryItemsByKey[`${record.source}:${record.id}`] ?? []"
              use-download-event
              preview-reason="查阅合同结算付款依据"
              download-reason="查阅合同结算付款依据"
              @download="openDownload"
            />
          </li>
        </ul>
      </div>
    </template>
  </t-card>
</template>

<style scoped>
.signed-basis-panel__summary { display: grid; grid-template-columns: max-content 1fr; gap: var(--jg-space-sm) var(--jg-space-md); }
.signed-basis-panel__summary dd { margin: 0; overflow-wrap: anywhere; }
.signed-basis-panel__files {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
}
.signed-basis-panel__group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
}
.signed-basis-panel__group-title {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}
.signed-basis-panel__history-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}
.signed-basis-panel__history-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.signed-basis-panel__history-header {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}
@media (max-width: 767px) {
  .signed-basis-panel :deep(.t-card__header) {
    flex-wrap: wrap;
    gap: var(--jg-space-sm);
  }
  .signed-basis-panel__summary {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
  }
  .signed-basis-panel__summary dt {
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
  }
  .signed-basis-panel__summary dd {
    margin-bottom: var(--jg-space-xs);
  }
}
</style>
