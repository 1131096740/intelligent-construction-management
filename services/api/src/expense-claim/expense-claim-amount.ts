import { BadRequestException } from "@nestjs/common";
import { businessAmountToLegacyCents, normalizeBusinessAmount, sumBusinessAmounts } from "@jiangkong/shared-domain";
import type { ExpenseClaimLineDto } from "./dto/create-expense-claim.dto";

function safeAmountErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : "";
  return message && /[\u4e00-\u9fff]/u.test(message) ? message : fallback;
}

function positiveYuan(value: string | undefined, field: string): string {
  let amount: string | null;
  try {
    amount = normalizeBusinessAmount(value ?? null);
  } catch (error) {
    throw new BadRequestException(`${field}：${safeAmountErrorMessage(error, "请填写有效的金额（元）")}`);
  }
  if (!amount || amount === "0.0000") throw new BadRequestException(`${field}必须大于零`);
  return amount;
}

export function parseNonReimbursementAmountYuanToCents(value: string, field = "申请金额"): bigint {
  const normalized = positiveYuan(value, field);
  if (!normalized.endsWith("00")) {
    throw new BadRequestException(`${field}最多保留两位小数`);
  }
  const centsText = businessAmountToLegacyCents(normalized);
  if (!centsText) {
    throw new BadRequestException(`${field}必须大于零`);
  }
  const cents = BigInt(centsText);
  if (cents <= 0n) {
    throw new BadRequestException(`${field}必须大于零`);
  }
  return cents;
}

export function exactReimbursementAmounts(lines: ExpenseClaimLineDto[], declaredTotal?: string) {
  const amounts = lines.map((line, index) => {
    if (line.amountCents !== undefined) {
      throw new BadRequestException(`第 ${index + 1} 行费用请统一按元填写，不要混用不同金额格式`);
    }
    return positiveYuan(line.amountYuan, `第 ${index + 1} 行费用金额`);
  });
  const declared = declaredTotal === undefined ? undefined : positiveYuan(declaredTotal, "申请金额");
  let requestedAmountYuan: string;
  let requestedAmountCents: bigint;
  try {
    requestedAmountYuan = sumBusinessAmounts(amounts)!;
    requestedAmountCents = BigInt(businessAmountToLegacyCents(requestedAmountYuan)!);
  } catch (error) {
    throw new BadRequestException(`费用明细合计：${safeAmountErrorMessage(error, "金额计算失败，请核对各行金额")}`);
  }
  if (declared !== undefined && declared !== requestedAmountYuan) {
    throw new BadRequestException("费用明细合计必须等于申请金额");
  }
  let cumulativeYuan = "0.0000";
  let cumulativeCents = 0n;
  const lineAmounts = amounts.map((amountYuan) => {
    cumulativeYuan = sumBusinessAmounts([cumulativeYuan, amountYuan])!;
    const roundedCents = BigInt(businessAmountToLegacyCents(cumulativeYuan)!);
    const amountCents = roundedCents - cumulativeCents;
    cumulativeCents = roundedCents;
    return { amountYuan, amountCents };
  });
  return { requestedAmountYuan, requestedAmountCents, lineAmounts };
}
