import { apiFetch } from "./api-fetch";
import { saveBlob } from "./core-flow-read.api";
import { formatApiErrorMessage } from "./error-message";

async function downloadArchiveBundle(type: "contracts" | "projects", id: string, fallbackName: string) {
  const response = await apiFetch(`/archives/${type}/${encodeURIComponent(id)}/bundle/download`, { method: "POST" });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(formatApiErrorMessage(body?.message ?? "", response.status, "打包下载档案失败，请重试"));
  }
  const header = response.headers.get("Content-Disposition") ?? "";
  const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  let fileName = fallbackName;
  if (encodedName) {
    try {
      fileName = decodeURIComponent(encodedName);
    } catch {
      // 下载文件仍可使用默认名称保存。
    }
  }
  saveBlob(await response.blob(), fileName);
}

export function downloadContractArchiveBundle(contractId: string) {
  return downloadArchiveBundle("contracts", contractId, "合同档案.zip");
}

export function downloadProjectArchiveBundle(projectId: string) {
  return downloadArchiveBundle("projects", projectId, "项目档案.zip");
}
