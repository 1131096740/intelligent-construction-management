import type { JgBusinessGridFocus, JgBusinessGridNormalizedRange } from "./jg-business-grid.config";

export interface JgBusinessGridFillPreview {
  axis: "vertical" | "horizontal";
  targetRange: JgBusinessGridNormalizedRange;
  previewRange: JgBusinessGridNormalizedRange;
}

export interface JgBusinessGridVirtualWindow {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  totalHeight: number;
}

export const JG_BUSINESS_GRID_VIRTUAL_THRESHOLD = 80;
export const JG_BUSINESS_GRID_ROW_HEIGHT = 40;
export const JG_BUSINESS_GRID_HEADER_HEIGHT = 40;
export const JG_BUSINESS_GRID_OVERSCAN = 12;

export function normalizeJgBusinessGridRange(
  start: JgBusinessGridFocus | null,
  end: JgBusinessGridFocus | null
): JgBusinessGridNormalizedRange | null {
  if (!start) return null;
  const finish = end ?? start;
  return {
    minRow: Math.min(start.rowIndex, finish.rowIndex),
    maxRow: Math.max(start.rowIndex, finish.rowIndex),
    minCol: Math.min(start.colIndex, finish.colIndex),
    maxCol: Math.max(start.colIndex, finish.colIndex)
  };
}

export function isCellInJgBusinessGridRange(
  rowIndex: number,
  colIndex: number,
  range: JgBusinessGridNormalizedRange | null
): boolean {
  if (!range) return false;
  return (
    rowIndex >= range.minRow
    && rowIndex <= range.maxRow
    && colIndex >= range.minCol
    && colIndex <= range.maxCol
  );
}

export function clampJgBusinessGridCoord(
  coord: JgBusinessGridFocus,
  rowCount: number,
  colCount: number
): JgBusinessGridFocus | null {
  if (rowCount <= 0 || colCount <= 0) return null;
  return {
    rowIndex: Math.max(0, Math.min(rowCount - 1, coord.rowIndex)),
    colIndex: Math.max(0, Math.min(colCount - 1, coord.colIndex))
  };
}

export function findNextEditableJgBusinessGridCell(
  start: JgBusinessGridFocus,
  direction: -1 | 1,
  rowCount: number,
  colCount: number,
  isEditable: (rowIndex: number, colIndex: number) => boolean
): JgBusinessGridFocus | null {
  if (rowCount <= 0 || colCount <= 0) return null;
  let rowIndex = start.rowIndex;
  let colIndex = start.colIndex;
  const totalCells = rowCount * colCount;
  for (let steps = 0; steps < totalCells; steps += 1) {
    colIndex += direction;
    if (colIndex >= colCount) {
      colIndex = 0;
      rowIndex += 1;
    } else if (colIndex < 0) {
      colIndex = colCount - 1;
      rowIndex -= 1;
    }
    if (rowIndex < 0 || rowIndex >= rowCount) return null;
    if (isEditable(rowIndex, colIndex)) {
      return { rowIndex, colIndex };
    }
  }
  return null;
}

export function computeJgBusinessGridFillPreview(
  sourceRange: JgBusinessGridNormalizedRange,
  pointer: JgBusinessGridFocus
): JgBusinessGridFillPreview | null {
  const verticalDown = Math.max(0, pointer.rowIndex - sourceRange.maxRow);
  const verticalUp = Math.max(0, sourceRange.minRow - pointer.rowIndex);
  const verticalDist = Math.max(verticalDown, verticalUp);

  const horizontalRight = Math.max(0, pointer.colIndex - sourceRange.maxCol);
  const horizontalLeft = Math.max(0, sourceRange.minCol - pointer.colIndex);
  const horizontalDist = Math.max(horizontalRight, horizontalLeft);

  if (verticalDist === 0 && horizontalDist === 0) return null;

  if (verticalDist >= horizontalDist) {
    if (verticalDown >= verticalUp) {
      return {
        axis: "vertical",
        targetRange: {
          minRow: sourceRange.minRow,
          maxRow: pointer.rowIndex,
          minCol: sourceRange.minCol,
          maxCol: sourceRange.maxCol
        },
        previewRange: {
          minRow: sourceRange.maxRow + 1,
          maxRow: pointer.rowIndex,
          minCol: sourceRange.minCol,
          maxCol: sourceRange.maxCol
        }
      };
    }
    return {
      axis: "vertical",
      targetRange: {
        minRow: pointer.rowIndex,
        maxRow: sourceRange.maxRow,
        minCol: sourceRange.minCol,
        maxCol: sourceRange.maxCol
      },
      previewRange: {
        minRow: pointer.rowIndex,
        maxRow: sourceRange.minRow - 1,
        minCol: sourceRange.minCol,
        maxCol: sourceRange.maxCol
      }
    };
  }

  if (horizontalRight >= horizontalLeft) {
    return {
      axis: "horizontal",
      targetRange: {
        minRow: sourceRange.minRow,
        maxRow: sourceRange.maxRow,
        minCol: sourceRange.minCol,
        maxCol: pointer.colIndex
      },
      previewRange: {
        minRow: sourceRange.minRow,
        maxRow: sourceRange.maxRow,
        minCol: sourceRange.maxCol + 1,
        maxCol: pointer.colIndex
      }
    };
  }
  return {
    axis: "horizontal",
    targetRange: {
      minRow: sourceRange.minRow,
      maxRow: sourceRange.maxRow,
      minCol: pointer.colIndex,
      maxCol: sourceRange.maxCol
    },
    previewRange: {
      minRow: sourceRange.minRow,
      maxRow: sourceRange.maxRow,
      minCol: pointer.colIndex,
      maxCol: sourceRange.minCol - 1
    }
  };
}

export function computeJgBusinessGridVirtualWindow(params: {
  totalRows: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight?: number;
  overscan?: number;
  threshold?: number;
}): JgBusinessGridVirtualWindow {
  const rowHeight = params.rowHeight ?? JG_BUSINESS_GRID_ROW_HEIGHT;
  const overscan = params.overscan ?? JG_BUSINESS_GRID_OVERSCAN;
  const threshold = params.threshold ?? JG_BUSINESS_GRID_VIRTUAL_THRESHOLD;
  const totalRows = Math.max(0, params.totalRows);
  const totalHeight = totalRows * rowHeight;

  if (totalRows === 0) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: -1,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0
    };
  }

  if (totalRows <= threshold) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: totalRows - 1,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight
    };
  }

  const safeScrollTop = Math.max(0, params.scrollTop);
  const safeViewport = Math.max(rowHeight * 4, params.viewportHeight);
  const visibleStart = Math.floor(safeScrollTop / rowHeight);
  const visibleEnd = Math.ceil((safeScrollTop + safeViewport) / rowHeight);
  const startIndex = Math.max(0, visibleStart - overscan);
  const endIndex = Math.min(totalRows - 1, visibleEnd + overscan);
  const topSpacerHeight = startIndex * rowHeight;
  const bottomSpacerHeight = Math.max(0, (totalRows - 1 - endIndex) * rowHeight);

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    totalHeight
  };
}
