export interface JgLedgerCardTab {
  value: string;
  label: string;
  count?: number;
}

export type JgLedgerTableWidthMode = "auto" | "standard" | "wide" | "workspace-wide";

export interface JgLedgerCardProps {
  /** Optional queue/status tabs; when present, title becomes sr-only to eliminate duplicate heading nesting */
  tabs?: readonly JgLedgerCardTab[];
  activeTab?: string;
  title?: string;
  countText?: string;
  tableWidthMode?: JgLedgerTableWidthMode;
  ariaLabel?: string;
  loading?: boolean;
  /** When false (or omitted while loading is true), render skeleton placeholders instead of empty/zero content */
  hasData?: boolean;
  skeletonVariant?: "table" | "cards";
  skeletonRows?: number;
}

let ledgerCardIdSeed = 0;

export function nextLedgerCardHeadingId(): string {
  ledgerCardIdSeed += 1;
  return `jg-ledger-card-title-${ledgerCardIdSeed}`;
}
