import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COUNTERPARTY_BANK_AUTOFILL_HINT,
  applyCounterpartyBankAutoFill,
  clearCounterpartyBankCache,
  extractCounterpartyBankInfo,
  fetchCounterpartyBankInfo,
  isPayeeAccountNameMismatch
} from "./counterparty-bank-autofill";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("counterparty-bank-autofill (#675 M3)", () => {
  beforeEach(() => {
    clearCounterpartyBankCache();
  });

  it("extracts default bank and contact details from party version snapshots and primary channels", () => {
    const fromVersion = extractCounterpartyBankInfo({
      party: { id: "p-1", name: "云南钢材有限公司" },
      versions: [
        {
          versionNo: 2,
          snapshot: {
            name: "云南钢材有限公司",
            contactName: "张工",
            contactPhone: "13800001111",
            bankName: "中国建设银行昆明分行",
            bankAccountName: "云南钢材有限公司",
            bankAccountNo: "53001615036051001234"
          }
        }
      ]
    });
    expect(fromVersion).toEqual({
      accountName: "云南钢材有限公司",
      bankName: "中国建设银行昆明分行",
      bankAccount: "53001615036051001234",
      contactName: "张工",
      contactPhone: "13800001111"
    });

    const fromChannels = extractCounterpartyBankInfo({
      channels: [
        { channelType: "cash", accountName: "现金", accountNumber: "", bankName: "", isPrimary: false },
        {
          channelType: "bank_transfer",
          accountName: "朝阳建材有限公司",
          accountNumber: "6222000012345678",
          bankName: "中国农业银行",
          isPrimary: true
        }
      ]
    });
    expect(fromChannels.accountName).toBe("朝阳建材有限公司");
    expect(fromChannels.bankName).toBe("中国农业银行");
    expect(fromChannels.bankAccount).toBe("6222000012345678");
  });

  it("fills only blank fields and never silently clobbers manually entered bank info", () => {
    const incoming = {
      accountName: "云南钢材有限公司",
      bankName: "中国建设银行昆明分行",
      bankAccount: "53001615036051001234",
      contactName: "张工",
      contactPhone: "13800001111"
    };

    const filledBlank = applyCounterpartyBankAutoFill(
      {
        accountName: "",
        bankName: "  ",
        bankAccount: "",
        contactName: "王手动",
        contactPhone: ""
      },
      incoming
    );
    expect(filledBlank.filledAny).toBe(true);
    expect(filledBlank.hint).toBe(COUNTERPARTY_BANK_AUTOFILL_HINT);
    expect(filledBlank.patch).toEqual({
      accountName: "云南钢材有限公司",
      bankName: "中国建设银行昆明分行",
      bankAccount: "53001615036051001234",
      contactPhone: "13800001111"
    });
    expect(filledBlank.skippedFields).toEqual(["contactName"]);

    const manualKept = applyCounterpartyBankAutoFill(
      {
        accountName: "手工户名",
        bankName: "手工开户行",
        bankAccount: "6222999900001111",
        contactName: "李经理",
        contactPhone: "13900002222"
      },
      incoming
    );
    expect(manualKept.filledAny).toBe(false);
    expect(manualKept.patch).toEqual({});
    expect(manualKept.hint).toBe("");
    expect(manualKept.skippedFields).toHaveLength(5);
  });

  it("detects mismatch between counterparty name and bank account name while ignoring whitespace/fullwidth parentheses", () => {
    expect(isPayeeAccountNameMismatch("昆明建工（集团）有限公司", "昆明建工(集团)有限公司")).toBe(false);
    expect(isPayeeAccountNameMismatch("云南钢材有限公司", "张某个人账户")).toBe(true);
    expect(isPayeeAccountNameMismatch("云南钢材有限公司", "")).toBe(false);
  });

  it("caches fetched counterparty bank details and degrades safely on API error", async () => {
    const fetcher = vi.fn(async () => ({
      versions: [{ snapshot: { bankName: "工商银行", bankAccountNo: "6222111122223333" } }]
    }));
    const first = await fetchCounterpartyBankInfo("party-1", fetcher);
    const second = await fetchCounterpartyBankInfo("party-1", fetcher);
    expect(first.bankName).toBe("工商银行");
    expect(second.bankAccount).toBe("6222111122223333");
    expect(fetcher).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async () => {
      throw new Error("network error");
    });
    const fallback = await fetchCounterpartyBankInfo("party-2", failing);
    expect(fallback.bankName).toBe("");
    expect(fallback.bankAccount).toBe("");
  });

  it("is integrated on major counterparty forms with the quiet auto-fill hint", () => {
    const forms = [
      "pages/contracts/workbench/SimpleContractStep1Form.vue",
      "pages/contracts/ExternalContractCreatePage.vue",
      "pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue",
      "pages/expense-claims/ExpenseClaimCreatePage.vue"
    ];
    for (const formPath of forms) {
      const source = fs.readFileSync(path.join(srcRoot, formPath), "utf8");
      expect(source, `${formPath} should use applyCounterpartyBankAutoFill`).toContain(
        "applyCounterpartyBankAutoFill"
      );
    }
  });
});
