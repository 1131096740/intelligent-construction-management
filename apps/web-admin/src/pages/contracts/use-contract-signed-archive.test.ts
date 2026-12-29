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

  it("persists resettable flag across page reload after 400 error so UI is not permanently deadlocked", async () => {
    const detail = buildDetail();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValue({ id: FILE_ID });
    mocks.archiveSignedContractV2.mockRejectedValueOnce(new CoreFlowApiError("签章文件校验失败，请重新上传", 400, null));
    mocks.fetchSignedContractArchiveV2Result.mockResolvedValue({ status: "unknown" });

    const scope1 = effectScope();
    unmount = () => scope1.stop();
    const state1 = scope1.run(() => useContractSignedArchive({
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
    await state1.selectFiles([pdfFile]);
    await state1.confirmArchive();

    expect(state1.canClearArchiveIntent.value).toBe(true);
    expect(storage.size).toBe(1);
    const storedBeforeReload = JSON.parse([...storage.values()][0]) as { resettable?: boolean };
    expect(storedBeforeReload.resettable).toBe(true);

    // Simulate page reload: stop previous scope and mount a fresh composable instance
    scope1.stop();
    const scope2 = effectScope();
    unmount = () => scope2.stop();
    const state2 = scope2.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    await vi.waitFor(() => {
      expect(state2.archiveIntent.value).not.toBeNull();
      expect(state2.canClearArchiveIntent.value).toBe(true);
    });
    expect(state2.locked.value).toBe(true);
    expect(state2.files.value).toHaveLength(1);

    await state2.clearArchiveIntent();

    expect(state2.archiveIntent.value).toBeNull();
    expect(state2.canClearArchiveIntent.value).toBe(false);
    expect(state2.locked.value).toBe(false);
    expect(state2.canSelectFiles.value).toBe(true);
    expect(storage.size).toBe(0);
  });

  it("persists resettable across reload after 409 error and clears it when retry hits 503 uncertainty or succeeds", async () => {
    const detail = buildDetail();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValue({ id: FILE_ID });
    mocks.archiveSignedContractV2
      .mockRejectedValueOnce(new CoreFlowApiError("版本校验冲突，请核对后重传", 409, null))
      .mockRejectedValueOnce(new CoreFlowApiError("服务暂时不可用", 503, null));
    mocks.fetchSignedContractArchiveV2Result.mockResolvedValue({ status: "unknown" });

    const scope1 = effectScope();
    unmount = () => scope1.stop();
    const state1 = scope1.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const pdfFile = {
      name: "signed-conflict.pdf",
      type: "application/pdf",
      size: pdfBytes.byteLength,
      arrayBuffer: async () => pdfBytes.buffer
    } as unknown as File;
    await state1.selectFiles([pdfFile]);
    await state1.confirmArchive();
    expect(state1.canClearArchiveIntent.value).toBe(true);

    // Reload #1: resettable survives reload
    scope1.stop();
    const scope2 = effectScope();
    unmount = () => scope2.stop();
    const state2 = scope2.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    await vi.waitFor(() => {
      expect(state2.canClearArchiveIntent.value).toBe(true);
    });

    // Retry via continueArchive -> hits 503 -> resettable must be cleared in RAM and localStorage
    await state2.continueArchive();
    expect(state2.canClearArchiveIntent.value).toBe(false);
    const storedAfterRetry = JSON.parse([...storage.values()][0]) as { resettable?: boolean };
    expect(storedAfterRetry.resettable).toBeUndefined();

    // Reload #2: remains locked without resettable because latest retry had uncertain 503 outcome
    scope2.stop();
    const scope3 = effectScope();
    unmount = () => scope3.stop();
    const state3 = scope3.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    await vi.waitFor(() => {
      expect(state3.archiveIntent.value).not.toBeNull();
      expect(state3.canContinueArchive.value).toBe(true);
    });
    expect(state3.canClearArchiveIntent.value).toBe(false);
  });

  it("hydrates legacy localStorage archiveIntent JSON without resettable field cleanly", async () => {
    const detail = buildDetail();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValue({ id: FILE_ID });
    mocks.archiveSignedContractV2.mockRejectedValueOnce(new CoreFlowApiError("服务暂时不可用", 503, null));
    mocks.fetchSignedContractArchiveV2Result.mockResolvedValue({ status: "unknown" });

    // Create a valid stored record and verify it has no resettable key (legacy shape)
    const scope1 = effectScope();
    unmount = () => scope1.stop();
    const state1 = scope1.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const pdfFile = {
      name: "legacy.pdf",
      type: "application/pdf",
      size: pdfBytes.byteLength,
      arrayBuffer: async () => pdfBytes.buffer
    } as unknown as File;
    await state1.selectFiles([pdfFile]);
    await state1.confirmArchive();

    const storedKey = [...storage.keys()][0];
    const parsed = JSON.parse(storage.get(storedKey)!) as Record<string, unknown>;
    delete parsed.resettable;
    storage.set(storedKey, JSON.stringify(parsed));

    scope1.stop();
    const scope2 = effectScope();
    unmount = () => scope2.stop();
    const state2 = scope2.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh: vi.fn()
    }))!;

    await vi.waitFor(() => {
      expect(state2.archiveIntent.value).not.toBeNull();
      expect(state2.canContinueArchive.value).toBe(true);
    });
    expect(state2.canClearArchiveIntent.value).toBe(false);
    expect(state2.message.value).toContain("归档结果待核对");
  });

  it("clears persisted resettable intent cleanly when continueArchive succeeds after reload", async () => {
    const detail = buildDetail();
    const refresh = vi.fn();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValue({ id: FILE_ID });
    mocks.archiveSignedContractV2
      .mockRejectedValueOnce(new CoreFlowApiError("签章文件暂未通过校验", 400, null))
      .mockResolvedValueOnce({});
    mocks.fetchSignedContractArchiveV2Result
      .mockResolvedValueOnce({ status: "unknown" })
      .mockResolvedValueOnce({ status: "unknown" });

    const scope1 = effectScope();
    unmount = () => scope1.stop();
    const state1 = scope1.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh
    }))!;

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const pdfFile = {
      name: "signed-retry-ok.pdf",
      type: "application/pdf",
      size: pdfBytes.byteLength,
      arrayBuffer: async () => pdfBytes.buffer
    } as unknown as File;
    await state1.selectFiles([pdfFile]);
    await state1.confirmArchive();

    expect(state1.canClearArchiveIntent.value).toBe(true);
    const savedIntent = state1.archiveIntent.value!;

    // Reload and succeed via continueArchive
    scope1.stop();
    mocks.fetchSignedContractArchiveV2Result.mockResolvedValueOnce({
      status: "archived",
      requestSha256: savedIntent.requestSha256,
      intent: savedIntent.body,
      result: {
        archiveId: "55555555-5555-4555-8555-555555555555",
        contractVersionId: VERSION_ID,
        status: "effective",
        fileIds: [FILE_ID]
      }
    });

    const scope2 = effectScope();
    unmount = () => scope2.stop();
    const state2 = scope2.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh
    }))!;

    await vi.waitFor(() => {
      expect(state2.canClearArchiveIntent.value).toBe(true);
      expect(state2.canContinueArchive.value).toBe(true);
    });

    await state2.continueArchive();

    expect(state2.archiveIntent.value).toBeNull();
    expect(state2.canClearArchiveIntent.value).toBe(false);
    expect(state2.files.value).toEqual([]);
    expect(storage.size).toBe(0);
    expect(refresh).toHaveBeenCalledWith({ actor: ACTOR, versionId: VERSION_ID, kind: "archive" });
  });

  it("supports immediate scan upload via uploadScanFile + syncUploadedFiles without re-uploading during confirmArchive", async () => {
    const detail = buildDetail();
    const refresh = vi.fn();
    mocks.fetchContractDetail.mockResolvedValue(detail);
    mocks.uploadPrivateFile.mockResolvedValueOnce({ id: FILE_ID });
    mocks.archiveSignedContractV2.mockResolvedValueOnce({});
    mocks.fetchSignedContractArchiveV2Result.mockImplementationOnce(async (_versionId, idempotencyKey) => {
      const saved = JSON.parse([...storage.values()][0]) as {
        requestSha256: string;
        body: { idempotencyKey: string; fileIds: string[] };
      };
      expect(idempotencyKey).toBe(saved.body.idempotencyKey);
      return {
        status: "archived",
        requestSha256: saved.requestSha256,
        intent: saved.body,
        result: {
          archiveId: "55555555-5555-4555-8555-555555555555",
          contractVersionId: VERSION_ID,
          status: "effective",
          fileIds: [FILE_ID]
        }
      };
    });

    const scope = effectScope();
    unmount = () => scope.stop();
    const state = scope.run(() => useContractSignedArchive({
      detail: ref(detail),
      actor: ref(ACTOR),
      routeContractId: ref("c1"),
      externalBusy: ref(false),
      refresh
    }))!;

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    const pdfFile = {
      name: "signed-immediate.pdf",
      type: "application/pdf",
      size: pdfBytes.byteLength,
      arrayBuffer: async () => pdfBytes.buffer
    } as unknown as File;

    const uploaded = await state.uploadScanFile(pdfFile, { idempotencyKey: "k-immediate-1" });
    expect(uploaded.fileId).toBe(FILE_ID);
    expect(mocks.uploadPrivateFile).toHaveBeenCalledTimes(1);

    state.syncUploadedFiles([{ localId: "u-1", name: uploaded.fileName, file: pdfFile, fileId: uploaded.fileId }]);
    expect(state.canArchive.value).toBe(true);

    // Reject duplicate same-name + same-content file
    await expect(state.uploadScanFile(pdfFile, { idempotencyKey: "k-immediate-2" })).rejects.toThrow("请勿重复选择");

    // confirmArchive must reuse uploaded fileId without calling uploadPrivateFile again
    await expect(state.confirmArchive()).resolves.toBe(true);
    expect(mocks.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(mocks.archiveSignedContractV2).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ actor: ACTOR, versionId: VERSION_ID, kind: "archive" });
  });
});
