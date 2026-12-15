import {
  businessAmountToPaymentCents,
  normalizeExternalLoanBorrowerName,
  tryBuildEmployeeLoanBorrowerKey
} from "@jiangkong/shared-domain";
import type { ExternalLoanBorrowerOption } from "../api/expense-claim.api";
import { centsTextToYuanText } from "./money";

export interface ExternalLoanBorrowerAutoCompleteOption {
  text: string;
  label: string;
  borrower: ExternalLoanBorrowerOption;
}

export interface ExternalLoanOffsetPreview {
  borrowerName: string;
  availableOffsetAmountCents: string;
  requestedAmountCents: string | null;
  estimatedOffsetAmountCents: string;
  estimatedPayableAmountCents: string;
}

function parseNonNegativeCents(raw: string | null | undefined): bigint {
  if (!raw) return 0n;
  try {
    const parsed = BigInt(raw);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

export function maskBorrowerPhone(phone: string | null | undefined): string {
  const trimmed = phone?.trim() ?? "";
  if (!trimmed) return "";
  if (/^1\d{10}$/u.test(trimmed)) {
    return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
  }
  return trimmed;
}

export function formatExternalLoanBorrowerOptionLabel(
  borrower: ExternalLoanBorrowerOption
): string {
  const meta: string[] = [];
  const maskedPhone = maskBorrowerPhone(borrower.phone);
  if (maskedPhone) meta.push(maskedPhone);
  const balanceCents = parseNonNegativeCents(borrower.totalBalanceAmountCents);
  if (balanceCents > 0n) {
    meta.push(`未清备用金 ¥${centsTextToYuanText(balanceCents.toString())}`);
  }
  if (!meta.length) return borrower.name;
  return `${borrower.name}（${meta.join(" · ")}）`;
}

export function buildExternalLoanBorrowerAutoCompleteOptions(
  borrowers: ReadonlyArray<ExternalLoanBorrowerOption> | undefined
): ExternalLoanBorrowerAutoCompleteOption[] {
  if (!borrowers?.length) return [];
  return borrowers.map((borrower) => ({
    text: borrower.name,
    label: formatExternalLoanBorrowerOptionLabel(borrower),
    borrower
  }));
}

export function filterExternalLoanBorrowerOption(
  keyword: string,
  option: ExternalLoanBorrowerAutoCompleteOption
): boolean {
  const normalizedKeyword = normalizeExternalLoanBorrowerName(keyword).toLowerCase();
  if (!normalizedKeyword) return true;
  const normalizedName = normalizeExternalLoanBorrowerName(option.borrower.name).toLowerCase();
  const rawPhone = (option.borrower.phone ?? "").trim().toLowerCase();
  const label = option.label.toLowerCase();
  return (
    normalizedName.includes(normalizedKeyword) ||
    rawPhone.includes(normalizedKeyword) ||
    label.includes(normalizedKeyword)
  );
}

export function findExternalLoanBorrowerByName(
  borrowers: ReadonlyArray<ExternalLoanBorrowerOption> | undefined,
  rawName: string | null | undefined
): ExternalLoanBorrowerOption | null {
  if (!borrowers?.length) return null;
  const keyResult = tryBuildEmployeeLoanBorrowerKey({ externalName: rawName });
  if (!keyResult) return null;
  const byKey = borrowers.find((item) => item.borrowerKey === keyResult.borrowerKey);
  if (byKey) return byKey;
  const normalized = keyResult.normalizedName ?? normalizeExternalLoanBorrowerName(rawName);
  return (
    borrowers.find(
      (item) => normalizeExternalLoanBorrowerName(item.name) === normalized
    ) ?? null
  );
}

export function findSameNameSystemUser<T extends { id: string; name: string }>(
  users: ReadonlyArray<T> | undefined,
  rawName: string | null | undefined
): T | null {
  if (!users?.length) return null;
  const normalized = normalizeExternalLoanBorrowerName(rawName);
  if (!normalized) return null;
  return (
    users.find((user) => normalizeExternalLoanBorrowerName(user.name) === normalized) ??
    null
  );
}

export function computeExternalLoanOffsetPreview(params: {
  borrowers: ReadonlyArray<ExternalLoanBorrowerOption> | undefined;
  externalName: string | null | undefined;
  projectId: string | null | undefined;
  companyEntityId: string | null | undefined;
  requestedAmountYuan: string | null | undefined;
}): ExternalLoanOffsetPreview | null {
  const borrower = findExternalLoanBorrowerByName(params.borrowers, params.externalName);
  if (!borrower) return null;

  const projectId = params.projectId?.trim() ?? "";
  const companyEntityId = params.companyEntityId?.trim() ?? "";
  const targetScopes = new Set<string>(
    projectId
      ? [`project:${projectId}`]
      : ["general", ...(companyEntityId ? [`company:${companyEntityId}`] : [])]
  );

  let availableOffsetCents = 0n;
  for (const scope of borrower.scopes ?? []) {
    if (!targetScopes.has(scope.scopeKey)) continue;
    availableOffsetCents += parseNonNegativeCents(scope.availableOffsetAmountCents);
  }
  if (availableOffsetCents <= 0n) return null;

  let requestedCents = 0n;
  const rawYuan = params.requestedAmountYuan?.trim() ?? "";
  if (rawYuan) {
    try {
      const paymentCents = businessAmountToPaymentCents(rawYuan);
      const parsed = paymentCents ? BigInt(paymentCents) : 0n;
      if (parsed > 0n) requestedCents = parsed;
    } catch {
      requestedCents = 0n;
    }
  }

  const estimatedOffsetCents =
    requestedCents > 0n
      ? requestedCents < availableOffsetCents
        ? requestedCents
        : availableOffsetCents
      : 0n;
  const estimatedPayableCents =
    requestedCents > 0n ? requestedCents - estimatedOffsetCents : 0n;

  return {
    borrowerName: borrower.name,
    availableOffsetAmountCents: availableOffsetCents.toString(),
    requestedAmountCents: requestedCents > 0n ? requestedCents.toString() : null,
    estimatedOffsetAmountCents: estimatedOffsetCents.toString(),
    estimatedPayableAmountCents: estimatedPayableCents.toString()
  };
}
