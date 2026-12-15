import { describe, expect, it } from "vitest";
import {
  computeExpensePayeeIdentity,
  MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE,
  normAcct,
  normName,
  normPhone,
  resolveExpensePayeeName,
  validateBatchPayeeCompatibility
} from "./expense-claim-batch-payment";

describe("expense-claim-batch-payment", () => {
  it("normalizes names, bank accounts, and phone numbers consistently (including NFKC full-width)", () => {
    expect(normName("  张   三  ")).toBe("张 三");
    expect(normName("　张　　三（ＡＢＣ）　")).toBe("张 三(ABC)");
    expect(normAcct(" 6222-0200 1234 abc ")).toBe("622202001234ABC");
    expect(normAcct("６２２２－０２００　１２３４　ａｂｃ")).toBe("622202001234ABC");
    expect(normPhone(" 138-0000 0001 ")).toBe("13800000001");
    expect(normPhone("１３８－００００　０００１")).toBe("13800000001");
  });

  it("matches compatibility across full-width and half-width bank/phone inputs", () => {
    const res = validateBatchPayeeCompatibility([
      {
        applicantUserId: null,
        applicantNameSnapshot: "外部张三",
        applicantPhoneSnapshot: "138-0000-0001",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "外部张三",
        payeeBankNameSnapshot: "建行",
        payeeBankAccountSnapshot: "6222-0200-1234-abc"
      },
      {
        applicantUserId: null,
        applicantNameSnapshot: "　外部张三　",
        applicantPhoneSnapshot: "１３８０００００００１",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "　外部张三　",
        payeeBankNameSnapshot: "建行",
        payeeBankAccountSnapshot: "６２２２　０２００　１２３４　ａｂｃ"
      }
    ]);
    expect(res).toMatchObject({
      ok: true,
      payeeIdentityKey: "external:外部张三",
      matchedBankAccount: "6222-0200-1234-abc"
    });
  });

  it("isolates custom payees from active employee user identity", () => {
    expect(
      computeExpensePayeeIdentity({
        applicantUserId: "user-1",
        applicantNameSnapshot: "张三",
        payeeNameSnapshot: "张三",
        payeeAccountNameSnapshot: "张三"
      })
    ).toEqual({
      payeeIdentityKey: "user:user-1",
      effectivePayeeName: "张三"
    });

    expect(
      computeExpensePayeeIdentity({
        applicantUserId: "user-1",
        applicantNameSnapshot: "张三",
        payeeNameSnapshot: "李四（代收）",
        payeeAccountNameSnapshot: null
      })
    ).toEqual({
      payeeIdentityKey: "custom:李四(代收)",
      effectivePayeeName: "李四(代收)"
    });

    expect(
      computeExpensePayeeIdentity({
        applicantUserId: "user-1",
        applicantNameSnapshot: "张三",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "王五账户"
      })
    ).toEqual({
      payeeIdentityKey: "custom:王五账户",
      effectivePayeeName: "王五账户"
    });

    expect(
      computeExpensePayeeIdentity({
        applicantUserId: null,
        applicantNameSnapshot: "外部员工",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: null
      })
    ).toEqual({
      payeeIdentityKey: "external:外部员工",
      effectivePayeeName: "外部员工"
    });
  });

  it("enforces batch size boundaries 2..50", () => {
    expect(
      validateBatchPayeeCompatibility([
        { applicantUserId: "u1", applicantNameSnapshot: "张三" }
      ])
    ).toMatchObject({ ok: false, code: "BATCH_SIZE" });

    const tooMany = Array.from(
      { length: MAX_EXPENSE_CLAIM_PAYMENT_BATCH_SIZE + 1 },
      (_, idx) => ({
        id: `c-${idx}`,
        applicantUserId: "u1",
        applicantNameSnapshot: "张三"
      })
    );
    expect(validateBatchPayeeCompatibility(tooMany)).toMatchObject({
      ok: false,
      code: "BATCH_SIZE"
    });
  });

  it("rejects mismatched payee identities, bank accounts, and account names", () => {
    expect(
      validateBatchPayeeCompatibility([
        { applicantUserId: "u1", applicantNameSnapshot: "张三" },
        { applicantUserId: "u2", applicantNameSnapshot: "李四" }
      ])
    ).toMatchObject({ ok: false, code: "PAYEE_MISMATCH" });

    // Same user, one to self, one to custom payee
    expect(
      validateBatchPayeeCompatibility([
        { applicantUserId: "u1", applicantNameSnapshot: "张三" },
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeNameSnapshot: "代收人"
        }
      ])
    ).toMatchObject({ ok: false, code: "PAYEE_MISMATCH" });

    // Conflicting bank accounts
    expect(
      validateBatchPayeeCompatibility([
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeBankAccountSnapshot: "6222 0001"
        },
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeBankAccountSnapshot: "6222 0002"
        }
      ])
    ).toEqual({
      ok: false,
      code: "ACCOUNT_CONFLICT",
      reason: "所选报销单收款账号不一致，不能合并实付"
    });

    // Conflicting account names under the same custom payee
    expect(
      validateBatchPayeeCompatibility([
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeNameSnapshot: "代收公司",
          payeeAccountNameSnapshot: "户名A"
        },
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeNameSnapshot: "代收公司",
          payeeAccountNameSnapshot: "户名B"
        }
      ])
    ).toEqual({
      ok: false,
      code: "ACCOUNT_NAME_CONFLICT",
      reason: "所选报销单收款户名不一致，不能合并实付"
    });
  });

  it("allows active employee merge when one claim has bank account and another leaves bank account blank", () => {
    expect(
      validateBatchPayeeCompatibility([
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeBankNameSnapshot: "中国工商银行",
          payeeAccountNameSnapshot: "张三",
          payeeBankAccountSnapshot: "6222 0001-1234"
        },
        {
          applicantUserId: "u1",
          applicantNameSnapshot: "张三",
          payeeBankAccountSnapshot: null
        }
      ])
    ).toEqual({
      ok: true,
      payeeIdentityKey: "user:u1",
      effectivePayeeName: "张三",
      matchedAccountName: "张三",
      matchedBankName: "中国工商银行",
      matchedBankAccount: "6222 0001-1234",
      missingBankAccountCount: 1
    });
  });

  it("guards external homonyms by requiring matching non-empty phone or matching non-empty bank account", () => {
    expect(
      validateBatchPayeeCompatibility([
        {
          applicantUserId: null,
          applicantNameSnapshot: "同名外部",
          applicantPhoneSnapshot: "13800000001"
        },
        {
          applicantUserId: null,
          applicantNameSnapshot: "同名外部",
          applicantPhoneSnapshot: "13800000002"
        }
      ])
    ).toMatchObject({ ok: false, code: "EXTERNAL_IDENTITY_CONFLICT" });

    expect(
      validateBatchPayeeCompatibility([
        {
          applicantUserId: null,
          applicantNameSnapshot: "同名外部",
          applicantPhoneSnapshot: null,
          payeeBankAccountSnapshot: null
        },
        {
          applicantUserId: null,
          applicantNameSnapshot: "同名外部",
          applicantPhoneSnapshot: null,
          payeeBankAccountSnapshot: null
        }
      ])
    ).toMatchObject({ ok: false, code: "EXTERNAL_IDENTITY_CONFLICT" });

    expect(
      validateBatchPayeeCompatibility([
        {
          applicantUserId: null,
          applicantNameSnapshot: "同名外部",
          applicantPhoneSnapshot: "138-0000-0001"
        },
        {
          applicantUserId: null,
          applicantNameSnapshot: "同名外部",
          applicantPhoneSnapshot: "138 0000 0001"
        }
      ])
    ).toMatchObject({
      ok: true,
      payeeIdentityKey: "external:同名外部"
    });
  });

  it("resolves display payee name with priority payeeNameSnapshot -> payeeAccountNameSnapshot -> applicantNameSnapshot", () => {
    expect(
      resolveExpensePayeeName({
        payeeNameSnapshot: "云南雄程商贸（有限公司）",
        payeeAccountNameSnapshot: "李户名",
        applicantNameSnapshot: "丁文锦"
      })
    ).toBe("云南雄程商贸（有限公司）");
    expect(
      resolveExpensePayeeName({
        payeeNameSnapshot: "   ",
        payeeAccountNameSnapshot: "丁文锦",
        applicantNameSnapshot: "路雪娟"
      })
    ).toBe("丁文锦");
    expect(
      resolveExpensePayeeName({
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: null,
        applicantNameSnapshot: "周师傅"
      })
    ).toBe("周师傅");
    expect(resolveExpensePayeeName({ payeeNameSnapshot: null, payeeAccountNameSnapshot: null, applicantNameSnapshot: null })).toBeNull();
    expect(resolveExpensePayeeName(null)).toBeNull();
  });
});
