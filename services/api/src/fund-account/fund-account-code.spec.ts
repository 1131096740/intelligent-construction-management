import { FundAccountAdvanceService } from "./fund-account-advance.service";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";
import { nextDailySequentialCode } from "./fund-account-code";
import { NonOperatingIncomeService } from "./non-operating-income.service";
import { OfflinePaidBackfillService } from "./offline-paid-backfill.service";

describe("nextDailySequentialCode (>999 lexicographical collision fix)", () => {
  it("increments from 999 -> 1000 -> 1001 numerically even when strings sort out of order", async () => {
    const model = {
      findMany: jest.fn().mockResolvedValue([
        { code: "XJHL-20261214-001" },
        { code: "XJHL-20261214-999" },
        { code: "XJHL-20261214-1000" },
        { code: "XJHL-20261213-5000" },
        { code: "XJHL-20261214-draft" }
      ])
    };

    const next = await nextDailySequentialCode(model, "XJHL-20261214-");
    expect(next).toBe("XJHL-20261214-1001");
    expect(model.findMany).toHaveBeenCalledWith({
      where: { code: { startsWith: "XJHL-20261214-" } },
      select: { code: true }
    });
  });

  it("handles 999 -> 1000 transition across all four fund-account services without collision", async () => {
    const scenarios = [
      {
        name: "cash-return",
        prefix: "XJHL-20261214-",
        call: (tx: unknown) =>
          (new FundAccountCashReturnService({} as never, {} as never, {} as never) as unknown as {
            nextCode(client: unknown, date: string): Promise<string>;
          }).nextCode(tx, "2026-12-14"),
        modelKey: "projectCashReturnRegistration"
      },
      {
        name: "advance",
        prefix: "DZJK-20261214-",
        call: (tx: unknown) =>
          (new FundAccountAdvanceService({} as never, {} as never, {} as never) as unknown as {
            nextCode(client: unknown, date: string): Promise<string>;
          }).nextCode(tx, "2026-12-14"),
        modelKey: "registeredFundAdvanceReceipt"
      },
      {
        name: "non-operating-income",
        prefix: "YYW-20261214-",
        call: (tx: unknown) =>
          (new NonOperatingIncomeService({} as never, {} as never, {} as never) as unknown as {
            nextCode(client: unknown, date: string): Promise<string>;
          }).nextCode(tx, "2026-12-14"),
        modelKey: "nonOperatingIncomeRegistration"
      },
      {
        name: "offline-paid-backfill",
        prefix: "BL-20261214-",
        call: (tx: unknown) =>
          (new OfflinePaidBackfillService({} as never, {} as never, {} as never) as unknown as {
            generateCode(client: unknown, date: string): Promise<string>;
          }).generateCode(tx, "2026-12-14"),
        modelKey: "offlinePaidBackfillRecord"
      }
    ] as const;

    for (const scenario of scenarios) {
      const rows = [
        { code: `${scenario.prefix}009` },
        { code: `${scenario.prefix}999` }
      ];
      const tx = {
        [scenario.modelKey]: {
          findMany: jest.fn(async () => [...rows])
        }
      };

      const code1000 = await scenario.call(tx);
      expect(code1000).toBe(`${scenario.prefix}1000`);
      rows.push({ code: code1000 });

      const code1001 = await scenario.call(tx);
      expect(code1001).toBe(`${scenario.prefix}1001`);
    }
  });
});
