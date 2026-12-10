import { BadRequestException, UnauthorizedException } from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import { AuthService } from "./auth.service";
import type { JwtTokenService } from "./jwt-token.service";
import type { PrismaService } from "../database/prisma.service";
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
});
