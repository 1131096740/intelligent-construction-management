import { cloneJgBusinessGridRows, type JgBusinessGridRow } from "./jg-business-grid.config";

export interface JgBusinessGridHistory {
  push(snapshot: readonly JgBusinessGridRow[]): void;
  undo(current: readonly JgBusinessGridRow[]): JgBusinessGridRow[] | null;
  redo(current: readonly JgBusinessGridRow[]): JgBusinessGridRow[] | null;
  canUndo(): boolean;
  canRedo(): boolean;
  clear(): void;
  readonly maxSteps: number;
}

export function createJgBusinessGridHistory(maxSteps = 50): JgBusinessGridHistory {
  const limit = Math.max(1, Math.floor(maxSteps));
  const undoStack: JgBusinessGridRow[][] = [];
  const redoStack: JgBusinessGridRow[][] = [];

  return {
    maxSteps: limit,
    push(snapshot) {
      undoStack.push(cloneJgBusinessGridRows(snapshot));
      if (undoStack.length > limit) {
        undoStack.shift();
      }
      redoStack.length = 0;
    },
    undo(current) {
      const previous = undoStack.pop();
      if (!previous) return null;
      redoStack.push(cloneJgBusinessGridRows(current));
      if (redoStack.length > limit) {
        redoStack.shift();
      }
      return cloneJgBusinessGridRows(previous);
    },
    redo(current) {
      const next = redoStack.pop();
      if (!next) return null;
      undoStack.push(cloneJgBusinessGridRows(current));
      if (undoStack.length > limit) {
        undoStack.shift();
      }
      return cloneJgBusinessGridRows(next);
    },
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
    }
  };
}
