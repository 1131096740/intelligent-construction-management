import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ClearingService } from "./clearing.service";
import { AffiliateClearingAuthorityService } from "./affiliate-clearing-authority.service";

describe("ClearingEvent & AffiliateClearingAuthorityVersion withdraw", () => {
  describe("ClearingService.withdrawEvent", () => {
    function makeClearingFixture(overrides: {
      workflowStatus?: string;
      versionStatus?: string;
      submittedByUserId?: string;
      hasConfirmation?: boolean;
    } = {}) {
      const event = {
        id: "event-1",
        clearingCaseId: "case-1",
        kind: "withheld",
        workflowStatus: overrides.workflowStatus ?? "submitted",
        revision: 2,
        currentVersionNo: 2,
        createdByUserId: "creator-1"
      };
      const version = {
        id: "ver-2",
        clearingEventId: "event-1",
        clearingCaseId: "case-1",
        versionNo: 2,
        workflowStatus: overrides.versionStatus ?? "submitted",
        amountCents: 50_000n,
        currencyCode: "CNY",
        payableRef: null,
        evidenceLevel: "A",
        payloadSnapshot: { businessReason: "测试扣款" },
        actorSetSnapshot: ["creator-1", "submitter-1"],
        fingerprint: "a".repeat(64),
        previousVersionId: "ver-1",
        createdByUserId: overrides.submittedByUserId ?? "submitter-1"
      };

      const queryRaw = jest.fn().mockResolvedValue([{ id: "event-1" }]);
      const versionCreate = jest.fn().mockResolvedValue({ id: "ver-3" });
      const eventUpdate = jest.fn().mockResolvedValue({ ...event, workflowStatus: "draft", revision: 3, currentVersionNo: 3 });
      const caseUpdate = jest.fn().mockResolvedValue({ id: "case-1", revision: 3 });
      const receiptCreate = jest.fn().mockResolvedValue({ id: "receipt-1" });
      const auditRecord = jest.fn().mockResolvedValue(undefined);

      const tx = {
        $queryRaw: queryRaw,
        clearingCommandReceipt: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: receiptCreate
        },
        clearingEvent: {
          findUnique: jest.fn().mockResolvedValue(event),
          update: eventUpdate
        },
        clearingCase: {
          findUnique: jest.fn().mockResolvedValue({ id: "case-1", projectId: "project-1" }),
          update: caseUpdate
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ contractingMode: "external_affiliate" })
        },
        clearingEventVersion: {
          findUnique: jest.fn().mockResolvedValue(version),
          create: versionCreate
        },
        clearingConfirmation: {
          findUnique: jest.fn().mockResolvedValue(overrides.hasConfirmation ? { id: "conf-1" } : null)
        }
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopes: jest.fn().mockResolvedValue(["contract_director", "finance_director"]),
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["contract_director", "finance_director"])
      };
      const service = new ClearingService(
        prisma as never,
        roles as never,
        {} as never,
        { record: auditRecord } as never,
        {} as never,
        {} as never
      );
      return { service, queryRaw, versionCreate, eventUpdate, auditRecord };
    }

    it("withdraws submitted clearing event by appending a new draft version (immutable-safe)", async () => {
      const { service, queryRaw, versionCreate, eventUpdate, auditRecord } = makeClearingFixture();

      const res = await service.withdrawEvent("submitter-1", "event-1", {
        expectedRevision: 2,
        reason: "金额待调整"
      });

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(versionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            versionNo: 3,
            workflowStatus: "draft",
            previousVersionId: "ver-2",
            createdByUserId: "submitter-1"
          })
        })
      );
      expect(eventUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            workflowStatus: "draft",
            currentVersionNo: 3,
            revision: { increment: 1 }
          })
        })
      );
      expect(auditRecord).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: "clearing.event.withdraw",
          businessType: "clearing_event",
          businessId: "event-1"
        })
      );
      expect(res).toEqual(expect.objectContaining({ workflowStatus: "draft", revision: 3 }));
    });

    it("rejects non-submitter with 403 Forbidden", async () => {
      const { service } = makeClearingFixture({ submittedByUserId: "submitter-1" });
      await expect(service.withdrawEvent("other-user", "event-1")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("rejects confirmed clearing event with 409 Conflict", async () => {
      const { service } = makeClearingFixture({ workflowStatus: "confirmed" });
      await expect(service.withdrawEvent("submitter-1", "event-1")).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("AffiliateClearingAuthorityService.withdrawAuthority", () => {
    function makeAuthorityFixture(overrides: { status?: string; submittedByUserId?: string | null } = {}) {
      const authority = {
        id: "auth-1",
        projectId: "project-1",
        status: overrides.status ?? "submitted",
        authoritySnapshotRef: "acv_123456",
        authorityFingerprint: "b".repeat(64),
        coverageKind: "PERSON",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        effectiveTo: null,
        createdByUserId: "creator-1",
        submittedByUserId: overrides.submittedByUserId !== undefined ? overrides.submittedByUserId : "submitter-1"
      };

      const queryRaw = jest.fn().mockResolvedValue([{ id: "auth-1" }]);
      const update = jest.fn().mockResolvedValue({ ...authority, status: "draft", submittedByUserId: null, submittedAt: null });
      const auditRecord = jest.fn().mockResolvedValue(undefined);

      const tx = {
        $queryRaw: queryRaw,
        affiliateClearingAuthorityVersion: {
          findUnique: jest.fn().mockResolvedValue(authority),
          update
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ contractingMode: "external_affiliate" })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopes: jest.fn().mockResolvedValue(["contract_director", "finance_director"])
      };
      const service = new AffiliateClearingAuthorityService(
        prisma as never,
        roles as never,
        {} as never,
        { record: auditRecord } as never
      );
      return { service, queryRaw, update, auditRecord };
    }

    it("withdraws submitted authority version back to draft with row lock and audit", async () => {
      const { service, queryRaw, update, auditRecord } = makeAuthorityFixture();

      const res = await service.withdrawAuthority("submitter-1", "auth-1", { reason: "需补充工资依据" });

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith({
        where: { id: "auth-1" },
        data: {
          status: "draft",
          submittedByUserId: null,
          submittedAt: null,
          returnReason: "需补充工资依据"
        }
      });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: "clearing.authority.withdraw",
          businessType: "affiliate_clearing_authority",
          businessId: "auth-1"
        })
      );
      expect(res.status).toBe("draft");
    });

    it("rejects non-submitter with 403 Forbidden", async () => {
      const { service } = makeAuthorityFixture({ submittedByUserId: "submitter-1" });
      await expect(service.withdrawAuthority("other-user", "auth-1")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("rejects confirmed authority version with 409 Conflict", async () => {
      const { service } = makeAuthorityFixture({ status: "confirmed" });
      await expect(service.withdrawAuthority("submitter-1", "auth-1")).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
