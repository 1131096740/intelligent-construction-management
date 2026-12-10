export interface TextDiffSegment {
  kind: "equal" | "removed" | "added";
  text: string;
}

const MAX_LCS_TOKENS = 240;

function tokenizeForDiff(text: string): string[] {
  if (!text) return [];
  // Group ASCII words/numbers together, split CJK/punctuation into crisp readable tokens
  return text.match(/[A-Za-z0-9.%¥,-]+|\s+|./gu) ?? [];
}

/**
 * Computes a clean token-level red/green diff between old and new text.
 * Bounded to MAX_LCS_TOKENS to guarantee instant O(1)-feel UI rendering on long clauses.
 */
export function computeTextDiffSegments(before: string, after: string): {
  beforeSegments: TextDiffSegment[];
  afterSegments: TextDiffSegment[];
} {
  if (before === after) {
    return {
      beforeSegments: before ? [{ kind: "equal", text: before }] : [],
      afterSegments: after ? [{ kind: "equal", text: after }] : []
    };
  }

  const a = tokenizeForDiff(before);
  const b = tokenizeForDiff(after);

  if (a.length > MAX_LCS_TOKENS || b.length > MAX_LCS_TOKENS) {
    return {
      beforeSegments: before ? [{ kind: "removed", text: before }] : [],
      afterSegments: after ? [{ kind: "added", text: after }] : []
    };
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const beforeRaw: TextDiffSegment[] = [];
  const afterRaw: TextDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      beforeRaw.push({ kind: "equal", text: a[i] });
      afterRaw.push({ kind: "equal", text: b[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      beforeRaw.push({ kind: "removed", text: a[i] });
      i++;
    } else {
      afterRaw.push({ kind: "added", text: b[j] });
      j++;
    }
  }
  while (i < m) {
    beforeRaw.push({ kind: "removed", text: a[i++] });
  }
  while (j < n) {
    afterRaw.push({ kind: "added", text: b[j++] });
  }

  return {
    beforeSegments: mergeAdjacentSegments(beforeRaw),
    afterSegments: mergeAdjacentSegments(afterRaw)
  };
}

function mergeAdjacentSegments(segments: TextDiffSegment[]): TextDiffSegment[] {
  const merged: TextDiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === seg.kind) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}
