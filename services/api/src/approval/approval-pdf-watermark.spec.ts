import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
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
});
