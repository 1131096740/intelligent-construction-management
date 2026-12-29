import { readFileSync } from "node:fs";
import { effectScope, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractDetailReadModel } from "@jiangkong/shared-domain";
import {
  CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT,
  CONTRACT_SIGNED_SCAN_ACCEPT,
  inferContractFileMimeType,
  isAllowedContractSignedScanFile,
  isContractSignedScanImageFile,
  PRIVATE_FILE_UPLOAD_MAX_BYTES,
  resolveSignedScanUploadPolicy,
  validateContractDocumentFile,
  validateContractSignedScanFile
} from "../../components/file-upload-policy.config";
import { filterAndSortHomeWorkItemRows } from "../home/home.config";
import { contractVersionStatusLabel } from "./contract-labels";
import { contractPostApprovalActionLabel, contractStatusFilterOptions } from "./contract-list.config";
import { useContractSignedArchive } from "./use-contract-signed-archive";

function readRelative(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const mocks = vi.hoisted(() => ({
  archiveSignedContractV2: vi.fn(),
  confirmContractSealV2: vi.fn(),
  fetchContractDetail: vi.fn(),
  fetchSignedContractArchiveV2Result: vi.fn(),
  uploadPrivateFile: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  CoreFlowApiError: class extends Error {
    constructor(message: string, readonly status: number, readonly code: string | null = null) {
      super(message);
    }
  },
  archiveSignedContractV2: mocks.archiveSignedContractV2,
  confirmContractSealV2: mocks.confirmContractSealV2,
  fetchContractDetail: mocks.fetchContractDetail,
  fetchSignedContractArchiveV2Result: mocks.fetchSignedContractArchiveV2Result,
  uploadPrivateFile: mocks.uploadPrivateFile
}));

describe("shared contract signed-scan file upload validation", () => {
  it("supports PDF and JPG/JPEG/PNG/WEBP with extension + empty-MIME fallback (Windows/WPS safe)", () => {
    expect(CONTRACT_SIGNED_SCAN_ACCEPT).toBe(".pdf,.jpg,.jpeg,.png,.webp");
    expect(CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT).toContain(".webp");

    expect(isAllowedContractSignedScanFile({ name: "contract.pdf", type: "application/pdf" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "contract.pdf", type: "" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "contract.PDF", type: "application/octet-stream" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "scan1.jpg", type: "image/jpeg" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "scan2.jpeg", type: "" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "scan3.png", type: "image/png" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "scan4.webp", type: "image/webp" })).toBe(true);
    expect(isAllowedContractSignedScanFile({ name: "camera-upload", type: "image/jpeg" })).toBe(true);

    expect(isAllowedContractSignedScanFile({ name: "notes.txt", type: "text/plain" })).toBe(false);
    expect(isAllowedContractSignedScanFile({ name: "fake.pdf", type: "text/plain" })).toBe(false);
    expect(isAllowedContractSignedScanFile({ name: "archive.zip", type: "application/zip" })).toBe(false);
  });

  it("validates file size bounds and infers dynamic MIME without forcing application/pdf", () => {
    expect(validateContractSignedScanFile({ name: "ok.pdf", type: "", size: 1024 })).toBeNull();
    expect(validateContractSignedScanFile({ name: "ok.webp", type: "", size: 2048 })).toBeNull();
    expect(validateContractSignedScanFile({ name: "empty.pdf", type: "application/pdf", size: 0 })).toContain("内容为空");
    expect(
      validateContractSignedScanFile({
        name: "huge.png",
        type: "image/png",
        size: PRIVATE_FILE_UPLOAD_MAX_BYTES + 1
      })
    ).toContain("不超过");
    expect(validateContractSignedScanFile({ name: "bad.exe", type: "", size: 100 })).toContain("格式不支持");
    expect(validateContractDocumentFile({ name: "bill.xlsx", type: "", size: 512 })).toBeNull();
    expect(validateContractDocumentFile({ name: "scan.webp", type: "", size: 512 })).toBeNull();

    expect(inferContractFileMimeType("scan.png")).toBe("image/png");
    expect(inferContractFileMimeType("scan.jpg")).toBe("image/jpeg");
    expect(inferContractFileMimeType("scan.webp")).toBe("image/webp");
    expect(inferContractFileMimeType("doc.pdf")).toBe("application/pdf");
    expect(inferContractFileMimeType("业主主合同原件", "")).toBeUndefined();
    expect(inferContractFileMimeType("业主主合同原件", "application/octet-stream")).toBeUndefined();
    expect(isContractSignedScanImageFile({ name: "page-1.jpg" })).toBe(true);
    expect(isContractSignedScanImageFile({ name: "contract.pdf" })).toBe(false);
  });
});

describe("unified post-approval 3-step copy and action labels", () => {
  it("aligns contract version status labels and ledger filter/action labels", () => {
    expect(contractVersionStatusLabel("approved_pending_seal")).toBe("待盖章");
    expect(contractVersionStatusLabel("seal_approved_pending_archive")).toBe("待上传双签件");
    expect(contractVersionStatusLabel("pending_archive_confirm")).toBe("待归档确认");

    expect(contractStatusFilterOptions.find((o) => o.value === "approved_pending_seal")?.label).toBe("待盖章");
    expect(contractStatusFilterOptions.find((o) => o.value === "seal_approved_pending_archive")?.label).toBe("待上传双签件");
    expect(contractStatusFilterOptions.find((o) => o.value === "pending_archive_confirm")?.label).toBe("待归档确认");

    expect(contractPostApprovalActionLabel({ status: "approved_pending_seal" })).toBe("去确认盖章");
    expect(contractPostApprovalActionLabel({ status: "seal_approved_pending_archive" })).toBe("去上传双签件");
    expect(contractPostApprovalActionLabel({ status: "pending_archive_confirm" })).toBe("去归档确认");
    expect(contractPostApprovalActionLabel({ currentNode: "待上传双签件" })).toBe("去上传双签件");
    expect(contractPostApprovalActionLabel({ status: "effective", currentNode: "已生效" })).toBe("查看详情");
  });
});

describe("useContractSignedArchive accepts PDF + images + empty MIME + array mimeTypes policy", () => {
  let unmount: (() => void) | undefined;
  const storage = new Map<string, string>();

  beforeEach(() => {
    vi.resetAllMocks();
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      }
    });
  });

  afterEach(() => {
    unmount?.();
    vi.unstubAllGlobals();
  });

  it("allows selecting empty-MIME PDFs and JPG/PNG/WEBP images under updated signedFilePolicy", async () => {
    const detail = {
      contractId: "c-1",
      contractVersionId: "11111111-1111-4111-8111-111111111111",
      historyReadOnly: false,
      v2Lifecycle: {
        status: "ready",
        protocolVersion: 2,
        source: "generated_approval",
        scope: "inside_original",
        state: "pending_archive",
        webWriteReleased: true,
        actorUserId: "director-1",
        contractVersionId: "11111111-1111-4111-8111-111111111111",
        approvalInstanceId: "22222222-2222-4222-8222-222222222222",
        sealTaskId: "33333333-3333-4333-8333-333333333333",
        documentContentRevision: 1,
        documentContentFingerprint: "b".repeat(64),
        approvalSource: { status: "references_ready" },
        sealAction: { key: "confirm_seal_v2", eligible: false, enabled: false, reason: "" },
        sealOutcome: { status: "completed", completedAt: "2026-12-28T00:00:00Z", completedByUserId: "seal-1" },
        archiveAction: { key: "archive_signed_v2", eligible: true, enabled: true, reason: "" },
        signedFilePolicy: {
          mimeTypes: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
          minCount: 1,
          maxCount: 20,
          ordered: true
        }
      }
    } as unknown as ContractDetailReadModel;

    const scope = effectScope();
    unmount = () => scope.stop();
    const state = scope.run(() =>
      useContractSignedArchive({
        detail: ref(detail),
        actor: ref("director-1"),
        routeContractId: ref("c-1"),
        externalBusy: ref(false),
        refresh: vi.fn()
      })
    )!;

    expect(state.canSelectFiles.value).toBe(true);
    const makeFile = (name: string, type: string, content: string) => {
      const bytes = new TextEncoder().encode(content);
      return {
        name,
        type,
        size: bytes.byteLength,
        arrayBuffer: async () => bytes.buffer
      } as unknown as File;
    };

    await state.selectFiles([
      makeFile("signed.pdf", "", "%PDF-1.7-wps"),
      makeFile("page-1.jpg", "image/jpeg", "jpg-bytes"),
      makeFile("page-2.png", "", "png-bytes"),
      makeFile("page-3.webp", "image/webp", "webp-bytes")
    ]);
    expect(state.files.value.map((f) => f.name)).toEqual([
      "signed.pdf",
      "page-1.jpg",
      "page-2.png",
      "page-3.webp"
    ]);
    expect(state.canArchive.value).toBe(true);
    expect(state.message.value).toBe("");
  });
});

describe("contract post-approval UI layout, unified single flowchart, and audited bug fixes", () => {
  it("resolveSignedScanUploadPolicy enforces PDF-only policy when backend signedFilePolicy omits images", () => {
    const pdfOnly = resolveSignedScanUploadPolicy({ mimeType: "application/pdf" });
    expect(pdfOnly.allowsImages).toBe(false);
    expect(pdfOnly.accept).toBe(".pdf");
    expect(validateContractSignedScanFile({ name: "scan.png", type: "image/png", size: 1024 }, { allowsImages: false })).toContain("仅支持 PDF");
    expect(validateContractSignedScanFile({ name: "scan.pdf", type: "", size: 1024 }, { allowsImages: false })).toBeNull();

    const withImages = resolveSignedScanUploadPolicy({
      mimeType: "application/pdf",
      mimeTypes: ["application/pdf", "image/jpeg", "image/png", "image/webp"]
    });
    expect(withImages.allowsImages).toBe(true);
    expect(withImages.accept).toBe(CONTRACT_SIGNED_SCAN_ACCEPT);
  });

  it("P1-3: Home '待上传双签件' quick filter matches overdue signed upload rows", () => {
    const rows = filterAndSortHomeWorkItemRows(
      [
        {
          id: "contract-v2-archive:v1",
          queueId: "pending",
          actionGroup: "supplement",
          actionHref: "/合同管理/c1",
          actionLabel: "去上传双签件",
          businessTypeLabel: "合同待传双签件",
          title: "演示合同",
          projectName: "演示项目",
          statusLabel: "超时",
          statusTone: "danger",
          isSignedUpload: true,
          nextAction: "上传双方签章原件",
          amountText: "¥100.00",
          amountCents: "10000",
          updatedAt: "2026-12-28T00:00:00Z",
          dueAt: "2026-12-27T00:00:00Z"
        },
        {
          id: "approval:a1",
          queueId: "pending",
          actionGroup: "approval",
          actionHref: "/审批中心",
          actionLabel: "去审批",
          businessTypeLabel: "合同审批",
          title: "普通审批",
          projectName: "演示项目",
          statusLabel: "超时",
          statusTone: "danger",
          isSignedUpload: false,
          nextAction: "审批",
          amountText: "¥200.00",
          amountCents: "20000",
          updatedAt: "2026-12-28T00:00:00Z",
          dueAt: "2026-12-27T00:00:00Z"
        }
      ] as unknown as Parameters<typeof filterAndSortHomeWorkItemRows>[0],
      { group: "", project: "", businessType: "", status: "待上传双签件", keyword: "", sort: "default" },
      "pending"
    );
    expect(rows.map((r) => r.id)).toEqual(["contract-v2-archive:v1"]);
  });

  it("ContractDetailPage keeps primary CTA without sticky collapsible header, unified single ApprovalProgressPanel, top lock/return alerts, and evidence tab V2 sections", () => {
    const page = readRelative("./ContractDetailPage.vue");
    expect(page).toContain("<JgDetailHeader");
    expect(page).not.toMatch(/<JgDetailHeader[^>]*\bcollapsible\b/u);
    expect(page).toContain(':post-approval-business-type="contractPostApprovalBusinessType"');
    expect(page).toContain(':post-approval-preset="contractPostApprovalPreset"');
    expect(page).not.toMatch(/[^-]business-type="contract_post_approval"/);
    expect(page).toContain("v2HeaderPrimaryAction");
    expect(page).toContain("directV2SectionRef.value?.openSealDialog()");
    expect(page).toContain("directV2SectionRef.value?.openArchiveModal()");
    expect(page).toContain("dualV2SectionRef.value?.openUploadModal()");
    expect(page).toContain("dualV2SectionRef.value?.openDirectorReviewModal()");
    expect(page).toContain("待本项目合同员上传双方签章原件，请将双签扫描件交由项目合同员上传");
    expect(page).toContain("v2LifecycleLocked");
    expect(page).toContain("v2LastReturnedArchiveReview");
    expect(page).toContain(':downloading-file-id="downloadingV2PendingFileId"');
    expect(page).toContain('@attention-required="onV2AttentionRequired"');

    // V2 sections must sit inside evidence tab (after JgDetailTabs), not above tabs
    const tabsIndex = page.indexOf("<JgDetailTabs");
    const directIndex = page.indexOf("<ContractSignedArchiveSection");
    const dualIndex = page.indexOf("<ContractSignedArchiveDualReviewSection");
    expect(tabsIndex).toBeGreaterThan(-1);
    expect(directIndex).toBeGreaterThan(tabsIndex);
    expect(dualIndex).toBeGreaterThan(tabsIndex);
  });

  it("ContractSignedArchiveSection awaits confirm before closing and DualReviewSection seeds from props with inline preview and no duplicate fetch", () => {
    const direct = readRelative("./ContractSignedArchiveSection.vue");
    expect(direct).toContain("context?.state === 'pending_seal' && !canSeal && !sealIntent");
    expect(direct).toContain(':accept="signedScanPolicy.accept"');
    expect(direct).toContain("const completed = await confirmSeal();");
    expect(direct).toContain("const completed = await confirmArchive();");
    expect(direct).toContain('emit("attention-required"');
    expect(direct).toContain("defineExpose");

    const dual = readRelative("./ContractSignedArchiveDualReviewSection.vue");
    expect(dual).toContain("applyLifecycleFromReadModel(nextLifecycle)");
    expect(dual).toContain("if (!nextLifecycle && contractId && versionId)");
    expect(dual).toContain("loadError");
    expect(dual).toContain("重试加载");
    expect(dual).toContain(':accept="signedScanPolicy.accept"');
    expect(dual).toContain("validateContractSignedScanFile");
    expect(dual).toContain("<JgInlineFileGallery");
    expect(dual).not.toContain('business-type="contract_archive"');
  });

  it("ExternalContractDetailPage uses unified single flowchart, prioritizes confirm_archive in pending_archive_confirm, and guards route switch/uploads", () => {
    const page = readRelative("./ExternalContractDetailPage.vue");
    expect(page).not.toContain("<t-steps");
    expect(page).toContain(':primary-action-label="headerPrimaryActionLabel"');
    expect(page).toContain('row.status === "pending_archive_confirm" && row.availableActions.includes("confirm_archive")');
    expect(page).toContain("signedArchiveModalVisible");
    expect(page).toContain("moveSignedUploadedFile");
    expect(page).toContain("postApprovalViewerGuidance");
    expect(page).toContain('post-approval-business-type="external_contract_post_approval"');
    expect(page).not.toMatch(/[^-]business-type="external_contract_post_approval"/);
    expect(page).not.toContain('business-type="external_contract_seal"');
    expect(page).not.toContain('business-type="external_contract_archive"');
    expect(page).toContain("MAX_SIGNED_ARCHIVE_FILES = 20");
    expect(page).toContain("closeSealDialog");
    expect(page).toContain("closeArchiveConfirmDialog");
    expect(page).toContain('v-if="!detail || !isCompact"');
  });

  it("SignedContractRecordPage, OwnerContractPanel (P0-1 preview fallback), SignedContractChanges, and Workbench align upload, progress, and copy", () => {
    const signedRecord = readRelative("./SignedContractRecordPage.vue");
    expect(signedRecord).not.toContain("signed-record-header--sticky");
    expect(signedRecord).not.toContain("position: sticky");
    expect(signedRecord).toContain("owner_contract_supplement");
    expect(signedRecord).toContain("@select-progress=\"handleSelectProgress\"");
    expect(signedRecord).toContain("activeCreateCapability");
    expect(signedRecord).toContain("progressRefreshSeq");

    const ownerPanel = readRelative("../projects/components/OwnerContractPanel.vue");
    expect(ownerPanel).toContain("CONTRACT_SIGNED_SCAN_ACCEPT");
    expect(ownerPanel).toContain("validateContractSignedScanFile");
    expect(ownerPanel).toContain("inferContractFileMimeType");
    expect(ownerPanel).toContain('inferContractFileMimeType(resolvedName, meta?.mimeType || initialMeta?.fileMimeType) ??');
    expect(ownerPanel).toContain('"application/pdf"');
    expect(ownerPanel).not.toContain("-业主主合同原件.pdf");

    const signedChanges = readRelative("./SignedContractChanges.vue");
    expect(signedChanges).toContain("CONTRACT_SIGNED_SCAN_ACCEPT");
    expect(signedChanges).toContain("validateContractSignedScanFile");
    expect(signedChanges).toContain("inferContractFileMimeType");
    expect(signedChanges).toContain("props.openRequested && data.canReview");

    const workbench = readRelative("./ContractWorkbenchPage.vue");
    expect(workbench).toContain("核对并提交审批");
    expect(workbench).not.toContain("回传盖章件并审批");

    const step3 = readRelative("./workbench/SimpleContractStep3Submit.vue");
    expect(step3).toContain("审前乙方单方盖章扫描件");

    const gallery = readRelative("../../components/JgInlineFileGallery.vue");
    expect(gallery).toContain('function retryItemPreview(entry: ClassifiedItem) {\n  actionError.value = "";');
  });

  it("ContractListPage and ContractWorkbenchClassificationHub decouple inside lifecycle rows, parse amountCents, and handle historical takeover routes", () => {
    const listPage = readRelative("./ContractListPage.vue");
    expect(listPage).not.toContain("只展示已归档生效或保留的正式合同记录");
    expect(listPage).toContain("applyContractStatusPreset('approved_pending_seal')");
    expect(listPage).toContain("applyContractStatusPreset('seal_approved_pending_archive')");
    expect(listPage).toContain("applyContractStatusPreset('pending_archive_confirm')");
    expect(listPage).toContain("contractPostApprovalActionLabel(row)");
    expect(listPage).toContain(':inside-lifecycle-rows="hubInsideLifecycleRows"');

    const hub = readRelative("./components/ContractWorkbenchClassificationHub.vue");
    expect(hub).toContain("HUB_POST_APPROVAL_QUICK_LABELS");
    expect(hub).toContain("<JgMobileRecordCard");
    expect(hub).toContain("historicalTakeoverRouteForContractLedgerRow");
    expect(hub).toContain("parseRawAmountCents");
    expect(hub).toContain("去确认盖章");
    expect(hub).toContain("去上传双签件");
    expect(hub).toContain("去归档确认");
  });
});
