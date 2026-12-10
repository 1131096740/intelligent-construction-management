<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { SpotProcurementReceiptPhotoReadModel } from "../../../api/spot-procurement.api";
import JgImageCompressToggle from "../../../components/JgImageCompressToggle.vue";
import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";
import { smartCompressImage } from "../../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../../lib/inline-file-gallery";

const props = defineProps<{ photos: SpotProcurementReceiptPhotoReadModel[]; readonly?: boolean; busy?: boolean }>();
const emit = defineEmits<{
  upload: [payload: { file: File; source: "camera" | "album"; category: "material_scene" | "delivery_note"; note: string; appendReason: string }];
  remove: [photoId: string];
}>();

let originalFile: File | null = null;
let selectedFile: File | null = null;
let compressionGeneration = 0;
let compressionTask: Promise<File | null> | null = null;
const previewFile = ref<File | null>(null);
const keepOriginal = ref(false);
const compressionFeedback = ref("");
const source = ref<"camera" | "album">("album");
const category = ref<"material_scene" | "delivery_note">("material_scene");
const note = ref("");
const appendReason = ref("");

function reprocessOriginalFile(picked: File) {
  const token = ++compressionGeneration;
  compressionFeedback.value = "";
  if (keepOriginal.value) {
    selectedFile = picked;
    previewFile.value = picked;
    compressionTask = null;
    return;
  }
  selectedFile = picked;
  previewFile.value = picked;
  compressionTask = smartCompressImage(picked, {
    keepOriginal: false
  }).then((compressed) => {
    if (token !== compressionGeneration || originalFile !== picked) return selectedFile;
    selectedFile = compressed.file;
    previewFile.value = compressed.file;
    compressionFeedback.value = compressed.summaryText;
    return compressed.file;
  });
}

watch(keepOriginal, () => {
  if (originalFile) {
    reprocessOriginalFile(originalFile);
  }
});

const pendingLocalItems = computed<InlineFileGalleryItem[]>(() =>
  previewFile.value
    ? [{
        id: `local-receipt-photo-${previewFile.value.name}-${previewFile.value.size}`,
        fileName: previewFile.value.name,
        mimeType: previewFile.value.type,
        sizeBytes: previewFile.value.size,
        localFile: previewFile.value,
        uploadState: "pending",
        uploadProgressText: compressionFeedback.value || "待上传并生成水印",
        canDownload: false
      }]
    : []
);

const photoGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  props.photos.map((photo) => ({
    id: photo.id,
    fileId: photo.watermarkedFileId,
    fileName: `${photo.category === "material_scene" ? "材料现场照片" : "乙方送货单"}-${photo.id.slice(0, 8)}.jpg`,
    mimeType: "image/jpeg",
    tags: [
      {
        label: photo.category === "material_scene" ? "材料现场照片" : "乙方送货单",
        theme: photo.category === "material_scene" ? "primary" : "default"
      },
      ...(photo.locked ? [{ label: "已锁定", theme: "success" as const }] : [])
    ],
    metaItems: [
      photo.source === "camera" ? "系统拍照" : "相册上传",
      photo.serverRecordedAt,
      `上传人：${photo.uploadedByUserId}`,
      ...(photo.locked ? ["已提交照片不可删除或替换"] : [])
    ],
    canDownload: true,
    canRemove: !props.readonly && !photo.locked
  }))
);

function select(files: File[]) {
  selectedFile = files[0] ?? null;
  originalFile = selectedFile;
  compressionGeneration += 1;
  compressionFeedback.value = "";
  previewFile.value = selectedFile;
  if (!selectedFile) {
    compressionTask = null;
    return;
  }
  reprocessOriginalFile(selectedFile);
}

async function submit() {
  const file = compressionTask ? await compressionTask : selectedFile;
  if (!file) return;
  emit("upload", {
    file,
    source: source.value,
    category: category.value,
    note: note.value,
    appendReason: appendReason.value
  });
}

function handleRemove(photoId: string) {
  emit("remove", photoId);
}
</script>

<template>
  <section class="photo-panel">
    <t-alert
      v-if="!readonly"
      theme="info"
      title="照片来源与水印"
      message="支持系统拍照和相册上传；图片上传后由服务端自动生成水印，不请求定位权限。送货单可选，不能替代材料现场照片。"
    />
    <div
      v-if="!readonly"
      class="photo-form"
    >
      <t-radio-group v-model="source">
        <t-radio value="camera">
          系统拍照
        </t-radio><t-radio value="album">
          相册上传
        </t-radio>
      </t-radio-group>
      <t-select
        v-model="category"
        :options="[{label:'材料或卸货现场',value:'material_scene'},{label:'乙方送货单（可选）',value:'delivery_note'}]"
      />
      <t-input
        v-model="note"
        placeholder="照片备注，如：免烧砖"
      />
      <t-input
        v-model="appendReason"
        placeholder="已提交后的补充照片必须填写原因"
      />
      <t-upload
        :auto-upload="false"
        :multiple="false"
        accept="image/jpeg,image/png"
        theme="file-input"
        @select-change="select"
      />
      <t-button
        :loading="busy"
        @click="submit"
      >
        上传并生成水印
      </t-button>
    </div>
    <JgImageCompressToggle
      v-if="!readonly"
      v-model="keepOriginal"
      :disabled="busy"
      :feedback="compressionFeedback"
    />
    <JgInlineFileGallery
      v-if="!readonly && pendingLocalItems.length"
      :items="pendingLocalItems"
      :busy="busy"
    />
    <JgInlineFileGallery
      v-if="photoGalleryItems.length"
      :items="photoGalleryItems"
      :busy="busy"
      preview-reason="零星采购收货照片在线预览"
      download-reason="零星采购收货照片下载"
      @remove="handleRemove"
    />
  </section>
</template>

<style scoped>
.photo-panel,.photo-form{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--jg-space-md)}
.photo-form{grid-template-columns:repeat(2,minmax(0,1fr));align-items:end}
@media(max-width:720px){.photo-form{grid-template-columns:minmax(0,1fr)}}
</style>
