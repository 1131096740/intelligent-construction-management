import { BadRequestException } from "@nestjs/common";

export interface SignedSettlementOperatingNumericFacts {
  protocolVersion: 2;
  cumulativeBeforeYuan: string;
  cumulativeAfterYuan: string;
  payableCumulativeBeforeYuan?: string;
  payableCumulativeAfterYuan?: string;
  payableDeltaCents: string;
}

const nonnegativeFixed4 = /^(?:0|[1-9]\d*)\.\d{4}$/u;

export function readSignedSettlementOperatingNumericFacts(
  value: unknown,
  signedAmountYuan: string,
  upward: boolean,
  expectedPayableYuan?: string
): SignedSettlementOperatingNumericFacts {
  const record = value as Partial<SignedSettlementOperatingNumericFacts> | null;
  const before = record?.cumulativeBeforeYuan;
  const after = record?.cumulativeAfterYuan;
  const payableBefore = record?.payableCumulativeBeforeYuan;
  const payableAfter = record?.payableCumulativeAfterYuan;
  const cents = record?.payableDeltaCents;
  const absolute = signedAmountYuan.replace(/^-/u, "");
  const invalid = () => new BadRequestException("已签结算四位金额与冻结的累计付款口径不一致");
  if (
    record?.protocolVersion !== 2 ||
    typeof before !== "string" ||
    !nonnegativeFixed4.test(before) ||
    typeof after !== "string" ||
    !nonnegativeFixed4.test(after) ||
    typeof cents !== "string" ||
    !/^(?:0|-?[1-9]\d*)$/u.test(cents) ||
    !nonnegativeFixed4.test(absolute)
  ) {
    throw invalid();
  }

  const hasPayableBefore = payableBefore !== undefined;
  const hasPayableAfter = payableAfter !== undefined;
  if (hasPayableBefore !== hasPayableAfter) {
    throw invalid();
  }

  const priorUnits = BigInt(before.replace(".", ""));
  const nextUnits = BigInt(after.replace(".", ""));
  const signedUnits = BigInt(signedAmountYuan.replace(".", ""));
  if (nextUnits - priorUnits !== signedUnits) {
    throw invalid();
  }

  if (hasPayableBefore && hasPayableAfter) {
    if (
      typeof payableBefore !== "string" ||
      !nonnegativeFixed4.test(payableBefore) ||
      typeof payableAfter !== "string" ||
      !nonnegativeFixed4.test(payableAfter)
    ) {
      throw invalid();
    }
    const payablePriorUnits = BigInt(payableBefore.replace(".", ""));
    const payableNextUnits = BigInt(payableAfter.replace(".", ""));
    const payableSignedUnits = payableNextUnits - payablePriorUnits;
    if (expectedPayableYuan !== undefined) {
      const expectedPayableAbs = expectedPayableYuan.replace(/^-/u, "");
      if (!nonnegativeFixed4.test(expectedPayableAbs)) throw invalid();
      if (BigInt(expectedPayableYuan.replace(".", "")) !== payableSignedUnits) throw invalid();
    }
    if (signedUnits % 100n === 0n && payableSignedUnits % 100n === 0n) {
      throw invalid();
    }
    // Cumulative payable amounts are nonnegative. Round at the payment boundary, not per settlement.
    const deltaCents = upward
      ? 0n
      : (payableNextUnits + 50n) / 100n - (payablePriorUnits + 50n) / 100n;
    if (deltaCents.toString() !== cents) throw invalid();
    return {
      protocolVersion: 2,
      cumulativeBeforeYuan: before,
      cumulativeAfterYuan: after,
      payableCumulativeBeforeYuan: payableBefore,
      payableCumulativeAfterYuan: payableAfter,
      payableDeltaCents: cents
    };
  }

  if (expectedPayableYuan !== undefined && expectedPayableYuan !== signedAmountYuan) {
    throw invalid();
  }
  if (absolute.endsWith("00")) {
    throw invalid();
  }

  // Cumulative amounts are nonnegative. Round at the payment boundary, not per settlement.
  const deltaCents = upward ? 0n : (nextUnits + 50n) / 100n - (priorUnits + 50n) / 100n;
  if (deltaCents.toString() !== cents) throw invalid();
  return {
    protocolVersion: 2,
    cumulativeBeforeYuan: before,
    cumulativeAfterYuan: after,
    payableDeltaCents: cents
  };
}
