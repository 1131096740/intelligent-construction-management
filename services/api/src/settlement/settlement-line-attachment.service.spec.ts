import { SettlementLineAttachmentService } from "./settlement-line-attachment.service";

describe("SettlementLineAttachmentService", () => {
  function context() {
    const audit = { record: jest.fn() };
    const draft = {
      id: "draft-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "version-1",
      code: "JS-DRAFT-001",
      processId: null,
      ownerUserId: "owner-1",
      status: "draft",
      revision: 3,
      submittedSettlementId: null,
      submittedAt: null,
      abandonReason: null
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "draft-1" }]),
      settlementDraftLine: {
        findFirst: jest.fn().mockResolvedValue({ id: "draft-line-1", lineKey: "visa:visa-1" }),
        findMany: jest.fn()
      },
      fileObject: { findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "owner-1", storageStatus: "active" }) },
      settlementLineAttachment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "attachment-1" }),
        createMany: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn()
      },
      settlementDraft: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue(draft)
      },
      contractSettlementProcess: { findMany: jest.fn().mockResolvedValue([]) },
      settlementSignedDocument: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLine: { findMany: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)), settlementDraft: tx.settlementDraft };
    return { tx, audit, service: new SettlementLineAttachmentService(prisma as never, audit as never) };
  }

  it("copies active draft attachment facts to matching formal line keys without moving the source file", async () => {
    const { tx, audit, service } = context();
    tx.settlementDraftLine.findMany.mockResolvedValue([{ id: "draft-line-1", lineKey: "visa:visa-1" }]);
    tx.settlementLine.findMany.mockResolvedValue([{ id: "settlement-line-1", lineKey: "visa:visa-1" }]);
    tx.settlementLineAttachment.findMany
      .mockResolvedValueOnce([{ fileId: "file-1", purpose: "现场签证单", uploadedByUserId: "owner-1", settlementDraftLineId: "draft-line-1" }])
      .mockResolvedValueOnce([{ id: "formal-attachment-1", settlementLineId: "settlement-line-1", fileId: "file-1", purpose: "现场签证单" }]);

    await expect(service.copyActiveDraftAttachmentsToSettlement(tx as never, "draft-1", "settlement-1", "owner-1"))
      .resolves.toEqual([expect.objectContaining({ id: "formal-attachment-1", purpose: "现场签证单" })]);

    expect(tx.settlementLineAttachment.createMany).toHaveBeenCalledWith({
      data: [{ settlementLineId: "settlement-line-1", fileId: "file-1", purpose: "现场签证单", uploadedByUserId: "owner-1" }]
    });
    expect(tx.settlementLineAttachment.findMany).toHaveBeenNthCalledWith(2, {
      where: { settlementLineId: { in: ["settlement-line-1"] }, status: "active" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "settlement.line_attachment.copy_to_settlement" }));
  });

  it("permanently removes retired draft line-attachment write methods", () => {
    expect("attachToDraftLine" in SettlementLineAttachmentService.prototype).toBe(false);
    expect("invalidateDraftAttachment" in SettlementLineAttachmentService.prototype).toBe(false);
  });
});
