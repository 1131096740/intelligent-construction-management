import { describe, expect, it } from "vitest";

import {
  calculateSpotProcurementLineAmountCents,
  centsTextToInputYuanText,
  centsTextToYuanText,
  formatCentsDisplay,
  formatPercentFromBps,
  formatYuanDisplay,
  signedYuanTextToCentsText,
  yuanTextToCentsText
} from "./money";

describe("yuanTextToCentsText", () => {
  it("converts values above 21 million yuan without number coercion", () => {
    expect(yuanTextToCentsText("21000000.01")).toBe("2100000001");
  });

  it("keeps values above the JavaScript safe integer range exact", () => {
    expect(yuanTextToCentsText("90071992547409.93")).toBe("9007199254740993");
  });

  it("accepts standard thousands-grouped yuan inputs without losing precision", () => {
    expect(yuanTextToCentsText("20,588.80")).toBe("2058880");
    expect(yuanTextToCentsText("1,000")).toBe("100000");
    expect(yuanTextToCentsText("90,071,992,547,409.93")).toBe("9007199254740993");
  });

  it.each([
    "",
    " ",
    "-1",
    "1.234",
    "1e3",
    "abc",
    "12,34",
    "1,23.45",
    "0,100",
    ",100",
    "100,",
    "1,,000"
  ])(
    "rejects invalid yuan input %p",
    (value) => {
      expect(() => yuanTextToCentsText(value)).toThrow("金额必须是非负数字，最多保留两位小数");
    }
  );
});

describe("signedYuanTextToCentsText", () => {
  it.each([
    ["-0.01", "-1"],
    ["0", "0"],
    ["21000000.01", "2100000001"],
    ["20,588.80", "2058880"],
    ["-20,588.80", "-2058880"]
  ])("converts signed project profit allocation %p exactly", (value, expected) => {
    expect(signedYuanTextToCentsText(value)).toBe(expected);
  });

  it.each(["", " ", "-", "-01", "1.234", "1e3", "abc", "12,34", "-0,100", "1,23.45"])(
    "rejects invalid signed yuan input %p",
    (value) => {
      expect(() => signedYuanTextToCentsText(value)).toThrow(
        "金额必须是数字，最多保留两位小数；承担亏损时可填写负数"
      );
    }
  );

  it.each([
    ["-92233720368547758.08", "-9223372036854775808"],
    ["92233720368547758.07", "9223372036854775807"]
  ])("accepts the exact PostgreSQL bigint boundary %p", (value, expected) => {
    expect(signedYuanTextToCentsText(value)).toBe(expected);
  });

  it.each(["-92233720368547758.09", "92233720368547758.08"])(
    "rejects a signed amount outside the PostgreSQL bigint range %p",
    (value) => {
      expect(() => signedYuanTextToCentsText(value)).toThrow(
        "金额超出系统可保存范围"
      );
    }
  );
});

describe("centsTextToYuanText", () => {
  it("formats cents with thousands separators", () => {
    expect(centsTextToYuanText("2100000001")).toBe("21,000,000.01");
  });

  it("formats values above the JavaScript safe integer range exactly", () => {
    expect(centsTextToYuanText("9007199254740993")).toBe("90,071,992,547,409.93");
  });

  it("formats signed cents without losing the sign", () => {
    expect(centsTextToYuanText("-1")).toBe("-0.01");
  });

  it.each(["", " ", "1.2", "1e3", "abc"])("rejects invalid cents input %p", (value) => {
    expect(() => centsTextToYuanText(value)).toThrow("金额分值必须是十进制整数字符串");
  });
});

describe("centsTextToInputYuanText", () => {
  it("formats cents as editable plain decimal yuan without thousands separators", () => {
    expect(centsTextToInputYuanText("2058880")).toBe("20588.80");
    expect(centsTextToInputYuanText("9007199254740993")).toBe("90071992547409.93");
    expect(centsTextToInputYuanText("-128050")).toBe("-1280.50");
    expect(centsTextToInputYuanText("0")).toBe("0.00");
  });
});

describe("calculateSpotProcurementLineAmountCents", () => {
  it("multiplies decimal strings exactly without floating-point coercion", () => {
    expect(calculateSpotProcurementLineAmountCents("12.50", "3.28")).toBe(
      "4100"
    );
    expect(calculateSpotProcurementLineAmountCents("1.23", "8.76")).toBe(
      "1077"
    );
  });

  it("rounds a half cent away from zero for the non-negative procurement domain", () => {
    expect(calculateSpotProcurementLineAmountCents("0.01", "0.50")).toBe(
      "1"
    );
    expect(
      calculateSpotProcurementLineAmountCents("0.01", "0.49")
    ).toBe("0");
  });

  it("keeps the PostgreSQL bigint boundary exact", () => {
    expect(
      calculateSpotProcurementLineAmountCents("92233720368547758.07", "1")
    ).toBe(
      "9223372036854775807"
    );
    expect(() =>
      calculateSpotProcurementLineAmountCents("92233720368547758.08", "1")
    ).toThrow("采购明细金额超出系统可保存范围");
  });

  it.each(["0", "01", "1.001", "-1", "1e3", ""])(
    "rejects invalid quantity %p",
    (quantity) => {
      expect(() => calculateSpotProcurementLineAmountCents(quantity, "1")).toThrow(
        "采购数量必须是大于 0、最多 2 位小数且可保存的普通十进制字符串"
      );
    }
  );

  it.each(["01", "1.001", "-1", "1e3", ""])(
    "rejects invalid unit price %p",
    (unitPrice) => {
      expect(() => calculateSpotProcurementLineAmountCents("1", unitPrice)).toThrow(
        "采购单价必须是大于等于 0、最多 2 位小数且可保存的普通十进制字符串"
      );
    }
  );
});

describe("formatCentsDisplay", () => {
  it("formats positive, zero, and negative cents with sign before currency prefix", () => {
    expect(formatCentsDisplay("500")).toBe("¥5.00");
    expect(formatCentsDisplay("0")).toBe("¥0.00");
    expect(formatCentsDisplay("-128050")).toBe("-¥1,280.50");
    expect(formatCentsDisplay("-0")).toBe("¥0.00");
  });

  it("keeps integers above JS Number.MAX_SAFE_INTEGER exact", () => {
    expect(formatCentsDisplay("9007199254740993")).toBe("¥90,071,992,547,409.93");
    expect(formatCentsDisplay("-9223372036854775808")).toBe("-¥92,233,720,368,547,758.08");
  });

  it("accepts bigint cents values directly with exact precision and sign before currency prefix", () => {
    expect(formatCentsDisplay(0n)).toBe("¥0.00");
    expect(formatCentsDisplay(20000n)).toBe("¥200.00");
    expect(formatCentsDisplay(-1250000n)).toBe("-¥12,500.00");
    expect(formatCentsDisplay(9007199254740993n)).toBe("¥90,071,992,547,409.93");
    expect(formatCentsDisplay(-9223372036854775808n)).toBe("-¥92,233,720,368,547,758.08");
  });

  it("returns emptyText safely for null, undefined, blank, or malformed non-integer input without throwing or faking zero", () => {
    expect(formatCentsDisplay(null)).toBe("—");
    expect(formatCentsDisplay(undefined, { emptyText: "待核对" })).toBe("待核对");
    expect(formatCentsDisplay("   ")).toBe("—");
    expect(formatCentsDisplay("abc")).toBe("—");
    expect(formatCentsDisplay("12.34")).toBe("—");
    expect(formatCentsDisplay("abc", { emptyText: "待核对" })).toBe("待核对");
  });
});

describe("formatYuanDisplay", () => {
  it("collapses trailing .xx00 to 2 decimals in summary mode while preserving 4-decimal precision when non-zero", () => {
    expect(formatYuanDisplay("28600.0000")).toBe("¥28,600.00");
    expect(formatYuanDisplay("1280.5000")).toBe("¥1,280.50");
    expect(formatYuanDisplay("-25.5001")).toBe("-¥25.5001");
    expect(formatYuanDisplay("60.123")).toBe("¥60.1230");
    expect(formatYuanDisplay("-0.0000")).toBe("¥0.00");
  });

  it("never loses precision on 16+ digit numeric(24,4) amounts exceeding Number.MAX_SAFE_INTEGER", () => {
    expect(formatYuanDisplay("1234567890123456.7890")).toBe("¥1,234,567,890,123,456.7890");
    expect(formatYuanDisplay("1234567890123456.7890", { mode: "exact" })).toBe(
      "¥1,234,567,890,123,456.7890"
    );
    expect(formatYuanDisplay("-1234567890123456.0000", { mode: "fixed4" })).toBe(
      "-¥1,234,567,890,123,456.0000"
    );
  });

  it("preserves exact 4 decimals in exact and fixed4 modes", () => {
    expect(formatYuanDisplay("40.0000", { mode: "exact" })).toBe("¥40.0000");
    expect(formatYuanDisplay("40", { mode: "fixed4" })).toBe("¥40.0000");
    expect(formatYuanDisplay(null, { emptyText: "余额待核对" })).toBe("余额待核对");
  });
});

describe("formatPercentFromBps", () => {
  it("omits meaningless .00 for integer percentages while formatting fractional bps cleanly", () => {
    expect(formatPercentFromBps(0)).toBe("0%");
    expect(formatPercentFromBps(-0)).toBe("0%");
    expect(formatPercentFromBps(900)).toBe("9%");
    expect(formatPercentFromBps(1300)).toBe("13%");
    expect(formatPercentFromBps(10000)).toBe("100%");
    expect(formatPercentFromBps("1300")).toBe("13%");
    expect(formatPercentFromBps(1300n)).toBe("13%");
    expect(formatPercentFromBps(-300)).toBe("-3%");

    expect(formatPercentFromBps(1350)).toBe("13.50%");
    expect(formatPercentFromBps(1305)).toBe("13.05%");
    expect(formatPercentFromBps(1325)).toBe("13.25%");
    expect(formatPercentFromBps(-50)).toBe("-0.50%");
    expect(formatPercentFromBps(1350, { fractionMode: "trim" })).toBe("13.5%");
    expect(formatPercentFromBps(1325, { fractionMode: "trim" })).toBe("13.25%");
    expect(formatPercentFromBps(1300, { fractionMode: "trim" })).toBe("13%");
  });

  it("returns emptyText for null, undefined, blank, non-integer, or malformed inputs", () => {
    expect(formatPercentFromBps(null)).toBe("—");
    expect(formatPercentFromBps(undefined, { emptyText: "未填" })).toBe("未填");
    expect(formatPercentFromBps("")).toBe("—");
    expect(formatPercentFromBps("abc")).toBe("—");
    expect(formatPercentFromBps(13.5)).toBe("—");
    expect(formatPercentFromBps(Number.NaN)).toBe("—");
  });
});
