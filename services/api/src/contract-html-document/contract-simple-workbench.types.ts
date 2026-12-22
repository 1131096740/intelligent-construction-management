import { createHash } from "node:crypto";
import type { Contract, ContractPartySnapshot, ContractVersion } from "@prisma/client";
import { normalizeContractTypeKey } from "@jiangkong/shared-domain";
import {
  recordValue,
  SIMPLE_CONTRACT_BUSINESS_TYPE_KEYS,
  type SimpleContractBusinessTypeKey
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
export type SimpleContractChangeDirection = "increase" | "decrease" | "unchanged";

export function isSimpleContractChangeDirection(value: unknown): value is SimpleContractChangeDirection {
  return value === "increase" || value === "decrease" || value === "unchanged";
}

export type SimpleContractAmountNature = "fixed" | "uncapped";

export interface SimpleContractForm {
  contractName: string;
  contractNo: string;
  contractTypeKey: SimpleContractBusinessTypeKey;
  contractRelationship?: "in_ledger" | "upward" | "affiliate";
  amountNature?: SimpleContractAmountNature;
  advanceLimitYuan?: number | null;
  changeDirection?: SimpleContractChangeDirection;
  changeAmountDeltaYuan?: string | null;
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

function formatCentsToYuan4(cents: number, negative: boolean): string {
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${negative && abs > 0 ? "-" : ""}${whole}.${frac}00`;
}

export function resolveSimpleChangeDirection(
  form: Pick<SimpleContractForm, "contractTypeKey" | "changeDirection" | "amountYuan">
): SimpleContractChangeDirection | undefined {
  if (form.contractTypeKey !== "change_supplement") return undefined;
  if (isSimpleContractChangeDirection(form.changeDirection)) return form.changeDirection;
  return form.amountYuan != null && Math.round(form.amountYuan * 100) > 0 ? "increase" : "unchanged";
}

export function resolveSimpleChangeDeltaYuan(
  form: Pick<SimpleContractForm, "contractTypeKey" | "changeDirection" | "amountYuan" | "changeAmountDeltaYuan">
): string | null {
  if (form.contractTypeKey !== "change_supplement") return null;
  const direction = resolveSimpleChangeDirection(form) ?? "unchanged";
  if (direction === "unchanged") return "0.0000";
  if (form.amountYuan == null) return null;
  const cents = Math.round(form.amountYuan * 100);
  if (!Number.isSafeInteger(cents) || cents < 0) return null;
  return formatCentsToYuan4(cents, direction === "decrease");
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
  const relationship = source.contractRelationship ?? fallback?.contractRelationship;
  const relForNormalize =
    relationship === "upward"
      ? "upward"
      : relationship === "affiliate"
        ? "outside"
        : relationship === "in_ledger"
          ? "inside"
          : undefined;
  const resolveSimpleTypeKey = (
    raw: unknown
  ): SimpleContractBusinessTypeKey | null => {
    const clean = typeof raw === "string" ? raw.trim() : "";
    if (!clean) return null;
    if (clean === "change_supplement") return "change_supplement";
    if (SIMPLE_CONTRACT_BUSINESS_TYPE_KEYS.includes(clean as SimpleContractBusinessTypeKey)) {
      if (clean === "general_direct_payment" && relForNormalize === "upward") {
        return "other";
      }
      return clean as SimpleContractBusinessTypeKey;
    }
    const normalized = normalizeContractTypeKey(clean, { relationship: relForNormalize });
    return normalized;
  };
  const contractTypeKey: SimpleContractBusinessTypeKey =
    resolveSimpleTypeKey(source.contractTypeKey) ??
    fallback?.contractTypeKey ??
    "other";
  const rawAmountNature = Object.hasOwn(source, "amountNature") ? source.amountNature : fallback?.amountNature;
  const amountNature: SimpleContractAmountNature =
    contractTypeKey !== "change_supplement" && rawAmountNature === "uncapped" ? "uncapped" : "fixed";
  const amount = Object.hasOwn(source, "amountYuan") ? finiteNumber(source.amountYuan) : fallback?.amountYuan;
  let normalizedAmount =
    amountNature === "uncapped"
      ? null
      : amount != null && amount >= 0 && Number.isSafeInteger(Math.round(amount * 100))
        ? amount
        : null;
  const rawAdvanceLimit = Object.hasOwn(source, "advanceLimitYuan")
    ? finiteNumber(source.advanceLimitYuan)
    : fallback?.advanceLimitYuan;
  const normalizedAdvanceLimit =
    amountNature === "uncapped" &&
    rawAdvanceLimit != null &&
    rawAdvanceLimit > 0 &&
    Number.isSafeInteger(Math.round(rawAdvanceLimit * 100))
      ? Math.round(rawAdvanceLimit * 100) / 100
      : null;
  let changeDirection: SimpleContractChangeDirection | undefined;
  let changeAmountDeltaYuan: string | null | undefined;
  if (contractTypeKey === "change_supplement") {
    const explicitDirection = isSimpleContractChangeDirection(source.changeDirection)
      ? source.changeDirection
      : undefined;
    if (explicitDirection) {
      changeDirection = explicitDirection;
    } else if (
      Object.hasOwn(source, "amountYuan") &&
      fallback?.changeDirection === "unchanged" &&
      fallback?.amountYuan == null &&
      normalizedAmount != null &&
      Math.round(normalizedAmount * 100) > 0
    ) {
      changeDirection = "increase";
    } else if (isSimpleContractChangeDirection(fallback?.changeDirection)) {
      changeDirection = fallback.changeDirection;
    } else {
      changeDirection = normalizedAmount != null && Math.round(normalizedAmount * 100) > 0 ? "increase" : "unchanged";
    }
    if (
      changeDirection === "unchanged" &&
      ((explicitDirection === "unchanged" && !(Object.hasOwn(source, "amountYuan") && source.amountYuan === null)) ||
        normalizedAmount !== null)
    ) {
      normalizedAmount = 0;
    }
    changeAmountDeltaYuan = resolveSimpleChangeDeltaYuan({
      contractTypeKey,
      changeDirection,
      amountYuan: normalizedAmount
    });
  }
  return {
    contractName: text("contractName"), contractNo: text("contractNo"),
    contractTypeKey,
    ...(relationship === "in_ledger" || relationship === "upward" || relationship === "affiliate"
      ? { contractRelationship: relationship } : {}),
    ...(amountNature === "uncapped" ? { amountNature: "uncapped" as const } : {}),
    ...(amountNature === "uncapped" && normalizedAdvanceLimit != null ? { advanceLimitYuan: normalizedAdvanceLimit } : {}),
    ...(changeDirection !== undefined ? { changeDirection, changeAmountDeltaYuan: changeAmountDeltaYuan ?? null } : {}),
    partyA: party("partyA"), partyB: party("partyB"),
    amountYuan: normalizedAmount,
    ...Object.fromEntries(formFields.map(field => [field, text(field)])) as Pick<SimpleContractForm, typeof formFields[number]>
  };
}

export interface SimpleFormSource {
  contract: Pick<Contract, "name" | "code" | "temporaryCode" | "companyEntityName" | "companyEntityId" | "counterparty" | "contractTypeKey">;
  version: Pick<ContractVersion, "draftData" | "amountCents" | "amountYuan" | "invoiceType" | "defaultTaxRatePercent" | "changeType" | "signingSubjectType"> & {
    amountLimitType?: string | null;
    settlementMode?: string | null;
  };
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
  const isUncappedVersion = version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped";
  const inferredRelationship = version.signingSubjectType === "affiliate" || basics.relationship === "outside"
    ? "affiliate"
    : version.signingSubjectType === "upward" || basics.relationship === "upward"
      ? "upward"
      : basics.relationship === "inside"
        ? "in_ledger"
        : basics.relationship;
  const relForNormalize =
    inferredRelationship === "upward"
      ? "upward"
      : inferredRelationship === "affiliate"
        ? "outside"
        : "inside";
  const resolvedOriginalType =
    normalizeContractTypeKey(typeof persistedTypeKey === "string" ? persistedTypeKey : null, {
      settlementMode: version.settlementMode ?? null,
      relationship: relForNormalize
    }) ?? "other";
  const legacy = normalizeSimpleForm({
    contractName: draft.contractName ?? contract.name, contractNo: contract.code ?? contract.temporaryCode,
    contractTypeKey: version.changeType === "original" ? resolvedOriginalType : "change_supplement",
    contractRelationship: inferredRelationship,
    ...(isUncappedVersion ? { amountNature: "uncapped" as const } : {}),
    partyA: legacyParty("party_a", {
      name: contract.companyEntityName, companyId: contract.companyEntityId,
      ...(simpleText(selection.name) ? selection : {}), ...(boundBank ? recordValue(bank.values) : {})
    }),
    partyB: legacyParty("party_b", { name: contract.counterparty }),
    amountYuan: isUncappedVersion ? null : (version.amountYuan?.toNumber() ?? (version.amountCents ? Number(version.amountCents) / 100 : null)),
    taxRatePercent: version.defaultTaxRatePercent?.toString(),
    invoiceType: (() => {
      const raw = version.invoiceType?.trim() || "";
      if (!raw) return "";
      const mapped = ({ vat_special: "增值税专用发票", vat_general: "增值税普通发票", none: "无票" } as Record<string, string>)[raw];
      if (mapped) return mapped;
      return /[\u4e00-\u9fff]/u.test(raw) ? raw : "其他发票类型";
    })(),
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
  const storedForm = recordValue(draft[SIMPLE_FORM_KEY]);
  const storedRawType = typeof storedForm.contractTypeKey === "string" ? storedForm.contractTypeKey.trim() : "";
  const storedWithLegacyMode =
    version.changeType === "original" &&
    (storedRawType === "generic" || storedRawType === "generic_contract" || storedRawType === "other")
      ? {
          ...storedForm,
          contractTypeKey:
            normalizeContractTypeKey(storedRawType, {
              settlementMode: version.settlementMode ?? null,
              relationship: relForNormalize
            }) ?? resolvedOriginalType
        }
      : storedForm;
  return normalizeSimpleForm(storedWithLegacyMode, legacy);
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
