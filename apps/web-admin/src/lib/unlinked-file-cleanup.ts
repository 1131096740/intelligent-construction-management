import {
  deleteUnlinkedPrivateFile,
  getPrivateFileDownloadTicketCapability,
  type DiscardUnlinkedPrivateFileResult
} from "../api/private-file.api";

async function discardUnlinkedPrivateFileCoreWithCapability(
  fileId: string
): Promise<DiscardUnlinkedPrivateFileResult> {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "discard_unbound_private_file"
  );
  if (!operationAllowed) {
    throw new Error("当前附件已绑定业务或无权直接清理");
  }
  return deleteUnlinkedPrivateFile(fileId);
}

/**
 * 静默清理尚未绑定业务/草稿的本人临时上传文件：
 * 先经 GET /files/:fileId/download-ticket-capability 做服务端能力预检，
 * 仅当服务端明确返回 discard_unbound_private_file 时才执行 DELETE /files/:fileId，
 * 任何拒绝或网络异常均静默兜底，绝不阻塞前端移除/关窗体验。
 */
export async function discardUnlinkedPrivateFileWithCapability(
  fileId: string | undefined | null
): Promise<DiscardUnlinkedPrivateFileResult | null> {
  const trimmed = fileId?.trim();
  if (!trimmed) return null;
  try {
    return await discardUnlinkedPrivateFileCoreWithCapability(trimmed);
  } catch {
    return null;
  }
}
