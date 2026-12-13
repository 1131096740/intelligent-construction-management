import { BusinessEntryCreateTargetService } from "./business-entry-create-target.service";

describe("BusinessEntryCreateTargetService", () => {
  it("issues a short-lived target bound to actor, scene, entity type and scope", () => {
    const service = new BusinessEntryCreateTargetService();
    const issued = service.issue({
      actorUserId: "actor-1",
      scene: "company_entity",
      entityType: "company_entity",
      scope: "global"
    });

    expect(issued.createTarget.split(".")).toHaveLength(2);
    expect(service.verify(issued.createTarget, {
      actorUserId: "actor-1",
      scene: "company_entity",
      entityType: "company_entity",
      scope: "global"
    })).toMatchObject({
      actorUserId: "actor-1",
      scene: "company_entity",
      entityType: "company_entity",
      scope: "global"
    });
  });

  it("fails closed when replayed across actor, scene or project scope", () => {
    const service = new BusinessEntryCreateTargetService();
    const issued = service.issue({
      actorUserId: "actor-1",
      scene: "company_entity",
      entityType: "company_entity",
      scope: "global"
    });

    expect(() => service.verify(issued.createTarget, {
      actorUserId: "actor-2",
      scene: "company_entity",
      entityType: "company_entity",
      scope: "global"
    })).toThrow("新建目标令牌无效");
    expect(() => service.verify(issued.createTarget, {
      actorUserId: "actor-1",
      scene: "business_party",
      entityType: "company_entity",
      scope: "global"
    })).toThrow("新建目标令牌无效");
    expect(() => service.verify(issued.createTarget, {
      actorUserId: "actor-1",
      scene: "company_entity",
      entityType: "company_entity",
      scope: "project",
      projectId: "project-1"
    })).toThrow("新建目标令牌无效");
  });

  it("binds a business-party target to its server-owned purpose", () => {
    const service = new BusinessEntryCreateTargetService();
    const probe = service.issue({
      actorUserId: "actor-1",
      scene: "business_party",
      entityType: "business_party",
      scope: "global",
      action: "business_party.create",
      definitionKey: "business_party",
      definitionVersion: 1,
      purpose: "definition_probe"
    });
    const expected = {
      actorUserId: "actor-1",
      scene: "business_party",
      entityType: "business_party",
      scope: "global" as const,
      action: "business_party.create",
      definitionKey: "business_party",
      definitionVersion: 1
    };

    expect(service.verify(probe.createTarget, {
      ...expected,
      purpose: "definition_probe"
    })).toMatchObject({ purpose: "definition_probe" });
    expect(() => service.verify(probe.createTarget, {
      ...expected,
      purpose: "submission"
    })).toThrow("新建目标令牌无效");
  });

  it("keeps probe and submission targets mutually exclusive", () => {
    const service = new BusinessEntryCreateTargetService();
    const claims = {
      actorUserId: "actor-1",
      scene: "business_party",
      entityType: "business_party",
      scope: "global" as const,
      action: "business_party.create",
      definitionKey: "business_party",
      definitionVersion: 1
    };
    const probe = service.issue({ ...claims, purpose: "definition_probe" });
    const submission = service.issue({ ...claims, purpose: "submission" });

    expect(submission.createTarget).not.toBe(probe.createTarget);
    expect(() => service.verify(probe.createTarget, { ...claims, purpose: "submission" }))
      .toThrow("新建目标令牌无效");
    expect(() => service.verify(submission.createTarget, { ...claims, purpose: "definition_probe" }))
      .toThrow("新建目标令牌无效");
  });

  describe("production independent secret validation", () => {
    const originalEnv = { ...process.env };
    const validAccess = "a".repeat(40);
    const validRefresh = "b".repeat(40);
    const validDownload = "c".repeat(40);
    const validSms = "d".repeat(40);
    const validLedger = "e".repeat(40);

    beforeEach(() => {
      process.env = {
        ...originalEnv,
        NODE_ENV: "production",
        JWT_ACCESS_SECRET: validAccess,
        JWT_REFRESH_SECRET: validRefresh,
        FILE_DOWNLOAD_SECRET: validDownload,
        SMS_CODE_SECRET: validSms,
        OPERATING_LEDGER_DB_WRITE_SECRET: validLedger
      };
      delete process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET;
      delete process.env.AUTH_TRUSTED_DEVICE_SECRET;
      delete process.env.AUTH_2FA_CHALLENGE_SECRET;
      delete process.env.AUTH_REQUIRE_INDEPENDENT_SECRETS;
    });

    afterEach(() => {
      jest.restoreAllMocks();
      process.env = { ...originalEnv };
    });

    it("warns without crashing startup when BUSINESS_ENTRY_CREATE_TARGET_SECRET is unset or empty string", () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      for (const value of [undefined, "", "   "]) {
        if (value === undefined) delete process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET;
        else process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET = value;
        const service = new BusinessEntryCreateTargetService();
        const issued = service.issue({
          actorUserId: "actor-1",
          scene: "company_entity",
          entityType: "company_entity",
          scope: "global"
        });
        expect(
          service.verify(issued.createTarget, {
            actorUserId: "actor-1",
            scene: "company_entity",
            entityType: "company_entity",
            scope: "global"
          }).actorUserId
        ).toBe("actor-1");
      }
      warnSpy.mockRestore();
    });

    it("blocks startup when AUTH_REQUIRE_INDEPENDENT_SECRETS=true and BUSINESS_ENTRY_CREATE_TARGET_SECRET is unset", () => {
      process.env.AUTH_REQUIRE_INDEPENDENT_SECRETS = "true";
      expect(() => new BusinessEntryCreateTargetService()).toThrow("BUSINESS_ENTRY_CREATE_TARGET_SECRET");
    });

    it.each([
      ["short", "s".repeat(31)],
      ["placeholder", "replace-with-a-very-long-placeholder-secret"],
      ["reused JWT_ACCESS_SECRET", "a".repeat(40)],
      ["reused JWT_REFRESH_SECRET", "b".repeat(40)],
      ["reused FILE_DOWNLOAD_SECRET", "c".repeat(40)],
      ["reused SMS_CODE_SECRET", "d".repeat(40)],
      ["reused OPERATING_LEDGER_DB_WRITE_SECRET", "e".repeat(40)]
    ])("throws when configured BUSINESS_ENTRY_CREATE_TARGET_SECRET is %s", (_label, badSecret) => {
      process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET = badSecret;
      expect(() => new BusinessEntryCreateTargetService()).toThrow("BUSINESS_ENTRY_CREATE_TARGET_SECRET");
    });

    it("throws when BUSINESS_ENTRY_CREATE_TARGET_SECRET matches AUTH_TRUSTED_DEVICE_SECRET or AUTH_2FA_CHALLENGE_SECRET", () => {
      process.env.AUTH_TRUSTED_DEVICE_SECRET = "t".repeat(40);
      process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET = "t".repeat(40);
      expect(() => new BusinessEntryCreateTargetService()).toThrow("AUTH_TRUSTED_DEVICE_SECRET");

      delete process.env.AUTH_TRUSTED_DEVICE_SECRET;
      process.env.AUTH_2FA_CHALLENGE_SECRET = "g".repeat(40);
      process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET = "g".repeat(40);
      expect(() => new BusinessEntryCreateTargetService()).toThrow("AUTH_2FA_CHALLENGE_SECRET");
    });

    it("accepts a valid independent >=32 char secret in production", () => {
      process.env.BUSINESS_ENTRY_CREATE_TARGET_SECRET = "z".repeat(40);
      const service = new BusinessEntryCreateTargetService();
      const issued = service.issue({
        actorUserId: "actor-1",
        scene: "company_entity",
        entityType: "company_entity",
        scope: "global"
      });
      expect(
        service.verify(issued.createTarget, {
          actorUserId: "actor-1",
          scene: "company_entity",
          entityType: "company_entity",
          scope: "global"
        }).actorUserId
      ).toBe("actor-1");
    });
  });
});
