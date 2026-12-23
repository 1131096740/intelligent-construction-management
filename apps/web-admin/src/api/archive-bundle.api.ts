import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export async function getArchiveBundleCapability(scope: "contract" | "project", id: string) {
  const response = await apiFetch(`/archives?bundleScope=${scope}&bundleId=${encodeURIComponent(id)}`);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const requestId = extractResponseRequestId(response.headers, body);
    throw new Error(extractApiErrorMessage(body, response.status, "读取档案下载权限失败，请重试", requestId));
  }
  return response.json() as Promise<{ canDownload: boolean }>;
}

async function readArchiveBundle(response: Response, fallbackName: string) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const requestId = extractResponseRequestId(response.headers, body);
    throw new Error(extractApiErrorMessage(body, response.status, "打包下载档案失败，请重试", requestId));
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
  return { blob: await response.blob(), fileName };
}

export async function downloadContractArchiveBundle(contractId: string) {
  const response = await apiFetch(`/archives/contracts/${encodeURIComponent(contractId)}/bundle/download`, { method: "POST" });
  return readArchiveBundle(response, "合同档案.zip");
}

export async function downloadProjectArchiveBundle(projectId: string) {
  const response = await apiFetch(`/archives/projects/${encodeURIComponent(projectId)}/bundle/download`, { method: "POST" });
  return readArchiveBundle(response, "项目档案.zip");
}
