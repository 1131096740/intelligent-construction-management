import {
  decodePDFRawStream,
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream
} from "pdf-lib";
import {
  EXPENSE_FORM_V7_MARKER,
  FORM_V6_MARKER,
  isCurrentFormalApprovalPdf,
  isFormalApprovalV6,
  markFormalApprovalPdf,
  watermarkApprovalPdf
} from "./approval-pdf-watermark";

describe("approval PDF download watermark", () => {
  it.each([1, 4])("preserves all %i pages and overlays a receipt on every page", async (count) => {
    const source = await PDFDocument.create();
    const sizes = Array.from({ length: count }, (_, index) =>
      index % 2 ? [595, 842] : [842, 595]
    );
    sizes.forEach(([width, height]) => {
      const page = source.addPage([width, height]);
      page.drawText("Original settlement content", { x: 30, y: 200 });
    });

    const result = await watermarkApprovalPdf(Buffer.from(await source.save()), [
      "验收下载人", "2026-10-20", "本地验收"
    ]);
    const output = await PDFDocument.load(result);
    expect(output.getPageCount()).toBe(count);
    output.getPages().forEach((page, index) => {
      expect([page.getWidth(), page.getHeight()]).toEqual(sizes[index]);
      const objects = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      expect(objects.keys()).toHaveLength(1);
    });
  });

  it("uses V7 marker exclusively for expense_claim while preserving V6 marker for other business types", async () => {
    const source = await PDFDocument.create();
    source.addPage([595, 420]);
    const blank = Buffer.from(await source.save());

    const v6 = await markFormalApprovalPdf(blank, "payment_request");
    const v6Loaded = await PDFDocument.load(v6);
    expect(v6Loaded.getKeywords()).toBe(FORM_V6_MARKER);
    await expect(isFormalApprovalV6(v6)).resolves.toBe(true);
    await expect(isCurrentFormalApprovalPdf(v6, "payment_request")).resolves.toBe(true);
    await expect(isCurrentFormalApprovalPdf(v6, "contract_version")).resolves.toBe(true);
    await expect(isCurrentFormalApprovalPdf(v6, "expense_claim")).resolves.toBe(false);

    const expenseV7 = await markFormalApprovalPdf(blank, "expense_claim");
    const v7Loaded = await PDFDocument.load(expenseV7);
    expect(v7Loaded.getKeywords()).toBe(EXPENSE_FORM_V7_MARKER);
    await expect(isCurrentFormalApprovalPdf(expenseV7, "expense_claim")).resolves.toBe(true);
    await expect(isFormalApprovalV6(expenseV7)).resolves.toBe(false);
  });

  it("orients approval watermark upright on /Rotate 0, 90, 180, and 270 pages with non-zero cropBox", async () => {
    const source = await PDFDocument.create();
    const specs = [
      { rotation: 0 as const, media: [842, 595] as const, crop: { x: 0, y: 0, width: 842, height: 595 } },
      { rotation: 90 as const, media: [620, 880] as const, crop: { x: 10, y: 14, width: 595, height: 842 } },
      { rotation: 180 as const, media: [880, 620] as const, crop: { x: 14, y: 10, width: 842, height: 595 } },
      { rotation: 270 as const, media: [620, 880] as const, crop: { x: 8, y: 12, width: 595, height: 842 } }
    ];
    for (const spec of specs) {
      const page = source.addPage([spec.media[0], spec.media[1]]);
      page.setCropBox(spec.crop.x, spec.crop.y, spec.crop.width, spec.crop.height);
      if (spec.rotation !== 0) page.setRotation(degrees(spec.rotation));
    }

    const result = await watermarkApprovalPdf(Buffer.from(await source.save({ useObjectStreams: false })), [
      "审批下载人", "2026-12-25", "旋转页验收"
    ]);
    const output = await PDFDocument.load(result);
    expect(output.getPageCount()).toBe(4);

    const multiply = (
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
    const apply = (
      m: [number, number, number, number, number, number],
      x: number,
      y: number
    ): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

    specs.forEach((spec, index) => {
      const page = output.getPage(index);
      const xObjects = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      const entries = xObjects.entries();
      expect(entries).toHaveLength(1);
      const formObj = output.context.lookup(entries[0][1]) as PDFRawStream;
      const bbox = formObj.dict.lookup(PDFName.of("BBox"), PDFArray);
      const overlayW = bbox.lookup(2, PDFNumber).asNumber() - bbox.lookup(0, PDFNumber).asNumber();
      const overlayH = bbox.lookup(3, PDFNumber).asNumber() - bbox.lookup(1, PDFNumber).asNumber();
      expect(overlayW).toBeCloseTo(842, 2);
      expect(overlayH).toBeCloseTo(595, 2);

      const contents = page.node.Contents();
      const chunks: string[] = [];
      if (contents instanceof PDFRawStream) {
        chunks.push(Buffer.from(decodePDFRawStream(contents).decode()).toString("latin1"));
      } else if (contents instanceof PDFArray) {
        for (let i = 0; i < contents.size(); i += 1) {
          const stream = output.context.lookup(contents.get(i));
          if (stream instanceof PDFRawStream) {
            chunks.push(Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"));
          }
        }
      }
      const streamText = chunks.join("\n");
      let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
      const stack: Array<[number, number, number, number, number, number]> = [];
      let drawCtm: [number, number, number, number, number, number] | null = null;
      for (const rawLine of streamText.split(/\r?\n/u)) {
        const line = rawLine.trim();
        if (line === "q") stack.push([...ctm]);
        else if (line === "Q") ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
        else if (line.endsWith(" cm")) {
          const nums = line.slice(0, -3).trim().split(/\s+/u).map(Number);
          if (nums.length === 6) ctm = multiply(nums as [number, number, number, number, number, number], ctm);
        } else if (line.endsWith(" Do")) {
          drawCtm = [...ctm];
        }
      }
      expect(drawCtm).not.toBeNull();
      const toVisual = (px: number, py: number): [number, number] => {
        const dx = px - spec.crop.x;
        const dy = py - spec.crop.y;
        if (spec.rotation === 90) return [dy, spec.crop.width - dx];
        if (spec.rotation === 180) return [spec.crop.width - dx, spec.crop.height - dy];
        if (spec.rotation === 270) return [spec.crop.height - dy, dx];
        return [dx, dy];
      };
      const [blX, blY] = toVisual(...apply(drawCtm!, 0, 0));
      const [brX, brY] = toVisual(...apply(drawCtm!, overlayW, 0));
      const [tlX, tlY] = toVisual(...apply(drawCtm!, 0, overlayH));
      expect(blX).toBeCloseTo(0, 2);
      expect(blY).toBeCloseTo(0, 2);
      expect(brX).toBeCloseTo(842, 2);
      expect(brY).toBeCloseTo(0, 2);
      expect(tlX).toBeCloseTo(0, 2);
      expect(tlY).toBeCloseTo(595, 2);
    });
  });
});
