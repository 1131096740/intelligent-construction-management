import { createHash } from "node:crypto";
import { Prisma, type Contract, type ContractPartySnapshot, type ContractVersion } from "@prisma/client";
import {
  isContractHtmlTemplateKey, recordValue, type ContractHtmlTemplateKey
} from "./contract-html-document.types";

export type NotionBillColumnType = "text" | "number" | "select" | "multi_select";
export type NotionBillSystemKey = "name" | "spec" | "unit" | "quantity" | "unitPrice" | "amount" | "remark";
export interface NotionBillColumn {
  id: string;
  name: string;
  type: NotionBillColumnType;
  options?: string[];
  width?: number;
  locked?: boolean;
  systemKey?: NotionBillSystemKey;
}
export interface NotionBillRow {
  id: string;
  cells: Record<string, string | number | string[]>;
  amountManual?: boolean;
}
export interface NotionBillDocument {
  columns: NotionBillColumn[];
  rows: NotionBillRow[];
  totalAmountYuan: number;
}
export interface SimpleContractPartyInput {
  companyId?: string | null;
  name: string;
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
export const SIMPLE_EDITABLE_STATUSES = ["draft", "rejected", "withdrawn"];

const systemColumns: readonly [NotionBillSystemKey, string, NotionBillColumnType][] = [
  ["name", "名称", "text"], ["spec", "规格型号", "text"], ["unit", "单位", "text"],
  ["quantity", "数量", "number"], ["unitPrice", "单价(元)", "number"],
  ["amount", "金额(元)", "number"], ["remark", "备注", "text"]
];
const columnTypes = new Set(["text", "number", "select", "multi_select"]);
const invalidIds = new Set(["__proto__", "prototype", "constructor"]);
const partyFields = ["contactName", "contactPhone", "bankName", "bankAccountName", "bankAccountNo"] as const;
const formFields = [
  "taxRatePercent", "invoiceType", "pricingMode", "signDate", "startDate", "endDate",
  "deliveryLocation", "qualityRequirement", "settlementMethod", "paymentTermsText", "extraClausesText"
] as const;

export function simpleText(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\r\n?/gu, "\n") : "";
}

export function defaultNotionBillDocument(): NotionBillDocument {
  return {
    columns: systemColumns.map(([id, name, type]) => ({ id, name, type, systemKey: id, locked: true })),
    rows: [], totalAmountYuan: 0
  };
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== "number" && !(typeof value === "string" && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.trim()))) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function notionBillAmountCents(value: number, unitPrice = 1) {
  const cents = new Prisma.Decimal(value).times(unitPrice).times(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
  return Number.isSafeInteger(cents) ? cents : 0;
}

function normalizeCell(value: unknown, type: NotionBillColumnType) {
  if (type === "number") return finiteNumber(value);
  if (type === "multi_select") return Array.isArray(value) ? [...new Set(value.map(simpleText).filter(Boolean))] : undefined;
  if (typeof value === "string" || typeof value === "number" && Number.isFinite(value)) return String(value).trim();
}

function uniqueId(preferred: string, base: string, used: Set<string>) {
  let id = preferred && !invalidIds.has(preferred) && !used.has(preferred) ? preferred : base;
  for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
  used.add(id);
  return id;
}

export function normalizeNotionBill(input: unknown): NotionBillDocument {
  const raw = recordValue(input);
  const rawColumns = Array.isArray(raw.columns) ? raw.columns.map(recordValue) : [];
  const claimed = new Set<string>();
  const used = new Set(systemColumns.map(([id]) => String(id)));
  const bindings = defaultNotionBillDocument().columns.map(column => {
    const incoming = rawColumns.find(item => !claimed.has(simpleText(item.id)) &&
      (item.systemKey === column.systemKey || !item.systemKey && item.id === column.id));
    const sourceId = simpleText(incoming?.id) || column.id;
    claimed.add(sourceId);
    return { column, sourceId };
  });
  rawColumns.forEach((item, index) => {
    const sourceId = simpleText(item.id);
    const name = simpleText(item.name);
    if (!sourceId || invalidIds.has(sourceId) || claimed.has(sourceId) || !name || item.systemKey) return;
    claimed.add(sourceId);
    const type = columnTypes.has(String(item.type)) ? item.type as NotionBillColumnType : "text";
    const options = Array.isArray(item.options) ? [...new Set(item.options.map(simpleText).filter(Boolean))] : [];
    const width = finiteNumber(item.width);
    const column: NotionBillColumn = {
      id: uniqueId(sourceId, `column-${index + 1}`, used), name, type,
      ...(options.length && (type === "select" || type === "multi_select") ? { options } : {}),
      ...(width !== undefined && width > 0 ? { width } : {})
    };
    bindings.push({ column, sourceId });
  });

  const rowIds = new Set<string>();
  let totalCents = 0n;
  const rows = (Array.isArray(raw.rows) ? raw.rows : []).flatMap((value, index): NotionBillRow[] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const row = recordValue(value);
    const values = recordValue(row.cells);
    const cells: NotionBillRow["cells"] = {};
    for (const { column, sourceId } of bindings) {
      if (!Object.hasOwn(values, sourceId)) continue;
      const cell = normalizeCell(values[sourceId], column.type);
      if (cell !== undefined) cells[column.id] = cell;
    }
    const amountManual = row.amountManual === true;
    const cents = amountManual ? notionBillAmountCents(Number(cells.amount ?? 0)) :
      notionBillAmountCents(Number(cells.quantity ?? 0), Number(cells.unitPrice ?? 0));
    cells.amount = cents / 100;
    totalCents += BigInt(cents);
    return [{
      id: uniqueId(simpleText(row.id), `row-${index + 1}`, rowIds), cells,
      ...(amountManual ? { amountManual } : {})
    }];
  });
  return { columns: bindings.map(({ column }) => column), rows, totalAmountYuan: Number(totalCents) / 100 };
}

export function normalizeSimpleForm(input: unknown, fallback?: SimpleContractForm): SimpleContractForm {
  const source = recordValue(input);
  const text = (key: keyof SimpleContractForm) => Object.hasOwn(source, key) ? simpleText(source[key]) : simpleText(fallback?.[key]);
  const party = (key: "partyA" | "partyB"): SimpleContractPartyInput => {
    const item = recordValue(source[key]);
    const base = fallback?.[key];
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
  const key = source.contractTypeKey;
  const relationship = source.contractRelationship ?? fallback?.contractRelationship;
  const amount = Object.hasOwn(source, "amountYuan") ? finiteNumber(source.amountYuan) : fallback?.amountYuan;
  return {
    contractName: text("contractName"), contractNo: text("contractNo"),
    contractTypeKey: isContractHtmlTemplateKey(key) ? key : fallback?.contractTypeKey ?? "generic",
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
      bankName: snapshot.bankName ?? snapshot.openingBank, bankAccountNo: snapshot.bankAccountNo ?? snapshot.bankAccount
    };
  };
  const legacy = normalizeSimpleForm({
    contractName: draft.contractName ?? contract.name, contractNo: contract.code ?? contract.temporaryCode,
    contractTypeKey: version.changeType === "original" ? basics.businessType ?? contract.contractTypeKey : "change_supplement",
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

export function computeSimpleSourceSha256(form: SimpleContractForm, bill: NotionBillDocument) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1)
        .map(([key, item]) => [key, canonical(item)]));
    }
    return value;
  };
  return createHash("sha256").update(JSON.stringify(canonical([form, bill]))).digest("hex");
}

export function simpleFileIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))] : [];
}

export function simpleContractPdfName(contractName: string, label: "合同正文" | "合同审批单") {
  const basename = contractName.replace(/[<>:"/\\|?*\p{Control}\p{Format}\p{Surrogate}]/gu, " ").trim();
  return `《${Array.from(basename || "合同").slice(0, 100).join("")}》-${label}.pdf`;
}
