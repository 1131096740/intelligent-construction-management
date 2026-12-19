import { describe, expect, it } from "vitest";
import {
  formatMoneyInputRmbHint,
  formatMoneyScaleHintFromCents,
  formatRmbUppercase,
  formatRmbUppercaseFromCents,
  formatRmbUppercaseFromTenThousandths,
  parseYuanToCentsBigInt,
  parseYuanToTenThousandthsBigInt
} from "./rmb-uppercase";

describe("rmb-uppercase", () => {
  it("parses yuan amounts to exact BigInt cents without floating-point drift", () => {
    expect(parseYuanToCentsBigInt("0")).toBe(0n);
    expect(parseYuanToCentsBigInt("125000")).toBe(12_500_000n);
    expect(parseYuanToCentsBigInt("1,234,567.89")).toBe(123_456_789n);
    expect(parseYuanToCentsBigInt("¥9999999999999.99")).toBe(999_999_999_999_999n);
    expect(parseYuanToCentsBigInt("-1234.5")).toBe(-123_450n);
    expect(parseYuanToCentsBigInt(".50")).toBe(50n);
    expect(parseYuanToCentsBigInt("19.99")).toBe(1999n);
    expect(parseYuanToCentsBigInt("12.345")).toBeNull();
    expect(parseYuanToCentsBigInt("abc")).toBeNull();
    expect(parseYuanToCentsBigInt("")).toBeNull();
  });

  it("formats zero, cents, integers, intermediate zeros, negative, and trillion-scale values", () => {
    expect(formatRmbUppercase(0)).toBe("零元整");
    expect(formatRmbUppercase("0")).toBe("零元整");
    expect(formatRmbUppercase("0.00")).toBe("零元整");
    expect(formatRmbUppercase("0.05")).toBe("伍分");
    expect(formatRmbUppercase("-0.05")).toBe("负伍分");
    expect(formatRmbUppercase("0.50")).toBe("伍角整");
    expect(formatRmbUppercase("-0.50")).toBe("负伍角整");
    expect(formatRmbUppercase("0.55")).toBe("伍角伍分");
    expect(formatRmbUppercase("-0.55")).toBe("负伍角伍分");
    expect(formatRmbUppercase("10.00")).toBe("壹拾元整");
    expect(formatRmbUppercase("10.50")).toBe("壹拾元伍角");
    expect(formatRmbUppercase("100.05")).toBe("壹佰元零伍分");
    expect(formatRmbUppercase("10000")).toBe("壹万元整");
    expect(formatRmbUppercase("105000")).toBe("壹拾万伍仟元整");
    expect(formatRmbUppercase("100500")).toBe("壹拾万零伍佰元整");
    expect(formatRmbUppercase("125000")).toBe("壹拾贰万伍仟元整");
    expect(formatRmbUppercase("1234567.89")).toBe("壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分");
    expect(formatRmbUppercase("100000000")).toBe("壹亿元整");
    expect(formatRmbUppercase("100000001.01")).toBe("壹亿零壹元零壹分");
    expect(formatRmbUppercase("100005000")).toBe("壹亿零伍仟元整");
    expect(formatRmbUppercase("100000005")).toBe("壹亿零伍元整");
    expect(formatRmbUppercase("100010000")).toBe("壹亿零壹万元整");
    expect(formatRmbUppercase("1000000000000")).toBe("壹兆元整");
    expect(formatRmbUppercase(1e12)).toBe("壹兆元整");
    expect(formatRmbUppercase("9999999999999.99")).toBe(
      "玖兆玖仟玖佰玖拾玖亿玖仟玖佰玖拾玖万玖仟玖佰玖拾玖元玖角玖分"
    );
    expect(formatRmbUppercase("-125000")).toBe("负壹拾贰万伍仟元整");
    expect(formatRmbUppercaseFromCents("123456789")).toBe(
      "壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分"
    );
  });

  it("rejects 5-decimal floats, non-finite numbers, and overflow values", () => {
    expect(formatRmbUppercase(1e-7)).toBeNull();
    expect(formatRmbUppercase("0.00001")).toBeNull();
    expect(formatRmbUppercase("12.34567")).toBeNull();
    expect(formatRmbUppercase("0.0000001")).toBeNull();
    expect(formatRmbUppercase(Number.NaN)).toBeNull();
    expect(formatRmbUppercase(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatRmbUppercase(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(formatRmbUppercase(1e16)).toBeNull();
    expect(formatRmbUppercase("10000000000000000")).toBeNull();
  });

  it("supports 4-decimal yuan amounts with li and hao (NUM-01)", () => {
    expect(parseYuanToTenThousandthsBigInt("300000.1234")).toBe(3_000_001_234n);
    expect(parseYuanToTenThousandthsBigInt("-0.0005")).toBe(-5n);
    expect(parseYuanToTenThousandthsBigInt("12.34567")).toBeNull();
    expect(formatRmbUppercase(0.001)).toBe("壹厘");
    expect(formatRmbUppercase("0.0001")).toBe("壹毫");
    expect(formatRmbUppercase("0.0034")).toBe("叁厘肆毫");
    expect(formatRmbUppercase("10.005")).toBe("壹拾元零伍厘");
    expect(formatRmbUppercase("10.0005")).toBe("壹拾元零伍毫");
    expect(formatRmbUppercase("10.103")).toBe("壹拾元壹角零叁厘");
    expect(formatRmbUppercase("10.1204")).toBe("壹拾元壹角贰分零肆毫");
    expect(formatRmbUppercase("10.0304")).toBe("壹拾元零叁分零肆毫");
    expect(formatRmbUppercase("0.503")).toBe("伍角零叁厘");
    expect(formatRmbUppercase("100.1234")).toBe("壹佰元壹角贰分叁厘肆毫");
    expect(formatRmbUppercaseFromTenThousandths(3_000_001_234n)).toBe(
      "叁拾万元壹角贰分叁厘肆毫"
    );
    expect(formatMoneyInputRmbHint("300000.1234")).toBe(
      "人民币大写：叁拾万元壹角贰分叁厘肆毫 · 约 30.00 万元"
    );
  });

  it("formats quiet RMB hint with wan/yi scale starting at >= 1000 yuan", () => {
    expect(formatMoneyInputRmbHint("999.99")).toBe("");
    expect(formatMoneyInputRmbHint("1000")).toBe("人民币大写：壹仟元整");
    expect(formatMoneyInputRmbHint("125000")).toBe(
      "人民币大写：壹拾贰万伍仟元整 · 约 12.50 万元"
    );
    expect(formatMoneyInputRmbHint("12500000", { unit: "cents" })).toBe(
      "人民币大写：壹拾贰万伍仟元整 · 约 12.50 万元"
    );
    expect(formatMoneyInputRmbHint("125000000")).toBe(
      "人民币大写：壹亿贰仟伍佰万元整 · 约 1.25 亿元"
    );
    expect(formatMoneyInputRmbHint("-50000")).toBe(
      "人民币大写：负伍万元整 · 约 -5.00 万元"
    );
    expect(formatMoneyScaleHintFromCents(1_000_000n)).toBe("约 1.00 万元");
  });
});
