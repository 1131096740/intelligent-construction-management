import type { PrismaService } from "../database/prisma.service";

export interface InvoiceLedgerDependencies {
  readonly globalInvoiceCapabilities: (actorUserId: string) => Promise<{ create: boolean; correct: boolean }>;
  readonly prisma: PrismaService;
}

export const CURRENT_CONFIRMATION_STATUSES = ["pending_review", "confirmed"] as const;

export const INVOICE_RECORD_SOURCE_BUSINESS_TYPE = "spot_procurement";

export function dateOnlyText(value: Date) {
  return value.toISOString().slice(0, 10);
}

export function sumBigInt(values: Iterable<bigint>) {
  let result = 0n;
  for (const value of values) result += value;
  return result;
}

export function isoText(value: Date | null) {
  return value?.toISOString() ?? null;
}
