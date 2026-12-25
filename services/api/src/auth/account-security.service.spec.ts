import { UnauthorizedException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { AccountSecurityService } from "./account-security.service";

describe("AccountSecurityService.recover timing-safe recoveryCodeHash verification", () => {
  function makeHarness(storedRecoveryCodeHash: string | null) {
    const user = {
      id: "chairman-1",
      phone: "13800000001",
      isActive: true,
      passwordHash: null,
      mustChangePassword: false,
      sessionVersion: 2,
      recoveryCodeHash: storedRecoveryCodeHash
    };
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue(user),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-chair", projectId: null }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-chair", key: "chairman" }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      refreshToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({})
      },
      authRateLimit: {
        upsert: jest.fn().mockResolvedValue({})
      },
      authSecurityMarker: {
        upsert: jest.fn().mockResolvedValue({})
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const auth = {
      hashPassword: jest.fn().mockResolvedValue("hashed-new-password")
    };
    const audit = {
      record: jest.fn(async (client: typeof tx, input: unknown) => client.auditLog.create({ data: input }))
    };
    const sms = {
      enabled: jest.fn().mockReturnValue(false)
    };
    return {
      tx,
      service: new AccountSecurityService(prisma as never, auth as never, audit as never, sms as never)
    };
  }

  it("accepts a matching recovery code and rejects null or mismatched recovery codes", async () => {
    const code = "synthetic-recovery-code-for-unit-test";
    const digest = createHash("sha256").update(code).digest("hex");

    const okHarness = makeHarness(digest);
    const result = await okHarness.service.recover({
      phone: "13800000001",
      recoveryCode: code,
      newPassword: "NewStrongPassword!2026"
    });
    expect(result).toEqual({
      ok: true,
      emergencyEscapeToken: expect.any(String)
    });
    expect(okHarness.tx.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "chairman-1", isActive: true, recoveryCodeHash: digest }
      })
    );
    expect(okHarness.tx.authSecurityMarker.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: expect.stringMatching(/^recovery-escape-active:chairman-1:/) },
        create: expect.objectContaining({
          markerType: "recovery_escape_active",
          userId: "chairman-1",
          invalidatedAt: null
        }),
        update: expect.objectContaining({
          markerType: "recovery_escape_active",
          userId: "chairman-1",
          invalidatedAt: null
        })
      })
    );
    expect(okHarness.tx.authRateLimit.upsert).not.toHaveBeenCalled();

    const wrongHarness = makeHarness(digest);
    await expect(
      wrongHarness.service.recover({
        phone: "13800000001",
        recoveryCode: "synthetic-recovery-code-for-unit-tesx",
        newPassword: "NewStrongPassword!2026"
      })
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(wrongHarness.tx.user.updateMany).not.toHaveBeenCalled();

    const nullHarness = makeHarness(null);
    await expect(
      nullHarness.service.recover({
        phone: "13800000001",
        recoveryCode: code,
        newPassword: "NewStrongPassword!2026"
      })
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
