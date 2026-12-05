export const CONTRACT_RICH_BODY_OBJECT_ROOT = "uploads/contract-rich-body/";

export function contractRichBodyObjectPrefix(versionId: string) {
  return `${CONTRACT_RICH_BODY_OBJECT_ROOT}${versionId}/`;
}

export function isContractRichBodyObjectKey(key: string) {
  return key.startsWith(CONTRACT_RICH_BODY_OBJECT_ROOT);
}
