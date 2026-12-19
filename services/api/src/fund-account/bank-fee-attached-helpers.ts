import { BadRequestException } from "@nestjs/common";
import { type BankFeeAllocationAdjustmentInput } from "@jiangkong/shared-domain";

const PG_BIGINT_MAX = 9223372036854775807n;

export function parseOptionalAttachedBankFeeCents(
  raw: string | bigint | null | undefined
): bigint {
  if (raw === undefined || raw === null) {
    return 0n;
  }
  let cents: bigint;
  if (typeof raw === "bigint") {
    cents = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return 0n;
    if (!/^-?\d+$/u.test(trimmed)) {
      throw new BadRequestException("随单银行手续费金额格式不正确，请填写有效金额（元）");
    }
    cents = BigInt(trimmed);
  } else {
    throw new BadRequestException("随单银行手续费金额格式不正确");
  }
  if (cents < 0n) {
    throw new BadRequestException("银行手续费金额不能为负数");
  }
  if (cents > PG_BIGINT_MAX) {
    throw new BadRequestException("银行手续费金额超出系统可保存范围");
  }
  return cents;
}

export function assertAttachedBankFeeAccountEligible(
  scopeKey: string | null | undefined,
  bankFeeCents: bigint,
  feeSourceAllocations?: readonly BankFeeAllocationAdjustmentInput[] | null
): void {
  if (bankFeeCents <= 0n) {
    if (feeSourceAllocations && feeSourceAllocations.length > 0) {
      throw new BadRequestException("未填写随单银行手续费时无需指定手续费资金来源分摊");
    }
    return;
  }
  const trimmed = typeof scopeKey === "string" ? scopeKey.trim() : "";
  if (trimmed === "public_cash") {
    throw new BadRequestException("公共现金账户不支持登记银行手续费");
  }
  if (!trimmed.startsWith("company:") || trimmed.length <= "company:".length) {
    throw new BadRequestException("仅公司对公资金账户支持登记随单银行手续费");
  }
}

export function mapBankFeeAllocationsAcrossBatchLineage(
  allocations: readonly BankFeeAllocationAdjustmentInput[] | null | undefined,
  sourceBatchIdMap?: ReadonlyMap<string, string>
): BankFeeAllocationAdjustmentInput[] | undefined {
  if (!allocations || allocations.length === 0) return undefined;
  if (!sourceBatchIdMap || sourceBatchIdMap.size === 0) {
    return allocations.map((line) => ({ ...line }));
  }
  return allocations.map((line) => ({
    ...line,
    sourceBatchId: sourceBatchIdMap.get(line.sourceBatchId.trim()) ?? line.sourceBatchId.trim()
  }));
}
