import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";

export async function downloadOutboundLoanFileWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1] = {},
  delivery?: Parameters<typeof downloadPrivateFileByTicket>[2],
  options?: Parameters<typeof downloadPrivateFileByTicket>[3]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId, options);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) {
    throw new Error("当前账号无权下载该对外出借附件");
  }
  return downloadPrivateFileByTicket(fileId, body, delivery, options);
}
