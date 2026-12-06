import { effectScope, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractDetailReadModel } from "@jiangkong/shared-domain";
import { useContractSignedArchive } from "./use-contract-signed-archive";

const mocks = vi.hoisted(() => ({
  archiveSignedContractV2: vi.fn(),
  confirmContractSealV2: vi.fn(),
  fetchContractDetail: vi.fn(),
  fetchSignedContractArchiveV2Result: vi.fn(),
  uploadPrivateFile: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => {
  class CoreFlowApiError extends Error {
    constructor(message: string, readonly status: number, readonly code: string | null = null) {
      super(message);
    }
  }
  return {
    CoreFlowApiError,
    archiveSignedContractV2: mocks.archiveSignedContractV2,
    confirmContractSealV2: mocks.confirmContractSealV2,
    fetchContractDetail: mocks.fetchContractDetail,
    fetchSignedContractArchiveV2Result: mocks.fetchSignedContractArchiveV2Result,
    uploadPrivateFile: mocks.uploadPrivateFile
  };
});

import { CoreFlowApiError } from "../../api/core-flow-read.api";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const APPROVAL_ID = "22222222-2222-4222-8222-222222222222";
const SEAL_ID = "33333333-3333-4333-8333-333333333333";
const FILE_ID = "44444444-4444-4444-8444-444444444444";
const FINGERPRINT = "a".repeat(64);
const ACTOR = "user-1";

function buildDetail(): ContractDetailReadModel {
  return {
    contractId: "c1",
    contractVersionId: VERSION_ID,
    historyReadOnly: false,
    v2Lifecycle: {
      status: "ready",
      protocolVersion: 2,
      source: "generated_approval",
      scope: "inside_original",
      state: "pending_archive",
      webWriteReleased: true,
      actorUserId: ACTOR,
      contractVersionId: VERSION_ID,
      approvalInstanceId: APPROVAL_ID,
      sealTaskId: SEAL_ID,
      documentContentRevision: 2,
      documentContentFingerprint: FINGERPRINT,
      approvalSource: { status: "references_ready" },
      sealAction: { key: "confirm_seal_v2", eligible: false, enabled: false, reason: "" },
      sealOutcome: { status: "completed", completedAt: "2026-12-06T00:00:00Z", completedByUserId: ACTOR },
      archiveAction: { key: "archive_signed_v2", eligible: true, enabled: true, reason: "" },
      signedFilePolicy: { mimeType: "application/pdf", minCount: 1, maxCount: 20, ordered: true }
    }
  } as unknown as ContractDetailReadModel;
}

let unmount: (() => void) | undefined;
const storage = new Map<string, string>();

beforeEach(() => {
  vi.resetAllMocks();
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); }
  });
});

afterEach(() => {
  unmount?.();
  vi.unstubAllGlobals();
});

describe("useContractSignedArchive error recovery (P1-9)", () => {
  it("surfaces 400/409 server error when unpersisted and allows clearing archiveIntent and localStorage", async () => {
    const detail = buildDetail();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValue({ id: FILE_ID });
    mocks.archiveSignedContractV2.mockRejectedValueOnce(new CoreFlowApiError("签章文件页数校验不通过，请重新上传完整合同扫描件", 400, null));
    mocks.fetchSignedContractArchiveV2Result.mockResolvedValue({ status: "unknown" });

    const scope = effectScope();
    unmount = () => scope.stop();
    const state = scope.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const pdfFile = {
      name: "signed.pdf",
      type: "application/pdf",
      size: pdfBytes.byteLength,
      arrayBuffer: async () => pdfBytes.buffer
    } as unknown as File;
    await state.selectFiles([pdfFile]);
    expect(state.canArchive.value).toBe(true);

    await state.confirmArchive();

    expect(state.message.value).toBe("签章文件页数校验不通过，请重新上传完整合同扫描件");
    expect(state.archiveIntent.value).not.toBeNull();
    expect(state.canClearArchiveIntent.value).toBe(true);
    expect(storage.size).toBe(1);

    await state.clearArchiveIntent();

    expect(state.archiveIntent.value).toBeNull();
    expect(state.canClearArchiveIntent.value).toBe(false);
    expect(state.canSelectFiles.value).toBe(true);
    expect(storage.size).toBe(0);
    expect(state.files.value).toEqual([]);
  });

  it("retains idempotency lock and forbids clearing when archive request fails with 500/network uncertainty", async () => {
    const detail = buildDetail();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValue({ id: FILE_ID });
    mocks.archiveSignedContractV2.mockRejectedValueOnce(new CoreFlowApiError("服务暂时不可用", 503, null));
    mocks.fetchSignedContractArchiveV2Result.mockResolvedValue({ status: "unknown" });

    const scope = effectScope();
    unmount = () => scope.stop();
    const state = scope.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const pdfFile = {
      name: "signed.pdf",
      type: "application/pdf",
      size: pdfBytes.byteLength,
      arrayBuffer: async () => pdfBytes.buffer
    } as unknown as File;
    await state.selectFiles([pdfFile]);
    await state.confirmArchive();

    expect(state.archiveIntent.value).not.toBeNull();
    expect(state.canClearArchiveIntent.value).toBe(false);
    expect(storage.size).toBe(1);
    expect(state.message.value).toContain("归档结果待核对");
  });
});
