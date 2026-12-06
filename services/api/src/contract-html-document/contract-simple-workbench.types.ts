import { createHash } from "node:crypto";
import type { Contract, ContractPartySnapshot, ContractVersion } from "@prisma/client";
import {
  isContractHtmlTemplateKey, recordValue, type ContractHtmlTemplateKey
} from "./contract-html-document.types";

import type { NotionBillDocument } from "@jiangkong/shared-domain";
export { defaultNotionBillDocument, normalizeNotionBill } from "@jiangkong/shared-domain";
export type { NotionBillDocument, NotionBillSystemKey } from "@jiangkong/shared-domain";

export interface SimpleContractPartyInput {
  companyId?: string | null;
  name: string;
  unifiedSocialCreditCode?: string;
  legalRepresentative?: string;
  authorizedAgentName?: string;
  address?: string;
  paymentBank?: string;
  paymentAccount?: string;
  contactName?: string;
  contactPhone?: string;
  bankName?: string;
  bankAccountName?: string;
  bankAccountNo?: string;
}
export interface SimpleContractForm {
  contractName: string;
  contractNo: string;
  contractTypeKey: ContractHtmlTemplateKey;
  contractRelationship?: "in_ledger" | "upward" | "affiliate";
  partyA: SimpleContractPartyInput;
  partyB: SimpleContractPartyInput;
  amountYuan: number | null;
  taxRatePercent: string;
  invoiceType: string;
  pricingMode: string;
  signDate: string;
  startDate: string;
  endDate: string;
  deliveryLocation: string;
  qualityRequirement: string;
  settlementMethod: string;
  paymentTermsText: string;
  extraClausesText: string;
}

export const SIMPLE_FORM_KEY = "simpleForm";
export const NOTION_BILL_KEY = "notionBill";
export const QUALIFICATION_FILES_KEY = "simpleQualificationFileIds";
export const SIMPLE_SCAN_FILES_KEY = "richCounterpartySignedFileIds";
export const SIMPLE_EDITABLE_STATUSES = ["draft"];

const partyFields = [
  "unifiedSocialCreditCode", "legalRepresentative", "authorizedAgentName", "address", "paymentBank", "paymentAccount",
  "contactName", "contactPhone", "bankName", "bankAccountName", "bankAccountNo"
] as const;
const formFields = [
  "taxRatePercent", "invoiceType", "pricingMode", "signDate", "startDate", "endDate",
  "deliveryLocation", "qualityRequirement", "settlementMethod", "paymentTermsText", "extraClausesText"
] as const;

export function simpleText(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\r\n?/gu, "\n") : "";
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== "number" && !(typeof value === "string" && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.trim()))) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function normalizeSimpleForm(input: unknown, fallback?: SimpleContractForm): SimpleContractForm {
  const source = recordValue(input);
  const text = (key: keyof SimpleContractForm) => Object.hasOwn(source, key) ? simpleText(source[key]) : simpleText(fallback?.[key]);
  const party = (key: "partyA" | "partyB"): SimpleContractPartyInput => {
    const item = recordValue(source[key]);
    const base = !Object.hasOwn(item, "name") || simpleText(item.name) === fallback?.[key].name ? fallback?.[key] : undefined;
    const read = (field: keyof SimpleContractPartyInput) => Object.hasOwn(item, field) ? simpleText(item[field]) : simpleText(base?.[field]);
    const companyId = Object.hasOwn(item, "companyId") ? simpleText(item.companyId) || null : base?.companyId;
    const normalized: SimpleContractPartyInput = { name: read("name") };
    if (companyId !== undefined) normalized.companyId = companyId;
    for (const field of partyFields) {
      const value = read(field);
      if (value) normalized[field] = value;
    }
    return normalized;
  };
  const rawTypeKey = source.contractTypeKey === "generic_contract" ? "generic" : source.contractTypeKey;
  const relationship = source.contractRelationship ?? fallback?.contractRelationship;
  const amount = Object.hasOwn(source, "amountYuan") ? finiteNumber(source.amountYuan) : fallback?.amountYuan;
  return {
    contractName: text("contractName"), contractNo: text("contractNo"),
    contractTypeKey: isContractHtmlTemplateKey(rawTypeKey) ? rawTypeKey : fallback?.contractTypeKey ?? "generic",
    ...(relationship === "in_ledger" || relationship === "upward" || relationship === "affiliate"
      ? { contractRelationship: relationship } : {}),
    partyA: party("partyA"), partyB: party("partyB"),
    amountYuan: amount != null && amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)) ? amount : null,
    ...Object.fromEntries(formFields.map(field => [field, text(field)])) as Pick<SimpleContractForm, typeof formFields[number]>
  };
}

export interface SimpleFormSource {
  contract: Pick<Contract, "name" | "code" | "temporaryCode" | "companyEntityName" | "companyEntityId" | "counterparty" | "contractTypeKey">;
  version: Pick<ContractVersion, "draftData" | "amountCents" | "amountYuan" | "invoiceType" | "defaultTaxRatePercent" | "changeType" | "signingSubjectType">;
  parties: Pick<ContractPartySnapshot, "roleKey" | "snapshot">[];
  paymentText?: string;
}

export function readSimpleForm({ contract, version, parties, paymentText }: SimpleFormSource): SimpleContractForm {
  const draft = recordValue(version.draftData);
  const basics = recordValue(draft.contractBasics);
  const fields = { ...draft, ...recordValue(draft.fieldValues) };
  const selection = recordValue(draft.companyEntitySelection);
  const bank = recordValue(draft.companyBankBinding);
  const boundBank = bank.companyEntityId === selection.id &&
    (bank.companyEntityVersionId ? bank.companyEntityVersionId === selection.versionId : bank.companyEntityVersionNo === selection.versionNo);
  const legacyParty = (role: string, defaultParty: Record<string, unknown>) => {
    const snapshot = { ...defaultParty, ...recordValue(parties.find(party => party.roleKey === role)?.snapshot) };
    return {
      ...snapshot, contactName: snapshot.contactName ?? snapshot.contactPerson,
      unifiedSocialCreditCode: snapshot.unifiedSocialCreditCode ?? snapshot.creditCode,
      address: snapshot.address ?? snapshot.registeredAddress,
      bankName: snapshot.bankName ?? snapshot.openingBank, bankAccountNo: snapshot.bankAccountNo ?? snapshot.bankAccount
    };
  };
  const persistedTypeKey = basics.businessType ?? contract.contractTypeKey;
  const legacy = normalizeSimpleForm({
    contractName: draft.contractName ?? contract.name, contractNo: contract.code ?? contract.temporaryCode,
    contractTypeKey: version.changeType === "original"
      ? (persistedTypeKey === "generic_contract" ? "generic" : persistedTypeKey)
      : "change_supplement",
    contractRelationship: version.signingSubjectType === "affiliate" || basics.relationship === "outside" ? "affiliate"
      : basics.relationship === "inside" ? "in_ledger" : basics.relationship,
    partyA: legacyParty("party_a", {
      name: contract.companyEntityName, companyId: contract.companyEntityId,
      ...(simpleText(selection.name) ? selection : {}), ...(boundBank ? recordValue(bank.values) : {})
    }),
    partyB: legacyParty("party_b", { name: contract.counterparty }),
    amountYuan: version.amountYuan?.toNumber() ?? (version.amountCents ? Number(version.amountCents) / 100 : null),
    taxRatePercent: version.defaultTaxRatePercent?.toString(),
    invoiceType: { vat_special: "增值税专用发票", vat_general: "增值税普通发票", none: "无票" }[version.invoiceType ?? ""] ?? version.invoiceType,
    pricingMode: fields.pricingMode,
    signDate: fields.changeSigningDate ?? fields.signingDate ?? fields.signedOn ?? fields.signDate,
    startDate: fields.startDate ?? fields.rentalStartDate ?? fields.plannedStartDate,
    endDate: fields.endDate ?? fields.rentalEndDate ?? fields.plannedEndDate,
    deliveryLocation: fields.deliveryLocation ?? fields.useLocation ?? fields.constructionLocation ?? fields.workLocation,
    qualityRequirement: fields.qualityRequirement ?? fields.qualityStandard,
    settlementMethod: basics.settlementText ?? fields.settlementText ?? fields.settlementMethod,
    paymentTermsText: paymentText || fields.paymentTermsText,
    extraClausesText: fields.extraClausesText ?? fields.specialNotes ?? fields.specialAgreement ?? fields.specialTerms
  });
  return normalizeSimpleForm(draft[SIMPLE_FORM_KEY], legacy);
}

export interface SimpleQualificationSourceRef {
  id: string;
  originalName: string;
  contentSha256: string | null;
}

export function computeSimpleSourceSha256(
  form: SimpleContractForm,
  bill: NotionBillDocument,
  qualificationFiles: readonly SimpleQualificationSourceRef[] = []
) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1)
        .map(([key, item]) => [key, canonical(item)]));
    }
    return value;
  };
  const payload = qualificationFiles.length
    ? [form, bill, qualificationFiles.map(file => [file.id, file.originalName, file.contentSha256])]
    : [form, bill];
  return createHash("sha256").update(JSON.stringify(canonical(payload))).digest("hex");
}

export function simpleFileIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))] : [];
}

export function simpleContractPdfName(contractName: string, label: "合同正文" | "合同审批单") {
  const basename = contractName.replace(/[<>:"/\\|?*\p{Control}\p{Format}\p{Surrogate}]/gu, " ").trim();
  return `《${Array.from(basename || "合同").slice(0, 100).join("")}》-${label}.pdf`;
}
