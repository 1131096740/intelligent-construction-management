import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import {
  SettlementCounterpartyDocumentService,
  SettlementDocumentGovernanceDenial
} from "./settlement-counterparty-document.service";

const declaration = {
  pageOrderMatchesFrozenDocument: true,
  counterpartySignedAndDated: true,
  everyPageStamped: true,
  crossPageSealCompleted: true
};

async function landscapePdf() {
  const document = await PDFDocument.create();
  document.addPage([841.89, 595.28]);
  return Buffer.from(await document.save());
}

describe("SettlementCounterpartyDocumentService", () => {

  it("blocks submission until both current-revision documents exist", async () => {
    const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const service = new SettlementCounterpartyDocumentService({} as never);

    await expect(service.assertReadyForSubmission(tx as never, {
      id: "draft-1", projectId: "project-1", ownerUserId: "owner-1", revision: 3, status: "draft", governanceVersion: 1
    })).rejects.toThrow("请先生成并冻结当前修订版结算单");
  });

  it("persists a tagged denial in an independent audit transaction", async () => {
    const tx = {};
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new SettlementCounterpartyDocumentService(
      prisma as never,
      audit as never
    );
    const denial = new SettlementDocumentGovernanceDenial(
      "请先上传乙方完整签章扫描件",
      "settlement.submission.counterparty_document_denied"
    );

    await service.persistDenial("draft-1", "owner-1", denial);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "owner-1",
      action: "settlement.submission.counterparty_document_denied",
      businessType: "settlement_draft",
      businessId: "draft-1",
      metadata: {
        tag: "settlement.submission.counterparty_document_denied",
        reason: "请先上传乙方完整签章扫描件"
      }
    });
  });

  it.each([
    ["another uploader", { uploadedByUserId: "other" }, "只能关联本人"],
    ["inactive storage", { storageStatus: "superseded" }, "不存在、格式不正确或大小超限"],
    ["non PDF", { mimeType: "image/png" }, "不存在、格式不正确或大小超限"],
    ["oversize", { sizeBytes: 104_857_601 }, "不存在、格式不正确或大小超限"],
    ["invalid database hash", { contentSha256: "bad" }, "完整性摘要异常"]
  ])("rejects %s before any document binding", async (_label, patch, message) => {
    const buffer = await landscapePdf();
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const file = { id: "file-1", uploadedByUserId: "owner-1", storageStatus: "active", mimeType: "application/pdf", sizeBytes: buffer.length, contentSha256: sha256, ...patch };
    const service = new SettlementCounterpartyDocumentService({} as never, undefined, {
      getFileBuffer: jest.fn().mockResolvedValue({ file, buffer })
    } as never);
    const inspect = service as unknown as { inspectFile(tx: unknown, fileId: string, expectedSha: undefined, owner: string): Promise<unknown> };

    await expect(inspect.inspectFile({ $queryRaw: jest.fn().mockResolvedValue([file]) }, "file-1", undefined, "owner-1")).rejects.toThrow(message);
  });

  it("rejects changed original bytes even when FileObject metadata still carries the old hash", async () => {
    const buffer = await landscapePdf();
    const changed = Buffer.concat([buffer, Buffer.from("tampered")]);
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const file = { id: "file-1", uploadedByUserId: "owner-1", storageStatus: "active", mimeType: "application/pdf", sizeBytes: changed.length, contentSha256: sha256 };
    const service = new SettlementCounterpartyDocumentService({} as never, undefined, { getFileBuffer: jest.fn().mockResolvedValue({ file, buffer: changed }) } as never);
    const inspect = service as unknown as { inspectFile(tx: unknown, fileId: string, expectedSha: undefined, owner: string): Promise<unknown> };

    await expect(inspect.inspectFile({ $queryRaw: jest.fn().mockResolvedValue([file]) }, "file-1", undefined, "owner-1")).rejects.toThrow("原字节完整性校验失败");
  });

  it.each([
    ["stale revision", [
      { id: "f", settlementDraftId: "draft-1", purpose: "frozen_counterparty_copy", sourceRevision: 2, status: "active" }
    ], "请先生成并冻结"],
    ["snapshot token mismatch", [
      { id: "f", settlementDraftId: "draft-1", purpose: "frozen_counterparty_copy", sourceRevision: 3, status: "active", businessSnapshotToken: "a" },
      { id: "o", settlementDraftId: "draft-1", purpose: "counterparty_signed_original", sourceRevision: 3, status: "active", businessSnapshotToken: "b", pageCount: 1, declarationSnapshot: declaration }
    ], "与当前冻结版不一致"]
  ])("rejects %s at submission without consuming stale evidence", async (_label, partialRows, message) => {
    const rows = partialRows.map((row) => ({ fileId: `${row.id}-file`, contentSha256: "a".repeat(64), pageCount: 1, declarationSnapshot: null, supersedesId: null, ...row }));
    const service = new SettlementCounterpartyDocumentService({} as never);
    await expect(service.assertReadyForSubmission({ $queryRaw: jest.fn().mockResolvedValue(rows) } as never, {
      id: "draft-1", projectId: "project-1", ownerUserId: "owner-1", revision: 3, status: "draft", governanceVersion: 1
    })).rejects.toThrow(message);
  });

  it.each([
    ["cross parent or purpose", [
      { id: "a", supersedesId: "missing" }
    ], "替代关系异常"],
    ["one old document with multiple successors", [
      { id: "a", supersedesId: null }, { id: "b", supersedesId: "a" }, { id: "c", supersedesId: "a" }
    ], "多个替代件"],
    ["replacement cycle", [
      { id: "a", supersedesId: "b" }, { id: "b", supersedesId: "a" }
    ], "形成循环"]
  ])("rejects %s while rows are locked", async (_label, links, message) => {
    const base = { settlementDraftId: "draft-1", purpose: "counterparty_signed_original", fileId: "file", contentSha256: "a".repeat(64), pageCount: 1, sourceRevision: 3, businessSnapshotToken: "s", status: "superseded", declarationSnapshot: declaration };
    const tx = { $queryRaw: jest.fn().mockResolvedValue(links.map((link) => ({ ...base, ...link }))) };
    const service = new SettlementCounterpartyDocumentService({} as never);

    await expect(service.assertReadyForSubmission(tx as never, {
      id: "draft-1", projectId: "project-1", ownerUserId: "owner-1", revision: 3, status: "draft", governanceVersion: 1
    })).rejects.toThrow(message);
  });

  it("permanently removes retired counterparty signed-document link method", () => {
    expect("link" in SettlementCounterpartyDocumentService.prototype).toBe(false);
  });
});
