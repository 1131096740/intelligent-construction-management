import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import type { OfflineBackfillFileMeta } from "../../api/offline-paid-backfill.api";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/线下已付补录/新建",
    params: {} as Record<string, string>,
    query: {} as Record<string, string>,
    hash: ""
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({
    push: runtime.routerPush,
    replace: runtime.routerReplace
  }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-backfill-1", name: "财务主管", globalRoleKeys: ["finance_director"], roleKeys: ["finance_director"] }
  })
}));

import OfflinePaidBackfillCreatePage from "./OfflinePaidBackfillCreatePage.vue";

type BackfillSlot = "approval" | "payment" | "invoice" | "repayment";

interface BackfillUploaderBindings {
  approvalProofFile: Ref<OfflineBackfillFileMeta | null>;
  paymentVoucherFile: Ref<OfflineBackfillFileMeta | null>;
  invoiceFile: Ref<OfflineBackfillFileMeta | null>;
  repaymentVoucherFile: Ref<OfflineBackfillFileMeta | null>;
  uploaderItemsBySlot: Record<BackfillSlot, JgUploaderFileItem[]>;
  uploadingSlot: Ref<BackfillSlot | null>;
  handleSlotUploaderChange: (slot: BackfillSlot, items: JgUploaderFileItem[]) => void;
}

function setupBackfillPage() {
  setActiveStoreRegistry(createStoreRegistry());
  runtime.route = reactive({
    path: "/线下已付补录/新建",
    params: {},
    query: {},
    hash: ""
  });
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      OfflinePaidBackfillCreatePage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => BackfillUploaderBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("OfflinePaidBackfillCreatePage setup failed");
  return { bindings, scope };
}

describe("OfflinePaidBackfillCreatePage 4 槽位 JgFileUploader 同步、草稿恢复与删除", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("window", {
      matchMedia: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    });
  });

  it("4 个槽位均支持草稿恢复回填即时预览项、上传态追踪与一键清空删除", async () => {
    const { bindings, scope } = setupBackfillPage();

    // 1. 模拟草稿恢复后回填 4 槽附件元数据 -> 自动同步为 uploaded 态 JgUploaderFileItem（可带水印预览）
    bindings.approvalProofFile.value = {
      id: "file-approval",
      originalName: "签批单.pdf",
      mimeType: "application/pdf",
      sizeBytes: 10240
    };
    bindings.paymentVoucherFile.value = {
      id: "file-payment",
      originalName: "转账回单.png",
      mimeType: "image/png",
      sizeBytes: 20480
    };
    bindings.invoiceFile.value = {
      id: "file-invoice",
      originalName: "增值税发票.pdf",
      mimeType: "application/pdf",
      sizeBytes: 30720
    };
    bindings.repaymentVoucherFile.value = {
      id: "file-repayment",
      originalName: "退回现金收据.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 4096
    };
    await nextTick();

    expect(bindings.uploaderItemsBySlot.approval).toEqual([
      expect.objectContaining({ fileId: "file-approval", fileName: "签批单.pdf", uploadState: "uploaded" })
    ]);
    expect(bindings.uploaderItemsBySlot.payment).toEqual([
      expect.objectContaining({ fileId: "file-payment", fileName: "转账回单.png", uploadState: "uploaded" })
    ]);
    expect(bindings.uploaderItemsBySlot.invoice).toEqual([
      expect.objectContaining({ fileId: "file-invoice", fileName: "增值税发票.pdf", uploadState: "uploaded" })
    ]);
    expect(bindings.uploaderItemsBySlot.repayment).toEqual([
      expect.objectContaining({ fileId: "file-repayment", fileName: "退回现金收据.jpg", uploadState: "uploaded" })
    ]);

    // 2. 模拟点击 × 删除任意槽位（原缺失 4 处删除能力）-> 同步清空对应元数据引用
    bindings.handleSlotUploaderChange("approval", []);
    bindings.handleSlotUploaderChange("payment", []);
    bindings.handleSlotUploaderChange("invoice", []);
    bindings.handleSlotUploaderChange("repayment", []);
    await nextTick();

    expect(bindings.approvalProofFile.value).toBeNull();
    expect(bindings.paymentVoucherFile.value).toBeNull();
    expect(bindings.invoiceFile.value).toBeNull();
    expect(bindings.repaymentVoucherFile.value).toBeNull();

    // 3. 模拟上传中状态追踪（禁止在上传中提交表单或存稿）
    bindings.handleSlotUploaderChange("payment", [
      { id: "tmp-1", fileName: "新回单.png", uploadState: "uploading" }
    ]);
    expect(bindings.uploadingSlot.value).toBe("payment");
    expect(bindings.paymentVoucherFile.value).toBeNull();

    bindings.handleSlotUploaderChange("payment", [
      {
        id: "tmp-1",
        fileId: "file-payment-new",
        fileName: "新回单.png",
        mimeType: "image/png",
        sizeBytes: 8192,
        uploadState: "uploaded"
      }
    ]);
    expect(bindings.uploadingSlot.value).toBeNull();
    expect(bindings.paymentVoucherFile.value?.id).toBe("file-payment-new");

    scope.stop();
  });
});
