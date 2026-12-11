import { ForbiddenException } from "@nestjs/common";
import * as fileBindings from "../file/file-business-binding";
import { DraftRetentionService } from "./draft-retention.service";

interface SyntheticFileRow {
  id: string;
  createdAt: Date;
  supersedesFileObjectId: string | null;
}

describe("DraftRetentionService", () => {
  const old = new Date("2026-01-01T00:00:00.000Z");

  function delegate(dateKey: "createdAt" | "updatedAt" | "abandonedAt", count = 1) {
    return {
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: count },
        _min: { [dateKey]: count ? old : null }
      })
    };
  }

  function prisma(
    files: SyntheticFileRow[] = [],
    options: {
      receiptBoundIds?: ReadonlySet<string>;
      draftAttachmentBoundIds?: ReadonlySet<string>;
    } = {}
  ) {
    const sortedFiles = [...files].sort((left, right) => {
      const timeDiff = left.createdAt.getTime() - right.createdAt.getTime();
      return timeDiff !== 0 ? timeDiff : left.id.localeCompare(right.id);
    });

    const queryFileObjects = jest.fn(
      async (args: {
        where?: {
          OR?: Array<{ createdAt?: { gt?: Date } | Date; id?: { gt?: string } }>;
          supersedesFileObjectId?: { in?: string[] };
        };
        take?: number;
      }) => {
        if (args.where?.supersedesFileObjectId?.in) {
          const targets = new Set(args.where.supersedesFileObjectId.in);
          return sortedFiles.filter(
            (file) => file.supersedesFileObjectId !== null && targets.has(file.supersedesFileObjectId)
          );
        }
        let filtered = sortedFiles;
        const cursorOr = args.where?.OR;
        if (Array.isArray(cursorOr) && cursorOr.length === 2) {
          const gtTime = (cursorOr[0]?.createdAt as { gt?: Date } | undefined)?.gt;
          const eqTime = cursorOr[1]?.createdAt as Date | undefined;
          const gtId = cursorOr[1]?.id?.gt;
          if (gtTime && eqTime && gtId !== undefined) {
            filtered = sortedFiles.filter(
              (file) =>
                file.createdAt.getTime() > gtTime.getTime() ||
                (file.createdAt.getTime() === eqTime.getTime() && file.id > gtId)
            );
          }
        }
        return args.take !== undefined ? filtered.slice(0, args.take) : filtered;
      }
    );

    const receiptBoundIds = options.receiptBoundIds ?? new Set<string>();
    const draftAttachmentBoundIds =
      options.draftAttachmentBoundIds ?? new Set<string>();

    return {
      settlementImport: delegate("updatedAt"),
      settlementTemplatePreviewJob: delegate("updatedAt"),
      contractLayoutPreviewJob: delegate("updatedAt"),
      contractBillImport: delegate("createdAt"),
      contractGeneratedDocument: {
        ...delegate("updatedAt"),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "generated-latest",
            contractVersionId: "version-1",
            updatedAt: new Date("2026-01-02T00:00:00.000Z")
          },
          {
            id: "generated-old",
            contractVersionId: "version-1",
            updatedAt: old
          }
        ])
      },
      contractDraftSaveRequest: delegate("createdAt"),
      contractVersion: delegate("abandonedAt"),
      fileObject: {
        findMany: queryFileObjects
      },
      $transaction: jest.fn(async (callback) =>
        callback({
          fileObject: {
            findMany: queryFileObjects
          },
          spotProcurementReceiptPhoto: {
            findMany: jest.fn(async ({ where }: { where: { OR: Array<{ originalFileId?: { in: string[] }; watermarkedFileId?: { in: string[] } }> } }) => {
              const ids = where.OR[0]?.originalFileId?.in ?? [];
              return ids
                .filter((id) => receiptBoundIds.has(id))
                .map((id) => ({ originalFileId: id, watermarkedFileId: null }));
            })
          },
          userFormDraftAttachment: {
            findMany: jest.fn(async ({ where }: { where: { fileId: { in: string[] } } }) =>
              where.fileId.in
                .filter((id) => draftAttachmentBoundIds.has(id))
                .map((fileId) => ({ fileId }))
            )
          }
        })
      )
    };
  }

  it("returns the locked retention policy without deleting records and collapses count/min pairs", async () => {
    const client = prisma();
    const result = await new DraftRetentionService(client as never).preview();

    expect(result).toMatchObject({
      mode: "preview_only",
      executionAllowed: false,
      policyVersion: "contract-draft-retention-v2",
      businessDraftPurgeEnabled: false,
      fileScanTruncated: false
    });
    expect(
      result.categories.map((category) => [
        category.key,
        category.retentionDays,
        category.applyScope
      ])
    ).toEqual([
      ["unbound_temporary_file", 1, "temporary"],
      ["contract_bill_import_preview", 7, "temporary"],
      ["settlement_contract_import_preview", 7, "temporary"],
      ["render_intermediate_file", 0, "temporary"],
      ["contract_draft_preview_superseded", 0, "temporary"],
      ["contract_draft_save_receipt", 7, "temporary"],
      ["pristine_abandoned_contract_draft", 7, "business_purge"],
      ["contract_draft_checkpoint", null, "retain_only"]
    ]);
    expect(result.categories.at(-1)).toMatchObject({
      candidateCount: 0,
      rule: expect.stringMatching(/Release C1.*只读保留/u)
    });
    expect(client.contractVersion.aggregate).toHaveBeenCalledWith({
      where: {
        status: "abandoned",
        abandonedAt: { lt: expect.any(Date) },
        abandonReason: null,
        changeType: "original",
        versionNo: 1
      },
      _count: { _all: true },
      _min: { abandonedAt: true }
    });
    expect(result.categories.find((category) => category.key === "pristine_abandoned_contract_draft"))
      .toMatchObject({
        rule: expect.stringMatching(/effective\/superseded（含历史生效版本）永久排除/u)
      });
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it("paginates past 500 active files without FILE_SCAN_TRUNCATED and excludes cross-page bound files (#657)", async () => {
    // Build 1,250 active files across 3 cursor pages (500 + 500 + 250):
    // - file-0000 .. file-0009 (10 files): unbound orphans (oldest = file-0000)
    // - file-0010: superseded by file-1249 on page 3 (cross-page replacement chain -> bound)
    // - file-0011 .. file-1245 (1,235 files): bound in business tables
    // - file-1246, file-1247 (2 files): bound in SpotProcurementReceiptPhoto
    // - file-1248: unbound orphan on page 3
    // - file-1249: supersedes file-0010 (replacement chain -> bound)
    // Expected unbound count = 10 + 1 = 11; oldest = file-0000's createdAt; fileScanTruncated = false.
    const baseMs = new Date("2026-01-01T00:00:00.000Z").getTime();
    const files: SyntheticFileRow[] = Array.from({ length: 1250 }, (_, index) => ({
      id: `file-${String(index).padStart(4, "0")}`,
      createdAt: new Date(baseMs + index * 1000),
      supersedesFileObjectId: index === 1249 ? "file-0010" : null
    }));
    const businessBound = new Set<string>(
      Array.from({ length: 1235 }, (_, offset) => `file-${String(offset + 11).padStart(4, "0")}`)
    );
    const receiptBound = new Set<string>(["file-1246", "file-1247"]);

    const bindingSpy = jest
      .spyOn(fileBindings, "nonReceiptBusinessFileBindingIds")
      .mockImplementation(async (_tx, ids) => ids.filter((id) => businessBound.has(id)));

    try {
      const client = prisma(files, { receiptBoundIds: receiptBound });
      const result = await new DraftRetentionService(client as never).preview(
        new Date("2026-02-01T00:00:00.000Z")
      );
      const category = result.categories.find(
        (item) => item.key === "unbound_temporary_file"
      );

      expect(result.fileScanTruncated).toBe(false);
      expect(category).toMatchObject({
        candidateCount: 11,
        oldestCandidateAt: new Date(baseMs).toISOString()
      });
      expect(category).not.toHaveProperty("blockedReason");
      expect(client.$transaction).toHaveBeenCalledTimes(1);
      // 3 pages (500, 500, 250) -> 3 batched binding lookups inside the single RepeatableRead tx
      expect(bindingSpy).toHaveBeenCalledTimes(3);
    } finally {
      bindingSpy.mockRestore();
    }
  });

  it("treats every replacement-chain member as bound", async () => {
    const client = prisma([
      {
        id: "file-old",
        createdAt: old,
        supersedesFileObjectId: null
      },
      {
        id: "file-new",
        createdAt: old,
        supersedesFileObjectId: "file-old"
      }
    ]);
    const result = await new DraftRetentionService(client as never).preview();
    const category = result.categories.find(
      (item) => item.key === "unbound_temporary_file"
    );

    expect(category?.candidateCount).toBe(0);
    expect(result.fileScanTruncated).toBe(false);
  });

  it("excludes files currently referenced by UserFormDraftAttachment from unbound orphan candidates", async () => {
    const bindingSpy = jest
      .spyOn(fileBindings, "nonReceiptBusinessFileBindingIds")
      .mockResolvedValue([]);
    try {
      const client = prisma(
        [
          { id: "file-in-draft", createdAt: old, supersedesFileObjectId: null },
          { id: "file-true-orphan", createdAt: old, supersedesFileObjectId: null }
        ],
        { draftAttachmentBoundIds: new Set(["file-in-draft"]) }
      );
      const result = await new DraftRetentionService(client as never).preview(
        new Date("2026-02-01T00:00:00.000Z")
      );
      const category = result.categories.find(
        (item) => item.key === "unbound_temporary_file"
      );

      expect(category?.candidateCount).toBe(1);
      expect(result.fileScanTruncated).toBe(false);
    } finally {
      bindingSpy.mockRestore();
    }
  });

  it("keeps the HTTP execution entry fail-closed", async () => {
    const service = new DraftRetentionService({} as never);
    await expect(service.controlledEntry("execute")).rejects.toBeInstanceOf(
      ForbiddenException
    );
  });
});
