import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import {
  decodePDFRawStream,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream
} from "pdf-lib";
import {
  buildCjkVectorOverlayPdf,
  extractGlyphOutline,
  getDefaultCjkVectorFont,
  layoutCjkTextLines,
  measureCjkTextHeight,
  measureCjkTextWidth
} from "./pdf-cjk-vector-overlay";

describe("pdf-cjk-vector-overlay", () => {
  it("parses and caches NotoSansSC-Regular.otf and decodes all 31,036 CFF glyphs without error", () => {
    const font = getDefaultCjkVectorFont();
    expect(getDefaultCjkVectorFont()).toBe(font);
    expect(font.unitsPerEm).toBe(1000);
    expect(font.numGlyphs).toBe(31036);
    expect(font.ascender).toBeGreaterThan(0);
    expect(font.descender).toBeLessThan(0);

    // Validate EVERY glyph in NotoSansSC-Regular.otf decodes cleanly with valid coordinates
    // within the font's declared FontBBox ([-1002, -1048, 2928, 1808] with generous safety margin).
    let nonEmptyGlyphs = 0;
    let totalCommands = 0;
    for (let gid = 0; gid < font.numGlyphs; gid += 1) {
      const outline = extractGlyphOutline(font, gid);
      if (outline.commands.length > 0) {
        nonEmptyGlyphs += 1;
        totalCommands += outline.commands.length;
        expect(outline.bbox).not.toBeNull();
        expect(outline.bbox!.minX).toBeGreaterThanOrEqual(-1500);
        expect(outline.bbox!.maxX).toBeLessThanOrEqual(3500);
        expect(outline.bbox!.minY).toBeGreaterThanOrEqual(-1500);
        expect(outline.bbox!.maxY).toBeLessThanOrEqual(2500);
      }
    }
    expect(nonEmptyGlyphs).toBeGreaterThan(30_000);
    expect(totalCommands).toBeGreaterThan(500_000);
  });

  it("extracts valid vector outlines and metrics for CJK, ASCII, digits, punctuation, and space", () => {
    const font = getDefaultCjkVectorFont();
    const sample = "建工智管·内部机密-2026:12：08（附件1）ABCabc";
    for (const ch of Array.from(sample)) {
      const cp = ch.codePointAt(0)!;
      const gid = font.cmap.getGlyphId(cp);
      expect(gid).toBeGreaterThan(0);
      const outline = extractGlyphOutline(font, gid);
      expect(outline.advanceWidth).toBeGreaterThan(0);
      expect(outline.commands.length).toBeGreaterThan(0);
      expect(outline.pdfPathOps).toMatch(/\bm\b/u);
      expect(outline.pdfPathOps).toMatch(/\bh\b/u);
      expect(outline.bbox).not.toBeNull();
      expect(outline.bbox!.maxX).toBeGreaterThan(outline.bbox!.minX);
      expect(outline.bbox!.maxY).toBeGreaterThan(outline.bbox!.minY);
    }

    // Space has positive advance width and empty path ops
    const spaceGid = font.cmap.getGlyphId(0x20);
    const spaceOutline = extractGlyphOutline(font, spaceGid);
    expect(spaceOutline.advanceWidth).toBeGreaterThan(0);
    expect(spaceOutline.commands).toHaveLength(0);
    expect(spaceOutline.pdfPathOps).toBe("");
  });

  it("measures widths/heights, wraps mixed CJK/ASCII lines, and truncates single-line text with ellipsis", () => {
    const fontSize = 12;
    const cjkWidth = measureCjkTextWidth("建工智管", fontSize);
    // 4 full-width CJK glyphs at 12pt -> ~48pt
    expect(cjkWidth).toBeCloseTo(48, 0);

    const wrapped = layoutCjkTextLines("合成审批岗位 engineering_director", 7, {
      width: 90,
      lineBreak: true
    });
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) {
      expect(measureCjkTextWidth(line, 7)).toBeLessThanOrEqual(90.01);
    }

    const shortHeight = measureCjkTextHeight("张三", 7, 100);
    const longHeight = measureCjkTextHeight("长姓名".repeat(40), 7, 100);
    expect(longHeight).toBeGreaterThan(shortHeight * 5);

    const truncated = layoutCjkTextLines("附件1：云南建工智管超长附件标题工程量清单汇总表", 12, {
      width: 100,
      lineBreak: false,
      ellipsis: true
    });
    expect(truncated).toHaveLength(1);
    expect(truncated[0].endsWith("…")).toBe(true);
    expect(measureCjkTextWidth(truncated[0], 12)).toBeLessThanOrEqual(100.01);
  });

  it("emits lossless vector PDF overlay with ExtGState opacity, RGB fill, rotation, zero fonts, and deterministic bytes", async () => {
    const epoch = new Date("2000-01-01T00:00:00.000Z");
    const pageSpec = [
      {
        width: 595.28,
        height: 841.89,
        items: [
          {
            text: "张董事长 尾号5678 · 2026-12-10 17:00 · 建工智管·内部机密",
            x: 24,
            y: 280,
            width: 547.28,
            fontSize: 12,
            color: "#4e5969",
            opacity: 0.1,
            align: "center" as const,
            rotateDegrees: -24,
            rotateOrigin: [297.64, 286] as const
          },
          {
            text: "附件1：营业执照",
            x: 56.69,
            y: 56.69,
            width: 481.9,
            fontSize: 14,
            color: "#000000",
            opacity: 1,
            align: "center" as const,
            lineBreak: false,
            ellipsis: true
          }
        ]
      }
    ];

    const first = await buildCjkVectorOverlayPdf(pageSpec, { metadataDate: epoch });
    const second = await buildCjkVectorOverlayPdf(pageSpec, { metadataDate: epoch });
    expect(first.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(second.equals(first)).toBe(true);
    // Pure vector overlay is compact (no 8MB font embedded!)
    expect(first.length).toBeLessThan(64 * 1024);

    const overlayPdf = await PDFDocument.load(first);
    expect(overlayPdf.getPageCount()).toBe(1);
    const page = overlayPdf.getPage(0);
    const resources = page.node.Resources()!;
    // Zero embedded fonts — 100% vector paths
    expect(resources.get(PDFName.of("Font"))).toBeUndefined();
    // ExtGState present for translucent opacity 0.1
    const extGState = resources.lookup(PDFName.of("ExtGState"), PDFDict);
    expect(extGState.keys().length).toBe(1);

    // Decode FlateDecode content stream and verify vector operators + balanced q/Q
    const contentStreams = overlayPdf.context
      .enumerateIndirectObjects()
      .map(([, obj]) => obj)
      .filter((obj): obj is PDFRawStream => obj instanceof PDFRawStream);
    expect(contentStreams.length).toBeGreaterThan(0);
    const decoded = Buffer.from(decodePDFRawStream(contentStreams[0]).decode()).toString("latin1");
    expect(decoded).toContain("/GS0 gs");
    expect(decoded).toContain(" rg\n");
    expect(decoded).toContain(" cm\n");
    expect(decoded).toMatch(/\bm\b/u);
    expect(decoded).toMatch(/\bh\nf\n/u);
    const qCount = (decoded.match(/^q$/gmu) ?? []).length;
    const bigQCount = (decoded.match(/^Q$/gmu) ?? []).length;
    expect(qCount).toBeGreaterThan(0);
    expect(qCount).toBe(bigQCount);

    // Embed into a 2-page target PDF and confirm each page gets exactly 1 Form XObject
    const target = await PDFDocument.create();
    target.addPage([595.28, 841.89]);
    target.addPage([595.28, 841.89]);
    const [embeddedOverlay] = await target.embedPdf(first, [0]);
    for (const targetPage of target.getPages()) {
      targetPage.drawPage(embeddedOverlay, { x: 0, y: 0 });
    }
    const merged = await PDFDocument.load(await target.save());
    expect(merged.getPageCount()).toBe(2);
    for (const mergedPage of merged.getPages()) {
      const xObjects = mergedPage.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      expect(xObjects.keys()).toHaveLength(1);
    }

    // Verify pdfjs-dist parses the merged vector-watermarked PDF cleanly and emits real vector path ops
    const mergedBytes = Buffer.from(await merged.save());
    const pdfjs = require.resolve("pdfjs-dist/legacy/build/pdf.mjs", {
      paths: [resolve(__dirname, "../../../../apps/web-admin")]
    });
    const inspected = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import { pathToFileURL } from "node:url";
          const { getDocument, OPS } = await import(pathToFileURL(process.argv[1]).href);
          const chunks = [];
          for await (const chunk of process.stdin) chunks.push(chunk);
          const task = getDocument({ data: new Uint8Array(Buffer.concat(chunks)), verbosity: 0 });
          const doc = await task.promise;
          const page = await doc.getPage(1);
          const opList = await page.getOperatorList();
          const pathOps = opList.fnArray.filter((fn) => fn === OPS.constructPath).length;
          const fillOps = opList.fnArray.filter(
            (fn, index) =>
              fn === OPS.fill ||
              (fn === OPS.constructPath && opList.argsArray[index]?.[0] === OPS.fill)
          ).length;
          const gStateOps = opList.fnArray.filter((fn) => fn === OPS.setGState).length;
          process.stdout.write(JSON.stringify({ numPages: doc.numPages, pathOps, fillOps, gStateOps }));
          await task.destroy();
        `,
        pdfjs
      ],
      { input: mergedBytes, maxBuffer: 4 * 1024 * 1024 }
    );
    expect(inspected.status).toBe(0);
    const parsed = JSON.parse(inspected.stdout.toString()) as {
      numPages: number;
      pathOps: number;
      fillOps: number;
      gStateOps: number;
    };
    expect(parsed.numPages).toBe(2);
    expect(parsed.pathOps).toBeGreaterThan(20);
    expect(parsed.fillOps).toBeGreaterThan(20);
    expect(parsed.gStateOps).toBeGreaterThan(0);
  });
});
