export { CoreFlowApiError } from "./core-flow-http.helpers";
export * from "./core-flow-read.types";
export type { WorkCompletionEntry } from "./contract-workbench.api";
export * from "./approval-delegation.api";
export * from "./contract-core.api";
export * from "./contract-legacy-debt-offset.api";
export {
  updateSimpleTakeoverHistoricalInvoiced,
  type UpdateSimpleTakeoverHistoricalInvoicedPayload,
  type UpdateSimpleTakeoverHistoricalInvoicedResult
} from "./simple-contract-takeover.api";
export * from "./payment-core.api";
export * from "./private-file.api";
export * from "./project-operating.api";
export * from "./project-owner-contract.api";
export * from "./settlement-core.api";
export * from "./workbench-audit.api";

export function saveBlob(blob: Blob, fileName: string): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent === "function"
  ) {
    window.dispatchEvent(new CustomEvent("jg-approval-download-activity"));
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
