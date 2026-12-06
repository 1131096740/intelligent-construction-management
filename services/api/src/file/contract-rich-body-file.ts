export const CONTRACT_RICH_BODY_OBJECT_ROOT = "uploads/contract-rich-body/";

export function contractRichBodyObjectPrefix(versionId: string) {
  return `${CONTRACT_RICH_BODY_OBJECT_ROOT}${versionId}/`;
}

export function isContractRichBodyObjectKey(key: string | undefined) {
  return key?.startsWith(CONTRACT_RICH_BODY_OBJECT_ROOT) === true;
}

export const CONTRACT_COUNTERPARTY_SCAN_SLOT = "counterparty_signed";
export const CONTRACT_COUNTERPARTY_SCAN_LIMIT = 20;
export const CONTRACT_COUNTERPARTY_SCAN_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

export function contractCounterpartyScanObjectPrefix(versionId: string) {
  return `uploads/contract-counterparty-scan/${versionId}/`;
}

export function isContractCounterpartyScan(mimeType: string, buffer: Buffer) {
  if (mimeType === "application/pdf") return buffer.subarray(0, 5).toString("latin1") === "%PDF-";
  if (mimeType === "image/jpeg") return buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (mimeType === "image/png") return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return mimeType === "image/webp" && buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
    buffer.subarray(8, 12).toString("latin1") === "WEBP";
}

export const CONTRACT_SIMPLE_QUALIFICATION_SLOT = "simple_qualification";
const CONTRACT_QUALIFICATION_ROOT = "uploads/contract-qualification/";

export function contractQualificationObjectPrefix(versionId: string) {
  return `${CONTRACT_QUALIFICATION_ROOT}${versionId}/`;
}

export function isContractQualificationObjectKey(key: string | undefined) {
  return key?.startsWith(CONTRACT_QUALIFICATION_ROOT) === true;
}
