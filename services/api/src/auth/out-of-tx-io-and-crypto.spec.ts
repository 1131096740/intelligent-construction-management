import { BadRequestException, UnauthorizedException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as bcrypt from "bcryptjs";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { OperatingCostAttributionService } from "../operating-ledger/operating-cost-attribution.service";
import { AuthService } from "./auth.service";
import type { JwtTokenService } from "./jwt-token.service";
import type { ProjectVisibilityService } from "./project-visibility.service";
import {
  bcryptCompareAsync,
  bcryptHashAsync,
  prepareDeferredOutOfTxPasswordCheck,
  shutdownPasswordCryptoWorkers
} from "./password-crypto";

describe("Off-thread bcrypt worker pool and out-of-transaction password confirmation", () => {
  afterAll(async () => {
    await shutdownPasswordCryptoWorkers();
  });

  it("hashes and verifies passwords off-thread with 100% bcryptjs hash compatibility", async () => {
    const hash = await bcryptHashAsync("StrongPass#2026", 10);
    expect(hash).toMatch(/^\$2[aby]\$10\$/u);
    await expect(bcryptCompareAsync("StrongPass#2026", hash)).resolves.toBe(true);
    await expect(bcryptCompareAsync("WrongPass#2026", hash)).resolves.toBe(false);
    // Verify compatibility with pre-existing bcryptjs hashes
    const legacyHash = bcrypt.hashSync("LegacyPass@123", 10);
    await expect(bcryptCompareAsync("LegacyPass@123", legacyHash)).resolves.toBe(true);
    await expect(bcryptCompareAsync("BadLegacy@123", legacyHash)).resolves.toBe(false);
  });

  it("verifies password outside DB transaction and detects concurrent passwordHash change inside tx", async () => {
    const originalHash = await bcryptHashAsync("Current@2026", 10);
    const rotatedHash = await bcryptHashAsync("Rotated@2026", 10);

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true, passwordHash: originalHash })
      }
    };
    const auth = new AuthService(
      prisma as unknown as PrismaService,
      {} as unknown as JwtTokenService
    );

    const prepared = await auth.preparePasswordConfirmation("user-1", "Current@2026");
    expect(prepared.passwordHash).toBe(originalHash);

    // Same active hash inside tx -> succeeds with zero bcrypt execution
    await expect(
      auth.assertConfirmedPasswordInTransaction(
        { user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, passwordHash: originalHash }) } },
        "user-1",
        prepared.passwordHash
      )
    ).resolves.toEqual({ ok: true });

    // Password rotated concurrently before tx -> rejected with UnauthorizedException
    await expect(
      auth.assertConfirmedPasswordInTransaction(
        { user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, passwordHash: rotatedHash }) } },
        "user-1",
        prepared.passwordHash
      )
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // User deactivated concurrently before tx -> rejected with UnauthorizedException
    await expect(
      auth.assertConfirmedPasswordInTransaction(
        { user: { findUnique: jest.fn().mockResolvedValue({ isActive: false, passwordHash: originalHash }) } },
        "user-1",
        prepared.passwordHash
      )
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("defers wrong-password failure until the exact in-tx checkpoint while running bcrypt outside tx", async () => {
    const realHash = await bcryptHashAsync("Correct@2026", 10);
    const events: string[] = [];
    const prisma = {
      user: {
        findUnique: jest.fn().mockImplementation(async () => {
          events.push("pre-tx-lookup");
          return { isActive: true, passwordHash: realHash };
        })
      }
    };
    const auth = new AuthService(
      prisma as unknown as PrismaService,
      {} as unknown as JwtTokenService
    );

    // Must NOT throw before tx starts so idempotent replay or permission errors keep precedence
    const assertInTx = await prepareDeferredOutOfTxPasswordCheck(auth, "user-1", "Wrong@2026");
    events.push("entered-tx");

    await expect(
      assertInTx({ user: { findUnique: jest.fn() } })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(events).toEqual(["pre-tx-lookup", "entered-tx"]);
  });

  it("OperatingCostAttributionService runs self-review bcrypt outside tx and preserves domain conflict message on exhausted P2034", async () => {
    const realHash = await bcryptHashAsync("Finance@2026", 10);
    const order: string[] = [];
    const prisma = {
      user: {
        findUnique: jest.fn().mockImplementation(async () => {
          order.push("pre-tx-user-lookup");
          return { isActive: true, passwordHash: realHash };
        })
      },
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => {
        order.push("tx-start");
        return work({
          project: {
            findFirst: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }),
            findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true })
          },
          operatingCostAttributionConfirmation: {
            findFirst: jest.fn().mockResolvedValue({
              id: "conf-1",
              projectId: "proj-1",
              operatingFactId: "fact-1",
              expenseCashCostLinkId: "link-1",
              status: "pending_review",
              revision: 1,
              requestedByUserId: "finance-director-1"
            }),
            updateMany: jest.fn().mockRejectedValue(
              new Prisma.PrismaClientKnownRequestError("serialization failure", {
                code: "P2034",
                clientVersion: Prisma.prismaVersion.client
              })
            )
          },
          user: {
            findUnique: jest.fn().mockImplementation(async () => {
              order.push("in-tx-hash-recheck");
              return { isActive: true, passwordHash: realHash };
            })
          }
        });
      })
    };
    const visibility = {
      effectiveRoleKeysByProjectInTransaction: jest
        .fn()
        .mockResolvedValue(new Map([["proj-1", ["finance_director"]]]))
    };
    const auth = new AuthService(
      prisma as unknown as PrismaService,
      {} as unknown as JwtTokenService
    );
    const service = new OperatingCostAttributionService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      { record: jest.fn() } as unknown as AuditService,
      auth
    );

    await expect(
      service.review(
        "proj-1",
        "conf-1",
        { decision: "return", revision: 1, reason: "自审退回测试", password: "Finance@2026" },
        "finance-director-1"
      )
    ).rejects.toMatchObject({
      status: 409,
      message: "公共现金归属记录或实付净额已有变化，请刷新后重试"
    });

    // Password check happened ONCE outside tx, then retried 3 times inside tx using lightweight hash check only!
    expect(order[0]).toBe("pre-tx-user-lookup");
    expect(order.filter((e) => e === "pre-tx-user-lookup")).toHaveLength(1);
    expect(order.filter((e) => e === "tx-start")).toHaveLength(3);
    expect(order.filter((e) => e === "in-tx-hash-recheck")).toHaveLength(3);
  });
});
