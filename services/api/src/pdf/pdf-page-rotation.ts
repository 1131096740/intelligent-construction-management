import { degrees, type PDFPage, type Rotation } from "pdf-lib";

export type PdfPageRotationDegrees = 0 | 90 | 180 | 270;

export interface PdfCropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfDisplayedPageGeometry {
  crop: PdfCropBox;
  rotation: PdfPageRotationDegrees;
  displayedWidth: number;
  displayedHeight: number;
}

export interface PdfVisualPlacement {
  x: number;
  y: number;
  rotate?: Rotation;
}

export interface PdfVisualBoxPlacement extends PdfVisualPlacement {
  width: number;
  height: number;
}

/**
 * Normalizes a PDF page's clockwise `/Rotate` entry into one of `0 | 90 | 180 | 270`.
 */
export function normalizePdfPageRotation(angle: number): PdfPageRotationDegrees {
  const normalized = ((Math.round(angle) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

/**
 * Reads a PDF page's visible crop box (falling back to MediaBox if degenerate)
 * and clockwise `/Rotate`, returning its visually displayed width and height.
 */
export function getPdfDisplayedPageGeometry(page: PDFPage): PdfDisplayedPageGeometry {
  const rawCrop = page.getCropBox();
  const crop = rawCrop.width > 0 && rawCrop.height > 0 ? rawCrop : page.getMediaBox();
  const rotation = normalizePdfPageRotation(page.getRotation().angle);
  const quarterTurn = rotation === 90 || rotation === 270;
  return {
    crop,
    rotation,
    displayedWidth: quarterTurn ? crop.height : crop.width,
    displayedHeight: quarterTurn ? crop.width : crop.height
  };
}

/**
 * Maps a point `(visualX, visualY)` in visually upright crop-box coordinates
 * (origin at visual bottom-left, `+X` right, `+Y` up) to unrotated PDF page space,
 * along with the counter-clockwise `pdf-lib` `rotate` angle needed so text, images,
 * or Form XObjects render upright after the viewer applies the page's clockwise `/Rotate`.
 */
export function mapVisualPointToPdfPage(
  geometry: Pick<PdfDisplayedPageGeometry, "crop" | "rotation">,
  visualX: number,
  visualY: number
): PdfVisualPlacement {
  const { crop, rotation } = geometry;
  switch (rotation) {
    case 90:
      return {
        x: crop.x + crop.width - visualY,
        y: crop.y + visualX,
        rotate: degrees(90)
      };
    case 180:
      return {
        x: crop.x + crop.width - visualX,
        y: crop.y + crop.height - visualY,
        rotate: degrees(180)
      };
    case 270:
      return {
        x: crop.x + visualY,
        y: crop.y + crop.height - visualX,
        rotate: degrees(-90)
      };
    default:
      return {
        x: crop.x + visualX,
        y: crop.y + visualY
      };
  }
}

/**
 * Maps a full-page visually upright overlay (size `displayedWidth x displayedHeight`)
 * onto a potentially rotated PDF page's visible crop box.
 */
export function mapFullPageOverlayToPdfPage(
  geometry: Pick<PdfDisplayedPageGeometry, "crop" | "rotation">
): PdfVisualPlacement {
  return mapVisualPointToPdfPage(geometry, 0, 0);
}

/**
 * Maps a visually upright rectangle `(visualX, visualY, visualWidth, visualHeight)`
 * onto a potentially rotated PDF page.
 *
 * Note: `width` and `height` intentionally remain `(visualWidth, visualHeight)` because
 * `pdf-lib` applies `scale(width, height)` before `rotate(theta)` around `(x, y)`.
 */
export function mapVisualBoxToPdfPage(
  geometry: Pick<PdfDisplayedPageGeometry, "crop" | "rotation">,
  visualX: number,
  visualY: number,
  visualWidth: number,
  visualHeight: number
): PdfVisualBoxPlacement {
  return {
    ...mapVisualPointToPdfPage(geometry, visualX, visualY),
    width: visualWidth,
    height: visualHeight
  };
}

/**
 * Maps an embedded source page (captured unrotated from a source page with clockwise
 * `sourceRotation` and unrotated dimensions `embeddedWidth x embeddedHeight`) onto an
 * upright destination page (`/Rotate 0`) inside the visual target frame starting at
 * `(frameX, frameY)` with uniform scale `scale`.
 */
export function mapRotatedEmbeddedPageToUprightFrame(options: {
  sourceRotation: PdfPageRotationDegrees;
  embeddedWidth: number;
  embeddedHeight: number;
  frameX: number;
  frameY: number;
  scale: number;
}): PdfVisualBoxPlacement {
  const { sourceRotation, embeddedWidth, embeddedHeight, frameX, frameY, scale } = options;
  const width = embeddedWidth * scale;
  const height = embeddedHeight * scale;
  switch (sourceRotation) {
    case 90:
      return {
        x: frameX,
        y: frameY + width,
        width,
        height,
        rotate: degrees(-90)
      };
    case 180:
      return {
        x: frameX + width,
        y: frameY + height,
        width,
        height,
        rotate: degrees(180)
      };
    case 270:
      return {
        x: frameX + height,
        y: frameY,
        width,
        height,
        rotate: degrees(90)
      };
    default:
      return {
        x: frameX,
        y: frameY,
        width,
        height
      };
  }
}
