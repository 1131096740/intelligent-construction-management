import { ConflictException } from "@nestjs/common";
import {
  PristineDraftDeletionService,
  threeCalendarMonthsAfter
} from "./pristine-draft-deletion.service";
import * as bindingLock from "../file/file-business-binding";
import * as bindingManifest from "../file/file-binding-manifest";
import * as reviewRetention from "../file/contract-review-file-retention";

describe("threeCalendarMonthsAfter", () => {
  it("clamps month-end dates instead of overflowing into a fourth month", () => {
    expect(threeCalendarMonthsAfter(new Date("2026-01-31T12:34:56.000Z"))).toEqual(
      new Date("2026-04-30T12:34:56.000Z")
    );
    expect(threeCalendarMonthsAfter(new Date("2026-11-30T12:34:56.000Z"))).toEqual(
      new Date("2027-02-28T12:34:56.000Z")
    );
  });

  it("uses the China calendar date even when it differs from UTC", () => {
    expect(threeCalendarMonthsAfter(new Date("2026-01-30T16:30:00.000Z"))).toEqual(
      new Date("2026-04-29T16:30:00.000Z")
    );
    expect(threeCalendarMonthsAfter(new Date("2026-02-28T16:00:00.000Z"))).toEqual(
      new Date("2026-05-31T16:00:00.000Z")
    );
  });
});

describe("PristineDraftDeletionService (P1-10)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeDraftTx(status = "draft") {
    const version = {
      id: "v1",
      contractId: "c1",
      projectId: "p1",
      name: "测试草稿",
      code: "HT-2026-001",
      ownerUserId: "u1",
      changeType: "original",
      status,
      draftRevision: 1,
      firstSubmittedAt: null,
      effectiveAt: null,
      baseVersionId: null,
      supersedesVersionId: null,
      copiedFromContractVersionId: null,
      draftData: {}
    };
    const tx: Record<string, unknown> = {
      $queryRaw: jest.fn(async () => [{ ...version }]),
      contractPristineDraftDeletionReceipt: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 }))
      },
      contractVersion: {
        updateMany: jest.fn(async ({ data }) => {
          if (data.status) version.status = data.status;
          return { count: 1 };
        }),
        deleteMany: jest.fn(async () => ({ count: 1 })),
        count: jest.fn(async () => 0),
        findFirst: jest.fn(async () => null)
      },
      contract: { deleteMany: jest.fn(async () => ({ count: 1 })) },
      contractDraftEditLease: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractDraftSubmissionRequest: { findFirst: jest.fn(async () => null), deleteMany: jest.fn(async () => ({ count: 0 })) },
      approvalInstance: { findFirst: jest.fn(async () => null) },
      contractSettlementProcess: { findFirst: jest.fn(async () => null) },
      contractTakeover: { findFirst: jest.fn(async () => null) },
      contractArchiveFile: { findFirst: jest.fn(async () => null), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractFormalFile: { findFirst: jest.fn(async () => null), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractAuthorization: { findFirst: jest.fn(async () => null), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractSealTask: { findFirst: jest.fn(async () => null), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractBillRowTransition: { findFirst: jest.fn(async () => null) },
      settlementDraft: { findFirst: jest.fn(async () => null) },
      settlement: { findFirst: jest.fn(async () => null) },
      settlementImport: { findFirst: jest.fn(async () => null) },
      paymentRequest: { findFirst: jest.fn(async () => null) },
      contractBill: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
      paymentTermsVersion: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractNegotiationRound: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractOfflineRevision: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractDocumentComparison: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractDocumentDifference: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractGeneratedDocument: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractDraftAttachment: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractVersionAuthorizationLink: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractPartySnapshot: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractDraftCheckpoint: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractTaxFactRevision: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractDraftSaveRequest: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractBillRowCarryForward: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractBillImport: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractBillRow: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractBillRowLineage: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      paymentTermsStage: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      auditLog: { deleteMany: jest.fn(async () => ({ count: 0 })) },
      contractNumberTombstone: { createMany: jest.fn(async () => ({ count: 1 })) },
      fileObject: { deleteMany: jest.fn(async () => ({ count: 1 })) }
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(async (run: (client: unknown) => Promise<unknown>) => run(tx))
    };
    const fileCleanup = { deleteExactObjects: jest.fn(async () => undefined) };
    const storage = {};
    const service = new PristineDraftDeletionService(prisma as never, fileCleanup as never, storage as never);
    return { service, tx, version, fileCleanup };
  }

  it("rejects before transitioning status to deleting when review retention cohort is blocked", async () => {
    const { service, tx, version, fileCleanup } = makeDraftTx();
    jest.spyOn(bindingLock, "acquireFileBusinessBindingTransactionLock").mockResolvedValue(undefined);
    jest.spyOn(bindingManifest, "buildContractFileBindingManifest").mockResolvedValue({
      mode: "preview_only",
      executionAllowed: false,
      generatedAt: new Date().toISOString(),
      target: { contractVersionIds: ["v1"] },
      rows: [{
        fileId: "f1",
        bucket: "bucket",
        objectKey: "contracts/v1/body.pdf",
        storageStatus: "active",
        businessBindings: [],
        bindingType: "exclusive"
      }],
      summary: { exclusiveCount: 1, sharedCount: 0, blockedCount: 0, totalObjectCount: 1 }
    });
    jest.spyOn(reviewRetention, "reviewReferenceCatalog").mockResolvedValue("ready");
    jest.spyOn(reviewRetention, "lockContractReviewCleanupCohort").mockResolvedValue(null);

    await expect(service.deletePristineDraft("v1", "u1", { expectedRevision: 1 })).rejects.toBeInstanceOf(ConflictException);
    expect(version.status).toBe("draft");
    expect((tx.contractVersion as { updateMany: jest.Mock }).updateMany).not.toHaveBeenCalled();
    expect(fileCleanup.deleteExactObjects).not.toHaveBeenCalled();
  });

  it("purges exclusive attachments cleanly when reviewReferenceCatalog is ready and unreferenced", async () => {
    const { service, fileCleanup } = makeDraftTx();
    jest.spyOn(bindingLock, "acquireFileBusinessBindingTransactionLock").mockResolvedValue(undefined);
    jest.spyOn(bindingManifest, "buildContractFileBindingManifest").mockResolvedValue({
      mode: "preview_only",
      executionAllowed: false,
      generatedAt: new Date().toISOString(),
      target: { contractVersionIds: ["v1"] },
      rows: [{
        fileId: "f1",
        bucket: "bucket",
        objectKey: "contracts/v1/body.pdf",
        storageStatus: "active",
        businessBindings: [],
        bindingType: "exclusive"
      }],
      summary: { exclusiveCount: 1, sharedCount: 0, blockedCount: 0, totalObjectCount: 1 }
    });
    jest.spyOn(reviewRetention, "reviewReferenceCatalog").mockResolvedValue("ready");
    jest.spyOn(reviewRetention, "lockContractReviewCleanupCohort").mockResolvedValue([{
      id: "f1",
      bucket: "bucket",
      objectKey: "contracts/v1/body.pdf",
      storageStatus: "active",
      purgeReceiptId: null
    }]);

    const result = await service.deletePristineDraft("v1", "u1", { expectedRevision: 1 });
    expect(result).toEqual({
      contractVersionId: "v1",
      status: "deleted",
      lifecycleKind: "pristine_draft",
      idempotent: false
    });
    expect(fileCleanup.deleteExactObjects).toHaveBeenCalledWith(["contracts/v1/body.pdf"], expect.anything());
  });
});
