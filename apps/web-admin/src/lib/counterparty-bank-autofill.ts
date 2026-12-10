import { onApiMutation, onApiReadCacheClear } from "../api/read-cache";

export const COUNTERPARTY_BANK_AUTOFILL_HINT = "已自动带出往来单位默认账户信息";

export interface CounterpartyBankInfo {
  accountName: string;
  bankName: string;
  bankAccount: string;
  contactName: string;
  contactPhone: string;
}

export interface CounterpartyBankAutoFillTarget {
  accountName?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
}

export type CounterpartyBankFieldKey = keyof CounterpartyBankInfo;

export interface CounterpartyBankAutoFillResult {
  patch: Partial<CounterpartyBankInfo>;
  filledFields: CounterpartyBankFieldKey[];
  skippedFields: CounterpartyBankFieldKey[];
  filledAny: boolean;
  hint: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickFirstText(
  sources: ReadonlyArray<Record<string, unknown> | null>,
  keys: readonly string[]
): string {
  for (const source of sources) {
    if (!source) continue;
    for (const key of keys) {
      const candidate = source[key];
      if (typeof candidate === "string" && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return "";
}

function pickPrimaryChannel(source: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!source) return null;
  const rawChannels = source.channels ?? source.paymentChannels ?? source.bankAccounts;
  if (!Array.isArray(rawChannels) || !rawChannels.length) return null;
  const records = rawChannels.map(asRecord).filter((item): item is Record<string, unknown> => Boolean(item));
  if (!records.length) return null;

  const isBankChannel = (item: Record<string, unknown>) => {
    const type = typeof item.channelType === "string" ? item.channelType : "";
    return !type || type === "bank_transfer" || type === "bank";
  };

  return (
    records.find((item) => item.isPrimary === true && isBankChannel(item)) ??
    records.find((item) => item.isDefault === true && isBankChannel(item)) ??
    records.find((item) => isBankChannel(item) && (item.bankName || item.accountNumber || item.bankAccount || item.bankAccountNo)) ??
    records.find((item) => item.isPrimary === true) ??
    records[0] ??
    null
  );
}

/**
 * 从往来单位详情、版本快照或供应商收款渠道中提取默认收款账户与联系信息。
 */
export function extractCounterpartyBankInfo(source: unknown): CounterpartyBankInfo {
  const root = asRecord(source);
  if (!root) {
    return {
      accountName: "",
      bankName: "",
      bankAccount: "",
      contactName: "",
      contactPhone: ""
    };
  }

  const partyRecord = asRecord(root.party);
  const versions = Array.isArray(root.versions) ? root.versions : [];
  const latestVersion = asRecord(versions[0]);
  const latestSnapshot = asRecord(latestVersion?.snapshot) ?? asRecord(root.snapshot);
  const channel =
    pickPrimaryChannel(latestSnapshot) ??
    pickPrimaryChannel(root) ??
    pickPrimaryChannel(partyRecord);

  const candidates = [channel, latestSnapshot, root, partyRecord];

  const bankName = pickFirstText(candidates, [
    "bankName",
    "openingBank",
    "payeeBankName",
    "counterpartyBankName",
    "defaultBankName"
  ]);
  const bankAccount = pickFirstText(candidates, [
    "bankAccountNo",
    "bankAccount",
    "accountNumber",
    "accountNo",
    "payeeBankAccount",
    "counterpartyBankAccountNo",
    "defaultBankAccount"
  ]);
  const accountName = pickFirstText(candidates, [
    "bankAccountName",
    "accountName",
    "payeeAccountName",
    "counterpartyBankAccountName",
    "defaultAccountName"
  ]);
  const contactName = pickFirstText([latestSnapshot, root, partyRecord], [
    "contactName",
    "counterpartyContactName",
    "primaryContactName"
  ]);
  const contactPhone = pickFirstText([latestSnapshot, root, partyRecord], [
    "contactPhone",
    "counterpartyContactPhone",
    "primaryContactPhone",
    "phone"
  ]);

  return {
    accountName,
    bankName,
    bankAccount,
    contactName,
    contactPhone
  };
}

const BANK_FIELD_KEYS: readonly CounterpartyBankFieldKey[] = [
  "accountName",
  "bankName",
  "bankAccount",
  "contactName",
  "contactPhone"
];

/**
 * 仅自动填充当前仍为空的字段，绝不静默覆盖用户已手工填写的账户或联系信息。
 */
export function applyCounterpartyBankAutoFill(
  current: CounterpartyBankAutoFillTarget,
  incoming: Partial<CounterpartyBankInfo>,
  allowedFields: readonly CounterpartyBankFieldKey[] = BANK_FIELD_KEYS
): CounterpartyBankAutoFillResult {
  const patch: Partial<CounterpartyBankInfo> = {};
  const filledFields: CounterpartyBankFieldKey[] = [];
  const skippedFields: CounterpartyBankFieldKey[] = [];

  for (const field of allowedFields) {
    const incomingValue = typeof incoming[field] === "string" ? incoming[field]!.trim() : "";
    if (!incomingValue) continue;
    const currentValue = typeof current[field] === "string" ? current[field]!.trim() : "";
    if (!currentValue) {
      patch[field] = incomingValue;
      filledFields.push(field);
    } else if (currentValue !== incomingValue) {
      skippedFields.push(field);
    }
  }

  const filledAny = filledFields.length > 0;
  return {
    patch,
    filledFields,
    skippedFields,
    filledAny,
    hint: filledAny ? COUNTERPARTY_BANK_AUTOFILL_HINT : ""
  };
}

function normalizePartyName(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .replace(/\s+/gu, "")
    .replace(/（/gu, "(")
    .replace(/）/gu, ")")
    .toLowerCase();
}

/**
 * 判断收款银行户名与签约/往来单位名称是否存在不一致，用于温和核对提醒防转错账。
 */
export function isPayeeAccountNameMismatch(
  counterpartyName: string | null | undefined,
  accountName: string | null | undefined
): boolean {
  const normalizedParty = normalizePartyName(counterpartyName);
  const normalizedAccount = normalizePartyName(accountName);
  if (!normalizedParty || !normalizedAccount) return false;
  return normalizedParty !== normalizedAccount;
}

const partyBankCache = new Map<string, CounterpartyBankInfo>();
let partyBankCacheEpoch = 0;

export function clearCounterpartyBankCache() {
  partyBankCacheEpoch += 1;
  partyBankCache.clear();
}

onApiReadCacheClear(clearCounterpartyBankCache);
onApiMutation((pathname) => {
  if (pathname.startsWith("/business-parties")) {
    clearCounterpartyBankCache();
  }
});

export async function fetchCounterpartyBankInfo(
  partyId: string,
  fetcher?: (id: string) => Promise<unknown>
): Promise<CounterpartyBankInfo> {
  const normalizedId = partyId.trim();
  if (!normalizedId) {
    return extractCounterpartyBankInfo(null);
  }
  const cached = partyBankCache.get(normalizedId);
  if (cached) {
    return { ...cached };
  }
  const requestEpoch = partyBankCacheEpoch;
  try {
    const load =
      fetcher ??
      (async (id: string) => {
        const mod = await import("../api/contract-workbench.api");
        return mod.getBusinessParty(id);
      });
    const detail = await load(normalizedId);
    const info = extractCounterpartyBankInfo(detail);
    if (requestEpoch === partyBankCacheEpoch) {
      partyBankCache.set(normalizedId, info);
    }
    return { ...info };
  } catch {
    return extractCounterpartyBankInfo(null);
  }
}
