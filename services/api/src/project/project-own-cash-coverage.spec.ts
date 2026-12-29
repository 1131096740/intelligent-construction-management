import { BadRequestException, ConflictException } from "@nestjs/common";
import { lockActiveProjectForUpdate } from "../master-data/master-data-lifecycle";
import {
  assertPersistedProjectOwnCashNonNegative,
  assertProjectOwnCashNonNegative
} from "./project-own-cash-coverage";

describe("lockActiveProjectForUpdate & project-own-cash-coverage", () => {
  describe("lockActiveProjectForUpdate", () => {
    it("locks Project FOR UPDATE via lockMasterDataRow before checking isActive", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true })
        }
      };

      await expect(lockActiveProjectForUpdate(tx as never, "project-1")).resolves.toBeUndefined();

      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      const sqlArg = tx.$queryRaw.mock.calls[0]?.[0] as { strings?: readonly string[] };
      expect(sqlArg?.strings?.join(" ")).toContain("FOR UPDATE");
      expect(tx.project.findUnique).toHaveBeenCalledWith({
        where: { id: "project-1" },
        select: { id: true, isActive: true }
      });
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.project.findUnique.mock.invocationCallOrder[0]
      );
    });

    it("throws BadRequestException when project is inactive or missing", async () => {
      for (const row of [null, { id: "project-1", isActive: false }]) {
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue(row ? [{ id: row.id }] : []),
          project: {
            findUnique: jest.fn().mockResolvedValue(row)
          }
        };

        await expect(lockActiveProjectForUpdate(tx as never, "project-1")).rejects.toThrow(
          new BadRequestException("项目不存在或已停用，不能登记实际付款")
        );
      }
    });

    it("enforces isActive fail-closed via raw SQL fallback when project delegate is omitted", async () => {
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ id: "project-1" }])
          .mockResolvedValueOnce([{ id: "project-1", isActive: false }])
      };

      await expect(lockActiveProjectForUpdate(tx as never, "project-1")).rejects.toThrow(
        "项目不存在或已停用，不能登记实际付款"
      );
    });
  });

  describe("assertProjectOwnCashNonNegative", () => {
    it("computes net project own cash across upstream remittances and company transfers", () => {
      expect(
        assertProjectOwnCashNonNegative({
          transferAndProxyRepaymentCashCents: -200_000n,
          upstreamRemittances: [
            { effectDirection: "increase", amountCents: 500_000n },
            { effectDirection: "decrease", amountCents: 100_000n }
          ]
        })
      ).toEqual({ projectCashSourceAmountCents: 200_000n });
    });

    it("rejects negative net project own cash with exact ConflictException message", () => {
      expect(() =>
        assertProjectOwnCashNonNegative({
          transferAndProxyRepaymentCashCents: -300_000n,
          upstreamRemittances: [
            { effectDirection: "increase", amountCents: 200_000n }
          ]
        })
      ).toThrow(
        new ConflictException("项目自有资金到账净额不能为负，请先核对资金事实")
      );
    });

    it("rejects invalid effectDirection", () => {
      expect(() =>
        assertProjectOwnCashNonNegative({
          transferAndProxyRepaymentCashCents: 0n,
          upstreamRemittances: [
            { effectDirection: "invalid", amountCents: 100n }
          ]
        })
      ).toThrow(new ConflictException("项目上游收款入账方向无效"));
    });
  });

  describe("assertPersistedProjectOwnCashNonNegative", () => {
    it("queries confirmed affiliate_remittance_to_company & owner_payment_to_company plus transfers and proxy repayments", async () => {
      const tx = {
        projectUpstreamFundFact: {
          groupBy: jest.fn().mockResolvedValue([
            {
              effectDirection: "increase",
              _sum: { amountCents: 30_000_000n },
              _min: { amountCents: 10_000_000n }
            },
            {
              effectDirection: "decrease",
              _sum: { amountCents: 5_000_000n },
              _min: { amountCents: 5_000_000n }
            }
          ])
        },
        contractProxyExecution: {
          findMany: jest.fn().mockResolvedValue([
            {
              amountCents: 1_000_000n,
              frozenSource: {
                debtor: { kind: "construction_enterprise" },
                actualPayer: { kind: "participating_company" }
              }
            }
          ])
        },
        $queryRaw: jest.fn().mockResolvedValue([{ amount: -2_000_000n }])
      };

      const coverage = await assertPersistedProjectOwnCashNonNegative(
        tx as never,
        "project-1"
      );

      expect(coverage).toEqual({ projectCashSourceAmountCents: 24_000_000n });
      expect(tx.projectUpstreamFundFact.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            projectId: "project-1",
            factType: {
              in: ["affiliate_remittance_to_company", "owner_payment_to_company"]
            },
            status: "confirmed"
          }
        })
      );
    });

    it("rejects negative upstream remittance amounts from groupBy pushdown", async () => {
      const tx = {
        projectUpstreamFundFact: {
          groupBy: jest.fn().mockResolvedValue([
            {
              effectDirection: "increase",
              _sum: { amountCents: 100n },
              _min: { amountCents: -1n }
            }
          ])
        },
        contractProxyExecution: {
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest.fn().mockResolvedValue([{ amount: 0n }])
      };

      await expect(
        assertPersistedProjectOwnCashNonNegative(tx as never, "project-1")
      ).rejects.toThrow(new ConflictException("项目上游收款入账金额无效"));
    });

    it("falls back to findMany and throws when confirmed net own cash becomes negative", async () => {
      const tx = {
        projectUpstreamFundFact: {
          findMany: jest.fn().mockResolvedValue([
            { effectDirection: "increase", amountCents: 5_000n },
            { effectDirection: "decrease", amountCents: 10_000n }
          ])
        },
        contractProxyExecution: {
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest.fn().mockResolvedValue([{ amount: 0n }])
      };

      await expect(
        assertPersistedProjectOwnCashNonNegative(tx as never, "project-1")
      ).rejects.toThrow("项目自有资金到账净额不能为负，请先核对资金事实");
    });
  });
});
