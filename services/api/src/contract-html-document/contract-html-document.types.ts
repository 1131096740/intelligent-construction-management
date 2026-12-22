export const CONTRACT_HTML_TEMPLATE_KEYS = [
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "generic",
  "change_supplement"
] as const;

export const SIMPLE_CONTRACT_BUSINESS_TYPE_KEYS = [
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_direct_payment",
  "change_supplement"
] as const;

export const RICH_BODY_KEY = "richBodyDocument";
export const RICH_BODY_MAX_LENGTH = 500_000;

export type ContractHtmlTemplateKey = (typeof CONTRACT_HTML_TEMPLATE_KEYS)[number];
export type SimpleContractBusinessTypeKey =
  (typeof SIMPLE_CONTRACT_BUSINESS_TYPE_KEYS)[number];

export function resolveContractHtmlTemplateKey(
  value: string | null | undefined
): ContractHtmlTemplateKey {
  switch (value?.trim()) {
    case "material_purchase":
    case "equipment_rental":
    case "labor_subcontract":
    case "professional_subcontract":
    case "generic":
    case "change_supplement":
      return value.trim() as ContractHtmlTemplateKey;
    default:
      return "generic";
  }
}

export interface ContractRichTemplateContent {
  title: string;
  introduction: string;
  clauses: readonly (readonly [string, string])[];
  signatureNote: string;
}

export interface ContractRichBodyDocument {
  schemaVersion: 1;
  templateKey: ContractHtmlTemplateKey;
  title: string;
  html: string;
  plainTextExcerpt: string;
  sourceFormSha256: string;
  contentSha256: string;
  revision: number;
  pdfFileId: string | null;
  pdfSha256: string | null;
  pdfFileName: string | null;
  pdfSizeBytes: number | null;
  generatedAt: string;
  updatedAt: string;
  updatedByUserId: string;
}

export function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function isContractHtmlTemplateKey(value: unknown): value is ContractHtmlTemplateKey {
  return CONTRACT_HTML_TEMPLATE_KEYS.some((key) => key === value);
}

const SHA256 = /^[a-f0-9]{64}$/u;

export function readRichBodyDocument(draftData: unknown): ContractRichBodyDocument | null {
  const doc = recordValue(recordValue(draftData)[RICH_BODY_KEY]);
  if (
    doc.schemaVersion !== 1 || !isContractHtmlTemplateKey(doc.templateKey) ||
    typeof doc.title !== "string" || typeof doc.html !== "string" ||
    typeof doc.plainTextExcerpt !== "string" ||
    typeof doc.sourceFormSha256 !== "string" || !SHA256.test(doc.sourceFormSha256) ||
    typeof doc.contentSha256 !== "string" || !SHA256.test(doc.contentSha256) ||
    typeof doc.revision !== "number" || !Number.isSafeInteger(doc.revision) || doc.revision < 1 ||
    typeof doc.generatedAt !== "string" || typeof doc.updatedAt !== "string" || typeof doc.updatedByUserId !== "string"
  ) return null;
  const cache = typeof doc.pdfFileId === "string" && doc.pdfFileId.length > 0 &&
    typeof doc.pdfSha256 === "string" && SHA256.test(doc.pdfSha256) &&
    typeof doc.pdfFileName === "string" &&
    typeof doc.pdfSizeBytes === "number" && Number.isSafeInteger(doc.pdfSizeBytes) && doc.pdfSizeBytes > 0
    ? { pdfFileId: doc.pdfFileId, pdfSha256: doc.pdfSha256, pdfFileName: doc.pdfFileName, pdfSizeBytes: doc.pdfSizeBytes }
    : { pdfFileId: null, pdfSha256: null, pdfFileName: null, pdfSizeBytes: null };
  return {
    schemaVersion: 1, templateKey: doc.templateKey, title: doc.title, html: doc.html,
    plainTextExcerpt: doc.plainTextExcerpt, sourceFormSha256: doc.sourceFormSha256,
    contentSha256: doc.contentSha256, revision: doc.revision, ...cache,
    generatedAt: doc.generatedAt, updatedAt: doc.updatedAt, updatedByUserId: doc.updatedByUserId
  };
}

export function withoutRichBodyDocument(draftData: unknown): unknown {
  const draft = recordValue(draftData);
  if (!Object.hasOwn(draft, RICH_BODY_KEY)) return draftData;
  const copy = { ...draft };
  delete copy[RICH_BODY_KEY];
  return copy;
}
