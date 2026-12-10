import { openUrlInNewTab } from "./new-tab-navigation";

/**
 * 通过隐藏 iframe 直接呼起浏览器原生打印对话框打印 PDF Blob（打印完毕后自动回收 ObjectURL）。
 * 若当前环境无法使用隐藏 iframe 打印，则退回新窗口打开。
 */
export function printPdfBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.setAttribute("aria-hidden", "true");

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    iframe.remove();
    URL.revokeObjectURL(url);
  };

  iframe.onload = () => {
    try {
      const frameWindow = iframe.contentWindow;
      if (!frameWindow) {
        openUrlInNewTab(url);
        window.setTimeout(cleanup, 60_000);
        return;
      }
      frameWindow.addEventListener("afterprint", cleanup, { once: true });
      frameWindow.focus();
      frameWindow.print();
      window.setTimeout(cleanup, 120_000);
    } catch {
      openUrlInNewTab(url);
      window.setTimeout(cleanup, 60_000);
    }
  };

  iframe.src = url;
  document.body.appendChild(iframe);
}
