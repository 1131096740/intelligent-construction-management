const UNCOPYABLE_PLACEHOLDERS = new Set([
  "",
  "-",
  "—",
  "未填写",
  "待补充",
  "未记录",
  "暂无",
  "加载中",
  "加载中..."
]);

export function isCopyableBusinessText(value: string | null | undefined): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !UNCOPYABLE_PLACEHOLDERS.has(trimmed);
}

/**
 * 复制文本到系统剪贴板：优先使用安全上下文 navigator.clipboard，失败时降级到离屏 textarea。
 */
export async function copyTextToClipboard(
  text: string,
  env: {
    clipboard?: Pick<Clipboard, "writeText">;
    documentRef?: Document;
  } = {}
): Promise<boolean> {
  const value = text.trim();
  if (!value) return false;

  const clipboard =
    env.clipboard ?? (typeof navigator !== "undefined" ? navigator.clipboard : undefined);
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(value);
      return true;
    } catch {
      // Fallback to execCommand below for restricted/non-secure contexts.
    }
  }

  const doc = env.documentRef ?? (typeof document !== "undefined" ? document : undefined);
  if (!doc?.body || typeof doc.createElement !== "function") {
    return false;
  }

  const textarea = doc.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  textarea.style.left = "-9999px";
  doc.body.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange?.(0, value.length);
    return typeof doc.execCommand === "function" ? doc.execCommand("copy") : false;
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}
