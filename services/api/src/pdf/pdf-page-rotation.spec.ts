import { degrees, PDFDocument } from "pdf-lib";
import {
  getPdfDisplayedPageGeometry,
  mapFullPageOverlayToPdfPage,
  mapRotatedEmbeddedPageToUprightFrame,
  mapVisualBoxToPdfPage,
  mapVisualPointToPdfPage,
  normalizePdfPageRotation,
  type PdfCropBox,
  type PdfPageRotationDegrees
} from "./pdf-page-rotation";

/**
 * Applies pdf-lib's `translate(x, y) -> rotate(theta CCW) -> scale(sx, sy)` CTM
 * to a local point `(u, v)`.
 */
function applyPdfLibPlacement(
  localX: number,
  localY: number,
  placement: { x: number; y: number; rotate?: { angle: number } }
): [number, number] {
  const rad = ((placement.rotate?.angle ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    placement.x + localX * cos - localY * sin,
    placement.y + localX * sin + localY * cos
  ];
}

/**
 * Simulates a PDF viewer displaying unrotated page point `(px, py)` inside `crop`
 * after applying the page's clockwise `/Rotate` entry. Returns visual coordinates
 * with origin at visual bottom-left, `+X` right, `+Y` up.
 */
function unrotatedPageToViewerVisual(
  px: number,
  py: number,
  crop: PdfCropBox,
  rotation: PdfPageRotationDegrees
): [number, number] {
  const dx = px - crop.x;
  const dy = py - crop.y;
  switch (rotation) {
    case 90:
      return [dy, crop.width - dx];
    case 180:
      return [crop.width - dx, crop.height - dy];
    case 270:
      return [crop.height - dy, dx];
    default:
      return [dx, dy];
  }
}

describe("pdf-page-rotation", () => {
  it("normalizes arbitrary clockwise /Rotate values into 0 | 90 | 180 | 270", () => {
    expect(normalizePdfPageRotation(0)).toBe(0);
    expect(normalizePdfPageRotation(90)).toBe(90);
    expect(normalizePdfPageRotation(180)).toBe(180);
    expect(normalizePdfPageRotation(270)).toBe(270);
    expect(normalizePdfPageRotation(-90)).toBe(270);
    expect(normalizePdfPageRotation(-180)).toBe(180);
    expect(normalizePdfPageRotation(450)).toBe(90);
    expect(normalizePdfPageRotation(720)).toBe(0);
    expect(normalizePdfPageRotation(45)).toBe(0);
  });

  it.each<PdfPageRotationDegrees>([0, 90, 180, 270])(
    "maps visual points, boxes, and full-page overlays upright for /Rotate %i with non-zero cropBox",
    async (rotation) => {
      const pdf = await PDFDocument.create();
      const quarterTurn = rotation === 90 || rotation === 270;
      const page = pdf.addPage(quarterTurn ? [640, 900] : [900, 640]);
      if (quarterTurn) {
        page.setCropBox(18, 24, 595.28, 841.89);
      } else {
        page.setCropBox(24, 18, 841.89, 595.28);
      }
      if (rotation !== 0) {
        page.setRotation(degrees(rotation));
      }

      const geometry = getPdfDisplayedPageGeometry(page);
      expect(geometry.rotation).toBe(rotation);
      expect(geometry.displayedWidth).toBeCloseTo(841.89, 2);
      expect(geometry.displayedHeight).toBeCloseTo(595.28, 2);

      // 1. Visual box (non-square: width=90, height=28) must map all 4 corners upright with exact aspect ratio
      const vx = 140;
      const vy = 76;
      const vw = 90;
      const vh = 28;
      const boxDraw = mapVisualBoxToPdfPage(geometry, vx, vy, vw, vh);
      expect(boxDraw.width).toBe(vw);
      expect(boxDraw.height).toBe(vh);

      const expectedCorners: Array<[number, number, number, number]> = [
        [0, 0, vx, vy],
        [vw, 0, vx + vw, vy],
        [0, vh, vx, vy + vh],
        [vw, vh, vx + vw, vy + vh]
      ];
      for (const [lu, lv, expVx, expVy] of expectedCorners) {
        const [px, py] = applyPdfLibPlacement(lu, lv, boxDraw);
        const [actualVx, actualVy] = unrotatedPageToViewerVisual(px, py, geometry.crop, rotation);
        expect(actualVx).toBeCloseTo(expVx, 6);
        expect(actualVy).toBeCloseTo(expVy, 6);
      }

      // 2. Visual point (e.g. text baseline) must preserve upright reading direction (+X right, +Y up)
      const textDraw = mapVisualPointToPdfPage(geometry, 310, 52);
      const [originPx, originPy] = applyPdfLibPlacement(0, 0, textDraw);
      const [rightPx, rightPy] = applyPdfLibPlacement(40, 0, textDraw);
      const [upPx, upPy] = applyPdfLibPlacement(0, 10, textDraw);
      const [ovx, ovy] = unrotatedPageToViewerVisual(originPx, originPy, geometry.crop, rotation);
      const [rvx, rvy] = unrotatedPageToViewerVisual(rightPx, rightPy, geometry.crop, rotation);
      const [uvx, uvy] = unrotatedPageToViewerVisual(upPx, upPy, geometry.crop, rotation);
      expect(ovx).toBeCloseTo(310, 6);
      expect(ovy).toBeCloseTo(52, 6);
      expect(rvx - ovx).toBeCloseTo(40, 6);
      expect(rvy - ovy).toBeCloseTo(0, 6);
      expect(uvx - ovx).toBeCloseTo(0, 6);
      expect(uvy - ovy).toBeCloseTo(10, 6);

      // 3. Full-page overlay must cover [0, displayedWidth] x [0, displayedHeight] upright
      const overlayDraw = mapFullPageOverlayToPdfPage(geometry);
      for (const [lu, lv] of [
        [0, 0],
        [geometry.displayedWidth, 0],
        [0, geometry.displayedHeight],
        [geometry.displayedWidth, geometry.displayedHeight]
      ]) {
        const [px, py] = applyPdfLibPlacement(lu, lv, overlayDraw);
        const [actualVx, actualVy] = unrotatedPageToViewerVisual(px, py, geometry.crop, rotation);
        expect(actualVx).toBeCloseTo(lu, 6);
        expect(actualVy).toBeCloseTo(lv, 6);
      }
    }
  );

  it.each<PdfPageRotationDegrees>([0, 90, 180, 270])(
    "maps rotated embedded source page (/Rotate %i) upright into an unrotated destination frame",
    (sourceRotation) => {
      const quarterTurn = sourceRotation === 90 || sourceRotation === 270;
      const embeddedWidth = quarterTurn ? 595.28 : 841.89;
      const embeddedHeight = quarterTurn ? 841.89 : 595.28;
      const displayedWidth = quarterTurn ? embeddedHeight : embeddedWidth;
      const displayedHeight = quarterTurn ? embeddedWidth : embeddedHeight;
      const scale = 0.85;
      const frameX = 20;
      const frameY = 30;
      const draw = mapRotatedEmbeddedPageToUprightFrame({
        sourceRotation,
        embeddedWidth,
        embeddedHeight,
        frameX,
        frameY,
        scale
      });

      const crop: PdfCropBox = { x: 0, y: 0, width: embeddedWidth, height: embeddedHeight };
      // Check that each corner of the unrotated embedded source page lands at the exact
      // scaled visual position inside [frameX, frameX + displayedWidth*scale] x [frameY, frameY + displayedHeight*scale]
      for (const [su, sv] of [
        [0, 0],
        [embeddedWidth, 0],
        [0, embeddedHeight],
        [embeddedWidth, embeddedHeight]
      ]) {
        const [expectedVx, expectedVy] = unrotatedPageToViewerVisual(su, sv, crop, sourceRotation);
        const [destX, destY] = applyPdfLibPlacement(su * scale, sv * scale, draw);
        expect(destX).toBeCloseTo(frameX + expectedVx * scale, 6);
        expect(destY).toBeCloseTo(frameY + expectedVy * scale, 6);
      }
      expect(draw.width).toBeCloseTo(embeddedWidth * scale, 6);
      expect(draw.height).toBeCloseTo(embeddedHeight * scale, 6);
      expect(displayedWidth).toBeCloseTo(841.89, 2);
      expect(displayedHeight).toBeCloseTo(595.28, 2);
    }
  );
});
