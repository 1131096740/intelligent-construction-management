export interface SequentialCodeModel {
  findMany(args: {
    where: { code: { startsWith: string } };
    select: { code: true };
  }): Promise<Array<{ code: string }>>;
}

/**
 * Computes the next daily sequential code (`<prefix>001`, ..., `<prefix>999`, `<prefix>1000`).
 * Parses numeric suffixes in JS instead of relying on `ORDER BY code DESC`, avoiding the
 * lexicographical collision where `'999' > '1000'` would regenerate `1000` repeatedly.
 */
export async function nextDailySequentialCode(
  model: SequentialCodeModel,
  prefix: string,
  width = 3
): Promise<string> {
  const rows = await model.findMany({
    where: { code: { startsWith: prefix } },
    select: { code: true }
  });
  let maxSeq = 0;
  for (const row of rows) {
    const code = row?.code;
    if (typeof code !== "string" || !code.startsWith(prefix)) continue;
    const suffix = code.slice(prefix.length);
    if (!/^\d+$/u.test(suffix)) continue;
    const parsed = Number.parseInt(suffix, 10);
    if (Number.isSafeInteger(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(width, "0")}`;
}
