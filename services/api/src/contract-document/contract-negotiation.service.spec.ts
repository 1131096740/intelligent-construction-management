import { ContractNegotiationService } from "./contract-negotiation.service";

describe("ContractNegotiationService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function makeTx(options: {
    formalEvidence?: boolean;
    historicalTakeoverRelation?: boolean;
  } = {}) {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "original",
      draftRevision: 7,
      documentContentRevision: 3,
      documentContentFingerprint: "a".repeat(64),
      amountCents: 12_300n,
      draftData: { fieldValues: { signingDate: "2026-07-12" } },
      templateSnapshot: {
        fieldSchema: [{ key: "signingDate", label: "签订日期" }]
      },
      clauseSnapshot: [
        {
          key: "payment",
          title: "付款条款",
          content: { text: "付款条款：按月结算" }
        }
      ]
    };
    const contract = {
      id: "contract-1",
      ownerUserId: "owner-1",
      voidedAt: null
    };
    const round = {
      id: "round-1",
      contractVersionId: "version-1",
      roundNo: 1,
      status: "open",
      sourceGeneratedDocumentId: "generated-1",
      sourceRevision: 7,
      note: null,
      openedAt: new Date("2026-07-12T10:00:00.000Z"),
      closedAt: null
    };
    return {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join(" ") ?? "";
        if (sql.includes("FOR UPDATE OF cv")) {
          return [{
            ...version,
            hasHistoricalTakeoverRelation:
              options.historicalTakeoverRelation ?? false
          }];
        }
        if (sql.includes("FOR UPDATE OF c")) return [contract];
        if (sql.includes('AS "hasSignedFormalFile"')) {
          return [{
            hasSignedFormalFile: options.formalEvidence ?? false,
            hasActiveSealTask: false,
            hasArchiveFile: false,
            hasSettlement: false,
            hasPaymentRequest: false
          }];
        }
        if (sql.includes('FROM "ContractNegotiationRound"')) return [round];
        return [];
      }),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue(contract)
      },
      contractGeneratedDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "generated-1",
          contractVersionId: "version-1",
          sourceRevision: 7,
          status: "success",
          docxFileId: "generated-docx"
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: "generated-1",
          contractVersionId: "version-1",
          sourceRevision: 7,
          status: "success",
          docxFileId: "generated-docx"
        })
      },
      contractNegotiationRound: {
        findFirst: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNo: null } }),
        create: jest.fn().mockImplementation(({ data }) => ({ id: "round-1", ...data })),
        findUnique: jest.fn().mockResolvedValue({
          id: "round-1",
          contractVersionId: "version-1",
          status: "open",
          sourceGeneratedDocumentId: "generated-1",
          sourceRevision: 7
        }),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractOfflineRevision: {
        create: jest.fn().mockImplementation(({ data }) => ({ id: "revision-1", ...data })),
        findUnique: jest.fn().mockResolvedValue({
          id: "revision-1",
          contractVersionId: "version-1",
          negotiationRoundId: "round-1",
          sourceGeneratedDocumentId: "generated-1",
          sourceRevision: 7,
          status: "failed"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([
          { id: "revision-1", negotiationRoundId: "round-1", status: "succeeded" }
        ])
      },
      contractDocumentComparison: {
        create: jest.fn().mockImplementation(({ data }) => ({ id: "comparison-1", ...data })),
        findUnique: jest.fn().mockResolvedValue({
          id: "comparison-1",
          negotiationRoundId: "round-1",
          offlineRevisionId: "revision-1",
          sourceRevision: 7,
          status: "succeeded"
        }),
        findMany: jest.fn().mockResolvedValue([
          { id: "comparison-1", offlineRevisionId: "revision-1", status: "succeeded" }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractDocumentDifference: {
        findUnique: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    };
  }

  function service(tx = makeTx()) {
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    return {
      service: new ContractNegotiationService(prisma as never),
      tx
    };
  }

  it("returns a safe round read model without private file or actor identifiers", async () => {
    const tx = makeTx();
    tx.contractNegotiationRound.findMany.mockResolvedValue([
      {
        id: "round-1",
        roundNo: 1,
        status: "open",
        sourceRevision: 7,
        sourceGeneratedDocumentId: "generated-secret",
        openedByUserId: "owner-secret",
        note: null,
        openedAt: new Date("2026-07-12T10:00:00.000Z"),
        closedAt: null
      }
    ]);
    tx.contractOfflineRevision.findMany.mockResolvedValue([
      {
        id: "revision-1",
        label: "第一轮修订",
        note: null,
        status: "succeeded",
        fileId: "raw-docx-secret",
        previewPdfFileId: "preview-pdf-secret",
        confirmedByUserId: "owner-secret",
        errorMessage: null,
        createdAt: new Date("2026-07-12T10:01:00.000Z"),
        completedAt: new Date("2026-07-12T10:02:00.000Z")
      }
    ]);
    const { service: subject } = service(tx);

    const rounds = await subject.listRounds("version-1", "owner-1");
    const serialized = JSON.stringify(rounds);

    expect(rounds[0].revisions[0]).toMatchObject({
      id: "revision-1",
      hasPreviewPdf: true
    });
    expect(serialized).not.toContain("raw-docx-secret");
    expect(serialized).not.toContain("preview-pdf-secret");
    expect(serialized).not.toContain("owner-secret");
    expect(serialized).not.toContain("generated-secret");
  });

  it("merges governed and legacy offline revisions by time without leaking private identifiers", async () => {
    const tx = makeTx();
    const rawRevision = (id: string, createdAt: string) => ({
      id,
      label: id,
      note: null,
      status: "succeeded",
      fileId: `${id}-file-secret`,
      previewPdfFileId: `${id}-preview-secret`,
      confirmedByUserId: `${id}-confirmed-actor-secret`,
      actorUserId: `${id}-generic-actor-secret`,
      sourceGeneratedDocumentId: `${id}-source-secret`,
      errorMessage: null,
      createdAt: new Date(createdAt),
      completedAt: null
    });
    tx.contractNegotiationRound.findMany.mockResolvedValue([
      {
        id: "round-2",
        roundNo: 2,
        status: "open",
        sourceRevision: 9,
        sourceGeneratedDocumentId: "generated-secret",
        openedByUserId: "round-actor-secret",
        note: "第二轮磋商",
        openedAt: new Date("2026-07-12T10:00:00.000Z"),
        closedAt: null
      }
    ]);
    tx.contractOfflineRevision.findMany.mockImplementation(
      async ({ where }: { where: { negotiationRoundId?: string | null } }) => {
        if (where.negotiationRoundId === "round-2") {
          return [
            rawRevision("governed-late", "2026-07-12T10:04:00.000Z"),
            rawRevision("governed-early", "2026-07-12T10:01:00.000Z")
          ];
        }
        if (where.negotiationRoundId === null) {
          return [rawRevision("legacy-middle", "2026-07-12T10:03:00.000Z")];
        }
        return [];
      }
    );
    tx.contractDocumentComparison.findMany.mockResolvedValue([]);
    const { service: subject } = service(tx);

    const revisions = await subject.listOfflineRevisionHistory("version-1", "owner-1");
    const serialized = JSON.stringify(revisions);

    expect(revisions.map((revision) => revision.id)).toEqual([
      "governed-late",
      "legacy-middle",
      "governed-early"
    ]);
    expect(revisions[0]).toMatchObject({
      id: "governed-late",
      hasPreviewPdf: true,
      negotiationRound: {
        id: "round-2",
        roundNo: 2,
        status: "open",
        sourceRevision: 9
      }
    });
    expect(revisions[1]).toMatchObject({
      id: "legacy-middle",
      hasPreviewPdf: false,
      comparison: null,
      negotiationRound: null
    });
    expect(tx.contractOfflineRevision.findMany).toHaveBeenNthCalledWith(1, {
      where: { negotiationRoundId: "round-2" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    expect(tx.contractOfflineRevision.findMany).toHaveBeenNthCalledWith(2, {
      where: { contractVersionId: "version-1", negotiationRoundId: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    for (const revision of revisions) {
      expect(revision).not.toHaveProperty("fileId");
      expect(revision).not.toHaveProperty("previewPdfFileId");
      expect(revision).not.toHaveProperty("sourceGeneratedDocumentId");
      expect(revision).not.toHaveProperty("actorUserId");
      expect(revision).not.toHaveProperty("confirmedByUserId");
      if (revision.negotiationRound) {
        expect(revision.negotiationRound).not.toHaveProperty("sourceGeneratedDocumentId");
        expect(revision.negotiationRound).not.toHaveProperty("openedByUserId");
      }
    }
    expect(serialized).not.toContain("fileId");
    expect(serialized).not.toContain("previewPdfFileId");
    expect(serialized).not.toContain("sourceGeneratedDocumentId");
    expect(serialized).not.toContain("openedByUserId");
    expect(serialized).not.toContain("confirmedByUserId");
    expect(serialized).not.toContain("actorUserId");
    expect(serialized).not.toContain("-secret");
  });

  it("reuses the owned-version boundary before listing offline revision history", async () => {
    const tx = makeTx();
    const { service: subject } = service(tx);

    await expect(
      subject.listOfflineRevisionHistory("version-1", "not-owner")
    ).rejects.toThrow("只有合同经办人可以管理合同磋商和文档差异");
    expect(tx.contractNegotiationRound.findMany).not.toHaveBeenCalled();
    expect(tx.contractOfflineRevision.findMany).not.toHaveBeenCalled();
  });

  it("permanently removes retired negotiation write methods from the service surface", () => {
    for (const retiredMethod of [
      "openRound",
      "uploadRevision",
      "createPreviewDownloadTicket",
      "disposeDifference",
      "closeRound",
      "retryRevision"
    ]) {
      expect(retiredMethod in ContractNegotiationService.prototype).toBe(false);
    }
  });
});
