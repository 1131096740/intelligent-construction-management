import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  DEFAULT_SERIALIZATION_CONFLICT_MESSAGE,
  isSerializationConflictError,
  runReadOnlyTransaction,
  withSerializableRetry,
  type SerializableTransactionClientLike
} from "./serializable-transaction";

describe("serializable-transaction helpers (P2034/40001 retry + RepeatableRead READ ONLY)", () => {
  it("recognizes Prisma P2034, P2010(40001/40P01), direct SQLSTATE, and nested cause errors", () => {
    expect(isSerializationConflictError({ code: "P2034" })).toBe(true);
    expect(isSerializationConflictError({ code: "P2010", meta: { code: "40001" } })).toBe(true);
    expect(isSerializationConflictError({ code: "P2010", meta: { code: "40P01" } })).toBe(true);
    expect(isSerializationConflictError({ code: "40001" })).toBe(true);
    expect(isSerializationConflictError({ cause: { meta: { databaseCode: "40001" } } })).toBe(true);
    expect(isSerializationConflictError({ code: "P2002" })).toBe(false);
    expect(isSerializationConflictError(new BadRequestException("bad"))).toBe(false);
    expect(isSerializationConflictError(new ConflictException("already mapped", { cause: { code: "40001" } }))).toBe(false);
    expect(isSerializationConflictError(null)).toBe(false);
  });

  it("retries P2034 and PostgreSQL 40001 with bounded exponential backoff + jitter and succeeds", async () => {
    let attempts = 0;
    const delays: number[] = [];
    const prisma = {
      $transaction: jest.fn(async (fn: (tx: Prisma.TransactionClient) => Promise<string>, opts?: unknown) => {
        expect(opts).toEqual({
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: 20_000
        });
        attempts += 1;
        if (attempts === 1) throw { code: "P2034" };
        if (attempts === 2) throw { code: "P2010", meta: { code: "40001" } };
        return fn({} as Prisma.TransactionClient);
      })
    };

    const result = await withSerializableRetry(
      prisma as unknown as SerializableTransactionClientLike,
      async () => "committed",
      {
        maxAttempts: 3,
        baseDelayMs: 20,
        timeout: 20_000,
        sleep: async (ms) => {
          delays.push(ms);
        },
        random: () => 0.5
      }
    );

    expect(result).toBe("committed");
    expect(attempts).toBe(3);
    // attempt 1 -> 20*1 + floor(0.5*20)=30; attempt 2 -> 20*2 + 10=50
    expect(delays).toEqual([30, 50]);
  });

  it("maps exhausted serialization conflicts to HTTP 409 ConflictException with Chinese message", async () => {
    const prisma = {
      $transaction: jest.fn().mockRejectedValue({ code: "P2034" })
    };

    const error = await withSerializableRetry(
      prisma,
      async () => "never",
      { maxAttempts: 3, baseDelayMs: 0 }
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as ConflictException).message).toBe(DEFAULT_SERIALIZATION_CONFLICT_MESSAGE);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry non-serialization errors such as P2002 or business BadRequestException", async () => {
    const businessErr = new BadRequestException("金额超限");
    const prisma = {
      $transaction: jest.fn().mockRejectedValueOnce(businessErr).mockRejectedValueOnce({ code: "P2002" })
    };

    await expect(withSerializableRetry(prisma, async () => "x", { baseDelayMs: 0 })).rejects.toBe(businessErr);
    await expect(withSerializableRetry(prisma, async () => "x", { baseDelayMs: 0 })).rejects.toEqual({ code: "P2002" });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("runs read-only snapshot transactions under RepeatableRead + SET TRANSACTION READ ONLY on real PrismaClient", async () => {
    const executeRaw = jest.fn().mockResolvedValue(0);
    const prisma = {
      $connect: jest.fn(),
      $transaction: jest.fn(async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, opts?: unknown) => {
        expect(opts).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
        return fn({ $executeRaw: executeRaw } as unknown as Prisma.TransactionClient);
      })
    };

    const value = await runReadOnlyTransaction(
      prisma as unknown as SerializableTransactionClientLike,
      async () => ({ total: 42 })
    );
    expect(value).toEqual({ total: 42 });
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const [sqlObj] = executeRaw.mock.calls[0] as [{ strings: string[] }];
    expect(sqlObj.strings.join("")).toBe("SET TRANSACTION READ ONLY");
  });
});
