import { createHash } from "node:crypto";
import {
  decodePDFRawStream,
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  type PDFPage
} from "pdf-lib";
import { SETTLEMENT_SIGNATURE_BOARD_LAYOUT } from "./settlement-document-renderer";
import { SettlementSignedDocumentService, overlayFrozenSettlementSignatures } from "./settlement-signed-document.service";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

async function landscapePdf(pageCount: number) {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pageCount; index += 1) pdf.addPage([841.89, 595.28]);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

describe("SettlementSignedDocumentService", () => {
  it("keeps long approver names in the final signature board and refuses unreadable overflow", async () => {
    const original = await landscapePdf(3);
    const signature = { roleKey: "engineering_director", name: "合成审批岗位 engineering_director", fileId: "signature-file", sha256: createHash("sha256").update(PNG).digest("hex"), signedAt: new Date(), image: PNG };
    const signatures = ["preparer", "engineering_foreman", "engineering_director", "contract_director", "project_manager", "finance_director"].map(roleKey => ({ ...signature, roleKey }));
    const result = await overlayFrozenSettlementSignatures(original, signatures);
    expect((await PDFDocument.load(result)).getPageCount()).toBe(3);
    await expect(overlayFrozenSettlementSignatures(original, [{ ...signature, name: "长姓名".repeat(100) }]))
      .rejects.toThrow("无法完整显示");
  });

  const facts = {
    settlementId: "settlement-1", sourceRevision: 3, originalDocumentId: "original-1",
    originalFileId: "original-file-1", originalPageCount: 1, originalContentSha256: "a".repeat(64),
    businessSnapshotToken: "snapshot-1", approvalActionSetHash: "b".repeat(64), signatures: []
  };

  function claimHarness(existing: Record<string, unknown> | null) {
    const claim = {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({})
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
      settlement: { findUnique: jest.fn().mockResolvedValue({
        id: "settlement-1", governanceVersion: 1, status: "pending_generation"
      }) },
      settlementSignedDocument: { findFirst: jest.fn() },
      settlementSignedDocumentGenerationClaim: claim
    };
    const audit = { record: jest.fn() };
    const service = new SettlementSignedDocumentService({} as never, {} as never, audit as never);
    jest.spyOn(service as never, "loadFacts" as never).mockResolvedValue(facts as never);
    return { service, tx, claim };
  }

  it("creates one durable fresh claim with the frozen generation facts", async () => {
    const { service, tx, claim } = claimHarness(null);
    await (service as unknown as { claim(...args: unknown[]): Promise<unknown> }).claim(
      tx, "settlement-1", "director-1", false
    );
    expect(claim.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      settlementId: "settlement-1", requestedByUserId: "director-1",
      originalDocumentId: "original-1", approvalActionSetHash: "b".repeat(64), status: "pending"
    }) });
  });

  it("waits on a fresh pending lease without replacing its claim token", async () => {
    const { service, tx, claim } = claimHarness({
      ...facts, claimToken: "owner-token", status: "pending", claimedAt: new Date(),
      requestedByUserId: "director-1", uploadedFileId: null, finalDocumentId: null
    });
    await expect((service as unknown as { claim(...args: unknown[]): Promise<unknown> }).claim(
      tx, "settlement-1", "director-2", false
    )).rejects.toThrow("正在生成");
    expect(claim.update).not.toHaveBeenCalled();
  });

  it("takes over a stale pending lease with a new CAS token", async () => {
    const { service, tx, claim } = claimHarness({
      ...facts, claimToken: "stale-token", status: "pending",
      claimedAt: new Date(Date.now() - 6 * 60 * 1000), requestedByUserId: "director-1",
      uploadedFileId: null, finalDocumentId: null
    });
    const taken = await (service as unknown as { claim(...args: unknown[]): Promise<{ staleObjectClaimToken?: string }> }).claim(
      tx, "settlement-1", "director-2", false
    );
    expect(claim.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        claimToken: expect.not.stringMatching(/^stale-token$/u),
        attemptCount: { increment: 1 }, requestedByUserId: "director-2"
      })
    }));
    expect(taken.staleObjectClaimToken).toBe("stale-token");
  });

  it("uses the owned claim token when recording failure so an old worker cannot poison a takeover", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const service = new SettlementSignedDocumentService({} as never, {} as never, {} as never);
    await (service as unknown as { markFailure(...args: unknown[]): Promise<unknown> }).markFailure(
      { settlementSignedDocumentGenerationClaim: { updateMany } },
      "settlement-1", "old-token", "activation_failed"
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: { settlementId: "settlement-1", claimToken: "old-token", status: { not: "completed" } },
      data: { status: "failed", safeFailureCode: "activation_failed" }
    });
  });

  it("marks the new claim failed when stale deterministic-object cleanup fails", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      settlementSignedDocumentGenerationClaim: { updateMany }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(tx))
    };
    const files = {
      discardSettlementClaimObject: jest.fn().mockRejectedValue(new Error("COS unavailable"))
    };
    const audit = { record: jest.fn() };
    const service = new SettlementSignedDocumentService(
      prisma as never,
      files as never,
      audit as never
    );
    jest.spyOn(service as never, "claim" as never).mockResolvedValue({
      facts,
      claimToken: "new-token",
      status: "pending",
      uploadedFileId: null,
      staleObjectClaimToken: "old-token"
    } as never);

    await expect(service.generateFinal("settlement-1", "director-1"))
      .rejects.toThrow("COS unavailable");

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        settlementId: "settlement-1",
        claimToken: "new-token",
        status: { not: "completed" }
      },
      data: { status: "failed", safeFailureCode: "render_failed" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "settlement.signed_document.generation_failed",
      metadata: { safeFailureCode: "render_failed" }
    }));
  });

  it("reconciles a P2002 winner only when the active final uses this claim upload and frozen facts", async () => {
    const tx = {
      $queryRaw: jest.fn(),
      settlement: {
        findUnique: jest.fn().mockResolvedValue({ governanceVersion: 1, status: "pending_archive_confirm" }),
        update: jest.fn()
      },
      settlementSignedDocumentGenerationClaim: {
        findUnique: jest.fn().mockResolvedValue({ claimToken: "token-1", uploadedFileId: "file-1" }),
        update: jest.fn()
      },
      settlementSignedDocument: { findFirst: jest.fn().mockResolvedValue({
        id: "final-1", fileId: "file-1", sourceRevision: 3,
        businessSnapshotToken: "snapshot-1", approvalActionSetHash: "b".repeat(64)
      }) }
    };
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)) };
    const audit = { record: jest.fn() };
    const service = new SettlementSignedDocumentService(prisma as never, {} as never, audit as never);

    await expect((service as unknown as { reconcileUniqueWinner(...args: unknown[]): Promise<unknown> })
      .reconcileUniqueWinner(facts, "token-1", "file-1", "director-1", false))
      .resolves.toEqual(expect.objectContaining({ id: "final-1" }));
    expect(tx.settlementSignedDocumentGenerationClaim.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "completed", finalDocumentId: "final-1" })
    }));
  });

  it.each([false, true])("在合成件首次激活的事务入队，纯渲染修复不产生新职责（force=%s）", async force => {
    const pending = { id: facts.settlementId, projectId: "project-1", governanceVersion: 1, status: "pending_archive_confirm" };
    const tx = {
      $queryRaw: jest.fn(),
      settlement: {
        findUnique: jest.fn().mockResolvedValue({ ...pending, status: force ? pending.status : "pending_generation" }),
        update: jest.fn().mockResolvedValue(pending)
      },
      settlementSignedDocumentGenerationClaim: {
        findUnique: jest.fn().mockResolvedValue({ claimToken: "token-1", uploadedFileId: "file-1", status: "uploaded" }),
        update: jest.fn()
      },
      settlementSignedDocument: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: "final-1" }) },
      fileObject: { findUnique: jest.fn().mockResolvedValue({ contentSha256: "c".repeat(64) }) }
    };
    const notices = { queue: jest.fn() };
    const service = new SettlementSignedDocumentService({} as never, {} as never, { record: jest.fn() } as never, undefined, undefined, notices as never);
    jest.spyOn(service as never, "loadFacts" as never).mockResolvedValue(facts as never);
    const entry = service as unknown as { activate(...args: unknown[]): Promise<unknown> };
    await expect(entry.activate(tx, facts, "token-1", "file-1", 1, "generator", force)).resolves.toEqual({ id: "final-1" });
    if (force) expect(notices.queue).not.toHaveBeenCalled();
    else expect(notices.queue).toHaveBeenCalledWith(tx, pending, "generator");
  });

  it("maps a mismatched unique winner to a stable conflict without losing the uploaded claim", async () => {
    const tx = {
      $queryRaw: jest.fn(),
      settlement: { findUnique: jest.fn().mockResolvedValue({ governanceVersion: 1, status: "pending_generation" }) },
      settlementSignedDocumentGenerationClaim: {
        findUnique: jest.fn().mockResolvedValue({ claimToken: "token-1", uploadedFileId: "file-1" }),
        update: jest.fn()
      },
      settlementSignedDocument: { findFirst: jest.fn().mockResolvedValue({
        id: "other-final", fileId: "other-file", sourceRevision: 3,
        businessSnapshotToken: "snapshot-1", approvalActionSetHash: "b".repeat(64)
      }) }
    };
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)) };
    const service = new SettlementSignedDocumentService(prisma as never, {} as never, { record: jest.fn() } as never);

    await expect((service as unknown as { reconcileUniqueWinner(...args: unknown[]): Promise<unknown> })
      .reconcileUniqueWinner(facts, "token-1", "file-1", "director-1", false))
      .rejects.toThrow("并发激活冲突");
    expect(tx.settlementSignedDocumentGenerationClaim.update).not.toHaveBeenCalled();
  });

  it("confirms only the active final linked by the completed claim and persists confirmer evidence", async () => {
    const tx = {
      $queryRaw: jest.fn(),
      settlement: { findUnique: jest.fn().mockResolvedValue({
        id: "settlement-1",
        contractVersionId: "version-1",
        payableAmountCents: 100n,
        governanceVersion: 1,
        status: "pending_archive_confirm"
      }) },
      settlementSignedDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "final-1", fileId: "file-1", contentSha256: "c".repeat(64),
          sourceRevision: 3, businessSnapshotToken: "snapshot-1",
          approvalActionSetHash: "b".repeat(64)
        }),
        update: jest.fn().mockResolvedValue({})
      },
      settlementSignedDocumentGenerationClaim: { findUnique: jest.fn().mockResolvedValue({
        status: "completed", finalDocumentId: "final-1", uploadedFileId: "file-1",
        sourceRevision: 3, originalDocumentId: "original-1",
        originalContentSha256: "a".repeat(64), businessSnapshotToken: "snapshot-1",
        approvalActionSetHash: "b".repeat(64)
      }) },
      fileObject: { findUnique: jest.fn().mockResolvedValue({ contentSha256: "c".repeat(64) }) }
    };
    const balances = {
      deductAdvanceForSettlement: jest.fn().mockResolvedValue({
        deductionCents: 80n
      })
    };
    const service = new SettlementSignedDocumentService(
      {} as never,
      {} as never,
      { record: jest.fn() } as never,
      undefined,
      balances as never
    );
    jest.spyOn(service as never, "loadFacts" as never).mockResolvedValue(facts as never);

    await expect(service.confirmInTransaction(tx as never, "settlement-1", "director-1"))
      .resolves.toEqual(expect.objectContaining({ confirmedByUserId: "director-1" }));
    expect(tx.settlementSignedDocument.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "final-1" },
      data: expect.objectContaining({ confirmedByUserId: "director-1", confirmedAt: expect.any(Date) })
    }));
    expect(balances.deductAdvanceForSettlement).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        id: "settlement-1",
        contractVersionId: "version-1",
        payableAmountCents: 100n
      }),
      "director-1"
    );
  });

  const materialSignatures = () => ["preparer", "material_staff", "material_director", "contract_director", "project_manager", "finance_director"].map((roleKey, index) => ({
    roleKey, name: `签批人${index + 1}`, fileId: `signature-${index}`, sha256: createHash("sha256").update(PNG).digest("hex"),
    signedAt: new Date("2026-07-18T02:03:04.000Z"), image: PNG
  }));

  it("overlays all six actual signatures only on the last page and preserves original bytes", async () => {
    const original = await landscapePdf(3);
    const originalHash = createHash("sha256").update(original).digest("hex");
    const result = await overlayFrozenSettlementSignatures(original, materialSignatures());
    expect(createHash("sha256").update(original).digest("hex")).toBe(originalHash);
    const output = await PDFDocument.load(result);
    expect(output.getPageCount()).toBe(3);
    expect(output.getPage(0).node.Contents()).toBeUndefined();
    expect(output.getPage(1).node.Contents()).toBeUndefined();
    expect(output.getPage(2).node.Contents()).toBeDefined();
  });

  it("refuses a missing final signature instead of emitting a partially signed document", async () => {
    await expect(overlayFrozenSettlementSignatures(await landscapePdf(1), materialSignatures().slice(0, 5)))
      .rejects.toThrow("签名不完整");
  });

  it("refuses a portrait original instead of guessing unsafe signature coordinates", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([595.28, 841.89]);
    const original = Buffer.from(await pdf.save());

    await expect(overlayFrozenSettlementSignatures(original, [])).rejects.toThrow(
      "页面尺寸或方向异常"
    );
  });

  it("maps a visually landscape quarter-turned scan instead of rejecting its raw portrait box", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595.28, 841.89]);
    page.setRotation(degrees(90));
    const original = Buffer.from(await pdf.save({ useObjectStreams: false }));

    await expect(overlayFrozenSettlementSignatures(original, materialSignatures())).resolves.toEqual(expect.any(Buffer));
  });

  it.each([0, 90, 180, 270] as const)(
    "positions all 6 signature images, dates, and CJK label overlay upright inside the signing board for /Rotate %i with non-zero cropBox",
    async (rotation) => {
      // Build a 12x4 non-square PNG so any accidental width/height swap fails aspect-ratio assertions.
      const widePng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAwAAAAECAYAAAC6jt3DAAAAEklEQVR42mNk+M9QzwAEjDAGACc0AQX6v6sZAAAAAElFTkSuQmCC",
        "base64"
      );
      const quarterTurn = rotation === 90 || rotation === 270;
      const crop = quarterTurn
        ? { x: 18, y: 24, width: 595.28, height: 841.89 }
        : { x: 24, y: 18, width: 841.89, height: 595.28 };
      const pdf = await PDFDocument.create();
      const page = pdf.addPage(quarterTurn ? [640, 900] : [900, 640]);
      page.setCropBox(crop.x, crop.y, crop.width, crop.height);
      if (rotation !== 0) page.setRotation(degrees(rotation));
      const original = Buffer.from(await pdf.save({ useObjectStreams: false }));

      const sigs = materialSignatures().map((item) => ({
        ...item,
        sha256: createHash("sha256").update(widePng).digest("hex"),
        image: widePng
      }));
      const result = await overlayFrozenSettlementSignatures(original, sigs);
      const output = await PDFDocument.load(result);
      const outPage = output.getPage(0);

      const decodePageStream = (p: PDFPage): string => {
        const contents = p.node.Contents();
        if (contents instanceof PDFRawStream) {
          return Buffer.from(decodePDFRawStream(contents).decode()).toString("latin1");
        }
        if (contents instanceof PDFArray) {
          const chunks: string[] = [];
          for (let i = 0; i < contents.size(); i += 1) {
            const stream = p.doc.context.lookup(contents.get(i));
            if (stream instanceof PDFRawStream) {
              chunks.push(Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"));
            }
          }
          return chunks.join("\n");
        }
        return "";
      };

      const multiplyMatrix = (
        m1: [number, number, number, number, number, number],
        m2: [number, number, number, number, number, number]
      ): [number, number, number, number, number, number] => [
        m1[0] * m2[0] + m1[1] * m2[2],
        m1[0] * m2[1] + m1[1] * m2[3],
        m1[2] * m2[0] + m1[3] * m2[2],
        m1[2] * m2[1] + m1[3] * m2[3],
        m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
        m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
      ];
      const applyMatrix = (
        m: [number, number, number, number, number, number],
        x: number,
        y: number
      ): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      const toVisual = (px: number, py: number): [number, number] => {
        const dx = px - crop.x;
        const dy = py - crop.y;
        if (rotation === 90) return [dy, crop.width - dx];
        if (rotation === 180) return [crop.width - dx, crop.height - dy];
        if (rotation === 270) return [crop.height - dy, dx];
        return [dx, dy];
      };

      const streamText = decodePageStream(outPage);
      const xObjects = outPage.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      const xObjectSubtype = new Map<string, string>();
      const formBBox = new Map<string, [number, number, number, number]>();
      for (const [key, ref] of xObjects.entries()) {
        const obj = output.context.lookup(ref);
        if (obj instanceof PDFRawStream) {
          const name = key.asString().replace(/^\//u, "");
          xObjectSubtype.set(name, obj.dict.get(PDFName.of("Subtype"))?.toString() ?? "");
          const bbox = obj.dict.lookupMaybe(PDFName.of("BBox"), PDFArray);
          if (bbox && bbox.size() === 4) {
            formBBox.set(name, [
              bbox.lookup(0, PDFNumber).asNumber(),
              bbox.lookup(1, PDFNumber).asNumber(),
              bbox.lookup(2, PDFNumber).asNumber(),
              bbox.lookup(3, PDFNumber).asNumber()
            ]);
          }
        }
      }

      // Walk graphics state (q/Q/cm/Do/Tm) to inspect exact rendered placement of every XObject and date text
      const stack: Array<[number, number, number, number, number, number]> = [];
      let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
      const imageDraws: Array<[number, number, number, number, number, number]> = [];
      const formDraws: Array<{ name: string; ctm: [number, number, number, number, number, number] }> = [];
      const textMatrices: Array<[number, number, number, number, number, number]> = [];
      for (const rawLine of streamText.split(/\r?\n/u)) {
        const line = rawLine.trim();
        if (line === "q") {
          stack.push([...ctm]);
        } else if (line === "Q") {
          ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
        } else if (line.endsWith(" cm")) {
          const nums = line.slice(0, -3).trim().split(/\s+/u).map(Number);
          if (nums.length === 6) {
            ctm = multiplyMatrix(nums as [number, number, number, number, number, number], ctm);
          }
        } else if (line.endsWith(" Do")) {
          const name = line.slice(0, -3).trim().replace(/^\//u, "");
          const subtype = xObjectSubtype.get(name);
          if (subtype === "/Image") imageDraws.push([...ctm]);
          if (subtype === "/Form") formDraws.push({ name, ctm: [...ctm] });
        } else if (line.endsWith(" Tm")) {
          const nums = line.slice(0, -3).trim().split(/\s+/u).map(Number);
          if (nums.length === 6) {
            textMatrices.push(nums as [number, number, number, number, number, number]);
          }
        }
      }

      const displayedWidth = 841.89;
      const displayedHeight = 595.28;
      const left = SETTLEMENT_SIGNATURE_BOARD_LAYOUT.margin;
      const cellWidth = (displayedWidth - left * 2) / 7;
      const imageBottom = displayedHeight - (
        SETTLEMENT_SIGNATURE_BOARD_LAYOUT.boardTop +
        SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageTopOffset +
        SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageHeight
      );
      const dateBottom = displayedHeight - (
        SETTLEMENT_SIGNATURE_BOARD_LAYOUT.boardTop +
        SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateTopOffset +
        SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateHeight
      );

      expect(imageDraws).toHaveLength(6);
      expect(textMatrices).toHaveLength(6);
      expect(formDraws).toHaveLength(1);

      imageDraws.forEach((matrix, slotIndex) => {
        const [blX, blY] = toVisual(...applyMatrix(matrix, 0, 0));
        const [brX, brY] = toVisual(...applyMatrix(matrix, 1, 0));
        const [tlX, tlY] = toVisual(...applyMatrix(matrix, 0, 1));
        const cellX = left + cellWidth * (slotIndex + 1);
        const visualW = brX - blX;
        const visualH = tlY - blY;
        // Must be strictly upright (horizontal right edge, vertical left edge) with 3:1 wide aspect ratio
        expect(brY).toBeCloseTo(blY, 3);
        expect(tlX).toBeCloseTo(blX, 3);
        expect(visualW).toBeGreaterThan(visualH * 2.5);
        expect(blX).toBeGreaterThanOrEqual(cellX);
        expect(brX).toBeLessThanOrEqual(cellX + cellWidth);
        expect(blY).toBeGreaterThanOrEqual(imageBottom - 0.1);
        expect(tlY).toBeLessThanOrEqual(imageBottom + SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageHeight + 0.1);
      });

      textMatrices.forEach((tm, slotIndex) => {
        const [ox, oy] = toVisual(...applyMatrix(tm, 0, 0));
        const [rx, ry] = toVisual(...applyMatrix(tm, 10, 0));
        const [ux, uy] = toVisual(...applyMatrix(tm, 0, 10));
        const cellX = left + cellWidth * (slotIndex + 1);
        expect(ox).toBeGreaterThanOrEqual(cellX);
        expect(ox).toBeLessThanOrEqual(cellX + cellWidth);
        expect(oy).toBeCloseTo(dateBottom, 2);
        // Upright horizontal reading direction: +X right, +Y up
        expect(rx - ox).toBeCloseTo(10, 3);
        expect(ry - oy).toBeCloseTo(0, 3);
        expect(ux - ox).toBeCloseTo(0, 3);
        expect(uy - oy).toBeCloseTo(10, 3);
      });

      const labelOverlay = formDraws[0];
      const bbox = formBBox.get(labelOverlay.name)!;
      expect(bbox[2] - bbox[0]).toBeCloseTo(displayedWidth, 2);
      expect(bbox[3] - bbox[1]).toBeCloseTo(displayedHeight, 2);
      const [ovBlX, ovBlY] = toVisual(...applyMatrix(labelOverlay.ctm, 0, 0));
      const [ovBrX, ovBrY] = toVisual(...applyMatrix(labelOverlay.ctm, displayedWidth, 0));
      const [ovTlX, ovTlY] = toVisual(...applyMatrix(labelOverlay.ctm, 0, displayedHeight));
      expect(ovBlX).toBeCloseTo(0, 2);
      expect(ovBlY).toBeCloseTo(0, 2);
      expect(ovBrX).toBeCloseTo(displayedWidth, 2);
      expect(ovBrY).toBeCloseTo(0, 2);
      expect(ovTlX).toBeCloseTo(0, 2);
      expect(ovTlY).toBeCloseTo(displayedHeight, 2);
    }
  );

  it("fails closed when two frozen approvals target the same seven-cell role slot", async () => {
    const original = await landscapePdf(1);
    await expect(overlayFrozenSettlementSignatures(original, [
      { roleKey: "engineering_foreman", name: "工长甲", fileId: "sig-1", sha256: "a".repeat(64), signedAt: new Date(), image: PNG },
      { roleKey: "engineering_tech", name: "施工员乙", fileId: "sig-2", sha256: "b".repeat(64), signedAt: new Date(), image: PNG }
    ])).rejects.toThrow("同一结算签名岗位存在多个有效签名快照");
  });
});
