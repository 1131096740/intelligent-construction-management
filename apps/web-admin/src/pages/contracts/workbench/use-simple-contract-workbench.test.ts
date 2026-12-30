import { describe, expect, it } from "vitest";
import {
  computeSignedDeltaYuan,
  isSupplementDecreaseExceeded,
  resolveOriginalContractAmountSummary,
  roundYuanToCentsNumber
} from "./use-simple-contract-workbench";
import type { SimpleContractWorkbench } from "../../../api/simple-contract-workbench.api";

function parentWithAmount(
  amountYuan: number | null,
  amountNature: "fixed" | "uncapped" = "fixed"
): Pick<SimpleContractWorkbench, "form"> {
  return {
    form: {
      contractName: "原施工合同",
      contractNo: "HT-2026-001",
      contractTypeKey: "labor_subcontract",
      contractRelationship: "in_ledger",
      amountNature,
      partyA: { name: "甲公司" },
      partyB: { name: "乙公司" },
      amountYuan,
      taxRatePercent: "9",
      invoiceType: "vat_special",
      pricingMode: "fixed_total",
      signDate: "",
      startDate: "",
      endDate: "",
      deliveryLocation: "",
      qualityRequirement: "",
      settlementMethod: "",
      paymentTermsText: "",
      extraClausesText: ""
    }
  };
}

describe("resolveOriginalContractAmountSummary (P1-E)", () => {
  it("uses authoritative signedChanges.effectiveAmountYuan instead of falling back to original draft amount so valid decreases are never blocked", () => {
    // Original contract 1,000,000 + approved supplement #1 (+500,000) = 1,500,000;
    // detail from GET /contracts/:id does NOT expose top-level effectiveAmountYuan/amountCents.
    const summary = resolveOriginalContractAmountSummary(
      {
        baseInfo: [
          { label: "合同金额", value: "¥1500000.0000" },
          { label: "原版本合同金额", value: "¥1000000.0000" }
        ]
      },
      parentWithAmount(1_000_000),
      {
        originalAmountYuan: "1000000.0000",
        effectiveAmountYuan: "1500000.0000"
      }
    );

    expect(summary).toEqual({
      isUnlimited: false,
      currentEffectiveAmountYuan: "1500000.0000"
    });
  });

  it("falls back to detail.baseInfo 合同金额 when signedChanges endpoint is unavailable", () => {
    const summary = resolveOriginalContractAmountSummary(
      {
        baseInfo: [{ label: "合同金额", value: "控制金额 ¥1,500,000.25" }]
      },
      parentWithAmount(1_000_000),
      null
    );

    expect(summary).toEqual({
      isUnlimited: false,
      currentEffectiveAmountYuan: "1500000.2500"
    });
  });

  it("detects uncapped/unlimited original contracts from parent form or baseInfo without misreporting ¥0", () => {
    expect(
      resolveOriginalContractAmountSummary(
        { baseInfo: [{ label: "合同金额", value: "无固定总价" }] },
        parentWithAmount(null, "fixed"),
        null
      )
    ).toEqual({
      isUnlimited: true,
      currentEffectiveAmountYuan: null
    });

    expect(
      resolveOriginalContractAmountSummary(
        { baseInfo: [] },
        parentWithAmount(null, "uncapped"),
        null
      )
    ).toEqual({
      isUnlimited: true,
      currentEffectiveAmountYuan: null
    });
  });

  it("computes change_supplement signed delta using exact BigInt cent half-up rounding without float drift (PR-3B)", () => {
    expect(roundYuanToCentsNumber(1.005)).toBe(1.01);
    expect(roundYuanToCentsNumber(123.454)).toBe(123.45);
    expect(
      computeSignedDeltaYuan({
        ...parentWithAmount(1.005).form,
        contractTypeKey: "change_supplement",
        changeDirection: "increase"
      })
    ).toBe("1.0100");
    expect(
      computeSignedDeltaYuan({
        ...parentWithAmount(1200.55).form,
        contractTypeKey: "change_supplement",
        changeDirection: "decrease"
      })
    ).toBe("-1200.5500");
    expect(
      computeSignedDeltaYuan({
        ...parentWithAmount(0).form,
        contractTypeKey: "change_supplement",
        changeDirection: "unchanged"
      })
    ).toBe("0.0000");

    // 对齐 SimpleContractStep1Form：同时校验 rawUnits 与按分半入后的 savedUnits
    expect(isSupplementDecreaseExceeded("100.0050", 100.005)).toBe(true);
    expect(isSupplementDecreaseExceeded("100.0050", 100.0)).toBe(false);
    expect(isSupplementDecreaseExceeded("1200.0000", 1200.0001)).toBe(true);
    expect(isSupplementDecreaseExceeded("1200.0000", 1200.0)).toBe(false);
  });
});
