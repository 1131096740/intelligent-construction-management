import { ForbiddenException } from "@nestjs/common";
import { LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { FileService } from "./file.service";
import { EXPENSE_CURRENT_ROLE_SCOPE } from "../expense-claim/expense-claim-parallel-approval";
import { CONTRACT_PARALLEL_DUTY_RESOURCE } from "../contract/contract-parallel-duty-access";
import { GENERAL_REQUEST_DUTY_RESOURCE } from "../general-procurement/general-procurement-request-access";

function makeBaseTx(overrides: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
      const sql = typeof query?.sql === "string"
        ? query.sql
        : Array.isArray(query?.strings)
          ? query.strings.join("?")
          : "";
      if (sql.includes("to_regclass") || sql.includes("state")) {
        return [{ state: "absent" }];
      }
      return [];
    }),
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
    approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
    fileObject: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({
        id: "file-1",
        bucket: "private-local",
        objectKey: "uploads/file-1.pdf",
        originalName: "附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: 256,
        uploadedByUserId: "initiator-1",
        storageStatus: "active"
      })
    },
    auditLog: { create: jest.fn() },
    ...overrides
  };
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !(prop in target) && prop !== "then") {
        target[prop] = {
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
          groupBy: jest.fn().mockResolvedValue([]),
          count: jest.fn().mockResolvedValue(0)
        };
      }
      return Reflect.get(target, prop, receiver);
    }
  });
}

function makeService(tx: Record<string, unknown>) {
  const prisma = {
    $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(tx))
  };
  const audit = { record: jest.fn() };
  const storage = { bucketName: jest.fn().mockReturnValue("private-local"), read: jest.fn() };
  return new FileService(prisma as never, audit as never, storage as never);
}

function makeRoleResolvers(roleMap: Record<string, { global?: string[]; projects?: Record<string, string[]> }>) {
  const allRoles = new Set<string>();
  for (const cfg of Object.values(roleMap)) {
    for (const r of cfg.global ?? []) allRoles.add(r);
    for (const roles of Object.values(cfg.projects ?? {})) {
      for (const r of roles) allRoles.add(r);
    }
  }
  const positions = [...allRoles].map((key) => ({ id: `pos-${key}`, key }));
  return {
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string; projectId?: string | null; OR?: Array<{ projectId: string | null }> } }) => {
        const cfg = roleMap[where.userId];
        if (!cfg) return [];
        if (Array.isArray(where.OR)) {
          const out: Array<{ userId: string; positionId: string; projectId: string | null }> = [];
          for (const branch of where.OR) {
            if (branch.projectId === null) {
              for (const role of cfg.global ?? []) {
                out.push({ userId: where.userId, positionId: `pos-${role}`, projectId: null });
              }
            } else if (typeof branch.projectId === "string") {
              for (const role of cfg.projects?.[branch.projectId] ?? []) {
                out.push({ userId: where.userId, positionId: `pos-${role}`, projectId: branch.projectId });
              }
            }
          }
          return out;
        }
        if (where.projectId === null) {
          return (cfg.global ?? []).map((role) => ({ userId: where.userId, positionId: `pos-${role}`, projectId: null }));
        }
        if (typeof where.projectId === "string") {
          return (cfg.projects?.[where.projectId] ?? []).map((role) => ({
            userId: where.userId,
            positionId: `pos-${role}`,
            projectId: where.projectId
          }));
        }
        return [];
      })
    },
    projectMember: {
      findMany: jest.fn(async ({ where }: { where: { userId: string; projectId: string } }) => {
        const cfg = roleMap[where.userId];
        return (cfg?.projects?.[where.projectId] ?? []).map((positionKey) => ({
          userId: where.userId,
          projectId: where.projectId,
          positionKey
        }));
      })
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const ids = where?.id?.in;
        if (!ids) return positions;
        return positions.filter((p) => ids.includes(p.id));
      })
    }
  };
}

describe("PR 3 Phase 3b: FileService ACL, serial expense scope, full-chain downstream & delegation", () => {
  describe("1. Serial dynamic-scope expense claim attachment access", () => {
    const buildExpenseTx = (opts: {
      claimStatus?: string;
      currentNodeIndex?: number;
      roles: Record<string, { global?: string[]; projects?: Record<string, string[]> }>;
      delegations?: Array<Record<string, unknown>>;
    }) => {
      const claimStatus = opts.claimStatus ?? "approval_pending";
      const frozenNodes = [
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "材料主管审核",
          mode: "any",
          roleKeys: ["material_director"],
          approvedRoleKeys: opts.currentNodeIndex ? ["material_director"] : [],
          candidatePolicy: EXPENSE_CURRENT_ROLE_SCOPE,
          roleScopesByRole: { material_director: "global" }
        },
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "预算主管审核",
          mode: "any",
          roleKeys: ["budget_director"],
          approvedRoleKeys: [],
          candidatePolicy: EXPENSE_CURRENT_ROLE_SCOPE,
          roleScopesByRole: { budget_director: "global" }
        }
      ];
      return makeBaseTx({
        ...makeRoleResolvers(opts.roles),
        $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
          const sql = typeof query?.sql === "string"
            ? query.sql
            : Array.isArray(query?.strings)
              ? query.strings.join("?")
              : "";
          if (sql.includes("ExpenseClaimAttachment")) {
            return [{ expenseClaimId: "claim-1", attachedByUserId: "handler-1", removedAt: null }];
          }
          if (sql.includes("to_regclass") || sql.includes("state")) {
            return [{ state: "absent" }];
          }
          return [];
        }),
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: "claim-1",
            status: claimStatus,
            linkedProcurementKind: null,
            projectId: "proj-1",
            applicantUserId: "applicant-1",
            handledByUserId: "handler-1",
            approvalInstanceId: "inst-exp-1"
          })
        },
        approvalInstance: {
          findUnique: jest.fn().mockResolvedValue({
            id: "inst-exp-1",
            businessType: "expense_claim",
            businessId: "claim-1",
            status: claimStatus === "draft" ? "withdrawn" : "in_progress",
            currentNodeIndex: opts.currentNodeIndex ?? 0,
            frozenNodes
          })
        },
        approvalDelegation: {
          findMany: jest.fn().mockResolvedValue(opts.delegations ?? [])
        }
      });
    };

    it("allows active and downstream serial EXPENSE_CURRENT_ROLE_SCOPE approvers, blocks super_admin and drafts", async () => {
      const roles = {
        "mat-dir": { global: ["material_director"] },
        "bud-dir": { global: ["budget_director"] },
        "sa-dual": { global: ["super_admin", "material_director"] },
        "outsider": { projects: { "proj-1": ["engineering_foreman"] } }
      };
      const tx = buildExpenseTx({ roles, currentNodeIndex: 0 });
      const svc = makeService(tx);

      // Active node 0 dynamic-scope serial approver -> allowed (previously 403!)
      await expect(svc.assertCanDownloadFile(tx as never, "file-1", "mat-dir")).resolves.toMatchObject({ id: "file-1" });
      // Downstream serial node 1 dynamic-scope approver -> allowed
      await expect(svc.assertCanDownloadFile(tx as never, "file-1", "bud-dir")).resolves.toMatchObject({ id: "file-1" });
      // super_admin (even holding material_director) -> DENIED
      await expect(svc.assertCanDownloadFile(tx as never, "file-1", "sa-dual")).rejects.toBeInstanceOf(ForbiddenException);
      // Unrelated project role -> DENIED
      await expect(svc.assertCanDownloadFile(tx as never, "file-1", "outsider")).rejects.toBeInstanceOf(ForbiddenException);

      // Draft privacy: neither active/downstream approver nor applicant may read draft attachment
      const draftTx = buildExpenseTx({ claimStatus: "draft", roles });
      const draftSvc = makeService(draftTx);
      await expect(draftSvc.assertCanDownloadFile(draftTx as never, "file-1", "handler-1")).resolves.toMatchObject({ id: "file-1" });
      await expect(draftSvc.assertCanDownloadFile(draftTx as never, "file-1", "mat-dir")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(draftSvc.assertCanDownloadFile(draftTx as never, "file-1", "bud-dir")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(draftSvc.assertCanDownloadFile(draftTx as never, "file-1", "applicant-1")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("denies global standing delegation, inactive dynamic-scope users, proxy beneficiary on draft expense approval form, and never-submitted abandoned expense drafts", async () => {
      const now = Date.now();
      const roles = {
        "mat-dir": { global: ["material_director"] },
        "bud-dir": { global: ["budget_director"] },
        "delegate-1": { projects: { "proj-1": ["employee"] } }
      };
      // P0-1: expense_claim does NOT support global standing delegations -> DENIED
      const globalDelegationTx = buildExpenseTx({
        roles,
        delegations: [
          {
            fromUserId: "bud-dir",
            toUserId: "delegate-1",
            enabled: true,
            startsAt: new Date(now - 60_000),
            endsAt: new Date(now + 60_000),
            actionKey: null,
            resourceType: null,
            resourceId: null
          }
        ]
      });
      await expect(makeService(globalDelegationTx).assertCanDownloadFile(globalDelegationTx as never, "file-1", "delegate-1")).rejects.toBeInstanceOf(ForbiddenException);

      // P2-1: inactive user with retained role MUST NOT read serial dynamic-scope expense attachment
      const inactiveTx = buildExpenseTx({ roles });
      (inactiveTx.user as { findUnique: jest.Mock }).findUnique.mockResolvedValue({ isActive: false });
      await expect(makeService(inactiveTx).assertCanDownloadFile(inactiveTx as never, "file-1", "mat-dir")).rejects.toBeInstanceOf(ForbiddenException);

      // P2-2: proxy beneficiary stored as instance.applicantUserId MUST NOT bypass handledByUserId-only draft guard on approval form
      const proxyDraftTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-exp-draft",
            businessType: "expense_claim",
            businessId: "claim-proxy",
            status: "withdrawn",
            applicantUserId: "beneficiary-1",
            currentNodeIndex: 0,
            frozenNodes: []
          })
        },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: "claim-proxy",
            status: "draft",
            submittedAt: null,
            approvalInstanceId: null,
            applicantUserId: "beneficiary-1",
            handledByUserId: "handler-1",
            projectId: "proj-1"
          })
        }
      });
      await expect(makeService(proxyDraftTx).assertCanViewApprovalFlow("expense_claim", "claim-proxy", "beneficiary-1")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(makeService(proxyDraftTx).assertCanViewApprovalFlow("expense_claim", "claim-proxy", "handler-1")).resolves.toBeUndefined();

      // P1-6: never-submitted abandoned expense draft is strictly handler-only
      const abandonedTx = buildExpenseTx({ claimStatus: "abandoned", roles });
      (abandonedTx.expenseClaim as { findUnique: jest.Mock }).findUnique.mockResolvedValue({
        id: "claim-1",
        status: "abandoned",
        submittedAt: null,
        linkedProcurementKind: null,
        projectId: "proj-1",
        applicantUserId: "applicant-1",
        handledByUserId: "handler-1",
        approvalInstanceId: null
      });
      await expect(makeService(abandonedTx).assertCanDownloadFile(abandonedTx as never, "file-1", "mat-dir")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(makeService(abandonedTx).assertCanDownloadFile(abandonedTx as never, "file-1", "handler-1")).resolves.toMatchObject({ id: "file-1" });
    });
  });

  describe("2. assertApprovalFormBusinessAccess for spot_procurement_version, spot_procurement_payment, and outbound_loan D11", () => {
    it("allows authorized non-participant executives/accountant/directors on spot_procurement_version and spot_procurement_payment while denying unauthorized & drafts", async () => {
      const roles = {
        "u-chair": { global: ["chairman"] },
        "u-acc": { global: ["finance_accountant"] },
        "u-md": { global: ["material_director"] },
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-emp": { projects: { "proj-1": ["employee"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const makeSpotTx = (businessType: string, status = "approval_pending") =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-spot-1",
              businessType,
              businessId: "spot-biz-1",
              status: status === "approved" ? "approved" : "in_progress",
              applicantUserId: "initiator-1",
              frozenNodes: []
            })
          },
          spotProcurementVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "spot-biz-1",
              procurementId: "sp-1",
              handlerUserId: "initiator-1",
              status
            })
          },
          spotProcurement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "sp-1",
              projectId: "proj-1",
              applicantUserId: "initiator-1",
              handlerUserId: "initiator-1",
              status
            })
          },
          spotProcurementPayment: {
            findUnique: jest.fn().mockResolvedValue({
              id: "spot-biz-1",
              projectId: "proj-1",
              handlerUserId: "initiator-1",
              status
            })
          }
        });

      for (const businessType of ["spot_procurement_version", "spot_procurement_payment"]) {
        const tx = makeSpotTx(businessType, "approved");
        const svc = makeService(tx);
        for (const allowedUser of ["u-chair", "u-acc", "u-md", "u-pm"]) {
          await expect(svc.canViewApprovalFlow(businessType, "spot-biz-1", allowedUser)).resolves.toBe(true);
          await expect(svc.assertCanDownloadApprovalFormByBusiness(businessType, "spot-biz-1", allowedUser)).resolves.toBeUndefined();
        }
        for (const deniedUser of ["u-emp", "u-sa"]) {
          await expect(svc.canViewApprovalFlow(businessType, "spot-biz-1", deniedUser)).resolves.toBe(false);
          await expect(svc.assertCanDownloadApprovalFormByBusiness(businessType, "spot-biz-1", deniedUser)).rejects.toBeInstanceOf(ForbiddenException);
        }

        // Draft privacy: non-owner executive denied
        const draftTx = makeSpotTx(businessType, "draft");
        await expect(makeService(draftTx).canViewApprovalFlow(businessType, "spot-biz-1", "u-chair")).resolves.toBe(false);
      }
    });

    it("enforces D11 7-role confidentiality on outbound_loan and outbound_loan_write_off approval form access", async () => {
      const roles: Record<string, { global?: string[]; projects?: Record<string, string[]> }> = {
        "u-contract-dir": { global: ["contract_director"] },
        "u-comp-staff": { global: ["comprehensive_staff"] },
        "u-mat-dir": { global: ["material_director"] },
        "u-sa": { global: ["super_admin"] }
      };
      for (const role of LOAN_LEDGER_READ_ROLE_KEYS) {
        roles[`u-${role}`] = { global: [role] };
      }
      const makeLoanTx = (businessType: "outbound_loan" | "outbound_loan_write_off") =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-loan-1",
              businessType,
              businessId: "loan-1",
              status: "approved",
              applicantUserId: "initiator-1",
              frozenNodes: []
            })
          },
          outboundLoan: {
            findUnique: jest.fn().mockResolvedValue({
              id: "loan-1",
              entryMode: "approval",
              status: "approved_pending_disbursement",
              projectId: "proj-1",
              createdByUserId: "initiator-1"
            })
          },
          outboundLoanWriteOff: {
            findUnique: jest.fn().mockResolvedValue({
              id: "loan-1",
              status: "approved",
              projectId: "proj-1",
              requestedByUserId: "initiator-1"
            })
          }
        });

      for (const businessType of ["outbound_loan", "outbound_loan_write_off"] as const) {
        const tx = makeLoanTx(businessType);
        const svc = makeService(tx);
        for (const role of LOAN_LEDGER_READ_ROLE_KEYS) {
          await expect(svc.canViewApprovalFlow(businessType, "loan-1", `u-${role}`)).resolves.toBe(true);
        }
        for (const denied of ["u-contract-dir", "u-comp-staff", "u-mat-dir", "u-sa"]) {
          await expect(svc.canViewApprovalFlow(businessType, "loan-1", denied)).resolves.toBe(false);
        }
      }
    });
  });

  describe("3. resolveApprovalProjectId (6 missing types) & isBusinessRecordStakeholder (5+ missing types)", () => {
    it("resolves projectId for all 6 newly added project-scoped approval business types", async () => {
      const tx = makeBaseTx({
        spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ procurementId: "sp-1" }) },
        spotProcurement: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-spot-ver" }) },
        spotProcurementPayment: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-spot-pay" }) },
        temporaryContractAdvanceExpenseConversion: { findUnique: jest.fn().mockResolvedValue({ temporaryAdvanceId: "adv-1", advance: { projectId: "p-tca-conv" } }) },
        projectFinancingQuota: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-pfq" }) },
        projectSettlementExceptionQuota: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-pseq" }) },
        contractSealTask: { findUnique: jest.fn().mockResolvedValue({ contractVersionId: "cv-1" }) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "c-1" }) },
        contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "p-seal" }) }
      });
      const svc = makeService(tx) as unknown as {
        resolveApprovalProjectId(client: unknown, businessType: string, businessId: string): Promise<string | null>;
      };

      expect(await svc.resolveApprovalProjectId(tx, "spot_procurement_version", "id-1")).toBe("p-spot-ver");
      expect(await svc.resolveApprovalProjectId(tx, "spot_procurement_payment", "id-1")).toBe("p-spot-pay");
      expect(await svc.resolveApprovalProjectId(tx, "temporary_contract_advance_expense_conversion", "id-1")).toBe("p-tca-conv");
      expect(await svc.resolveApprovalProjectId(tx, "project_financing_quota", "id-1")).toBe("p-pfq");
      expect(await svc.resolveApprovalProjectId(tx, "contract_seal", "id-1")).toBe("p-seal");
    });

    it("recognizes record stakeholders for all 5+ newly added business types while honoring draft privacy", async () => {
      const tx = makeBaseTx({
        projectExpenseRequest: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", applicantUserId: "u-per", handlerUserId: "u-other" }) },
        projectFinancingQuota: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", requestedByUserId: "u-pfq", approvedByUserId: null }) },
        projectSettlementExceptionQuota: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", requestedByUserId: "u-pseq", approvedByUserId: null }) },
        spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", procurementId: "sp-1", handlerUserId: "u-spv", createdByUserId: "u-other" }) },
        spotProcurement: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", applicantUserId: "u-sp-app", handlerUserId: "u-other" }) },
        spotProcurementPayment: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", handlerUserId: "u-spp", createdByUserId: "u-other" }) }
      });
      const svc = makeService(tx) as unknown as {
        isBusinessRecordStakeholder(client: unknown, businessType: string, businessId: string, actorId: string): Promise<boolean>;
      };

      expect(await svc.isBusinessRecordStakeholder(tx, "project_expense_request", "id-1", "u-per")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "project_financing_quota", "id-1", "u-pfq")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "spot_procurement_version", "id-1", "u-spv")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "spot_procurement_version", "id-1", "u-sp-app")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "spot_procurement_payment", "id-1", "u-spp")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "project_financing_quota", "id-1", "stranger")).toBe(false);
    });
  });

  describe("4. Strict delegation matrix, governed node safety, abandoned draft privacy & full-chain downstream access", () => {
    const now = Date.now();
    const globalDelegation = (fromUserId: string, toUserId: string, endsOffsetMs = 60_000) => ({
      fromUserId,
      toUserId,
      enabled: true,
      startsAt: new Date(now - 60_000),
      endsAt: new Date(now + endsOffsetMs),
      actionKey: null,
      resourceType: null,
      resourceId: null
    });
    const scopedDelegation = (
      fromUserId: string,
      toUserId: string,
      actionKey: string,
      resourceType: string,
      resourceId: string,
      endsOffsetMs = 60_000
    ) => ({
      fromUserId,
      toUserId,
      enabled: true,
      startsAt: new Date(now - 60_000),
      endsAt: new Date(now + endsOffsetMs),
      actionKey,
      resourceType,
      resourceId
    });

    it("enforces exact scoped delegation on outbound_loan (denies global delegation & wrong scope), preserves D11 7-role isolation & draft/abandoned privacy", async () => {
      const roles = {
        "u-fd": { global: ["finance_director"] },
        "u-del": { projects: { "proj-1": ["employee"] } },
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const serialNodes = [
        { protocolVersion: 1, executionMode: "serial", name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], roleScopesByRole: { project_manager: "project" } },
        { protocolVersion: 1, executionMode: "serial", name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], roleScopesByRole: { finance_director: "global" } }
      ];
      const makeApprovalLoanTx = (delegations: Array<Record<string, unknown>>) =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          outboundLoan: {
            findUnique: jest.fn().mockResolvedValue({
              id: "loan-1",
              entryMode: "approval",
              status: "approval_pending",
              projectId: "proj-1",
              createdByUserId: "initiator-1",
              approvalInstanceId: "inst-ol-1"
            })
          },
          approvalInstance: {
            findUnique: jest.fn().mockResolvedValue({
              id: "inst-ol-1",
              businessType: "outbound_loan",
              businessId: "loan-1",
              status: "approval_pending",
              currentNodeIndex: 0,
              frozenNodes: serialNodes
            })
          },
          approvalDelegation: {
            findMany: jest.fn().mockResolvedValue(delegations)
          }
        });

      // P0-1: Global standing delegation MUST be DENIED on outbound_loan (preserves D11 7-role boundary!)
      const globalLoanTx = makeApprovalLoanTx([globalDelegation("u-fd", "u-del")]);
      await expect(makeService(globalLoanTx).assertCanDownloadFile(globalLoanTx as never, "file-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      // P0-1: Non-numeric suffix or wrong actionKey/resourceType MUST be DENIED (never escalate to instance-level!)
      const badScopeLoanTx = makeApprovalLoanTx([
        scopedDelegation("u-fd", "u-del", "outbound_loan.review", "outbound_loan", "inst-ol-1:all"),
        scopedDelegation("u-fd", "u-del", "wrong.action", "outbound_loan", "inst-ol-1:1")
      ]);
      await expect(makeService(badScopeLoanTx).assertCanDownloadFile(badScopeLoanTx as never, "file-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      // Exact scoped delegation for node 1 (finance_director) -> ALLOWED; super_admin -> DENIED
      const validScopedLoanTx = makeApprovalLoanTx([
        scopedDelegation("u-fd", "u-del", "outbound_loan.review", "outbound_loan", "inst-ol-1:1")
      ]);
      await expect(makeService(validScopedLoanTx).assertCanDownloadFile(validScopedLoanTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });
      await expect(makeService(validScopedLoanTx).assertCanDownloadFile(validScopedLoanTx as never, "file-1", "u-sa")).rejects.toBeInstanceOf(ForbiddenException);

      // Draft AND abandoned privacy: even finance_director is DENIED; creator allowed
      for (const privateStatus of ["draft", "abandoned"] as const) {
        const privateTx = makeBaseTx({
          ...makeRoleResolvers(roles),
          outboundLoan: {
            findUnique: jest.fn().mockResolvedValue({
              id: "loan-1",
              entryMode: "approval",
              status: privateStatus,
              projectId: "proj-1",
              createdByUserId: "initiator-1",
              approvalInstanceId: null
            })
          }
        });
        await expect(makeService(privateTx).assertCanDownloadFile(privateTx as never, "file-1", "u-fd")).rejects.toBeInstanceOf(ForbiddenException);
        await expect(makeService(privateTx).assertCanDownloadFile(privateTx as never, "file-1", "initiator-1")).resolves.toMatchObject({ id: "file-1" });
      }

      // Backfill D11 7-role isolation: project_manager is DENIED
      const backfillTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        outboundLoan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "loan-bf-1",
            entryMode: "backfill",
            status: "pending_review",
            projectId: "proj-1",
            createdByUserId: "initiator-1",
            approvalInstanceId: null
          })
        }
      });
      await expect(makeService(backfillTx).assertCanDownloadFile(backfillTx as never, "file-1", "u-pm")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(makeService(backfillTx).assertCanDownloadFile(backfillTx as never, "file-1", "u-fd")).resolves.toMatchObject({ id: "file-1" });
    });

    it("enforces delegation matrix & downstream visibility across external_contract_application, general_procurement, company_transfer, temporary_contract_advance, and V2 pending contract_version PDFs", async () => {
      const roles = {
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-bd": { global: ["budget_director"] },
        "u-cd": { global: ["comprehensive_director"] },
        "u-del": { projects: { "proj-1": ["employee"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const serialNodes = [
        { protocolVersion: 1, executionMode: "serial", name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], roleScopesByRole: { project_manager: "project" } },
        { protocolVersion: 1, executionMode: "serial", name: "预算主管", mode: "any", roleKeys: ["budget_director"], approvedRoleKeys: [], roleScopesByRole: { budget_director: "global" } }
      ];

      // A) external_contract_application: global standing delegation allowed; expired/draft/abandoned denied
      const extTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        externalContractApplicationFile: {
          findFirst: jest.fn().mockResolvedValue({
            application: { id: "ext-1", projectId: "proj-1", status: "in_approval", submittedAt: new Date(now), approvalInstanceId: "inst-ext-1", applicantUserId: "initiator-1" }
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-ext-1",
            businessType: "external_contract_application",
            businessId: "ext-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: serialNodes
          })
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([globalDelegation("u-bd", "u-del")]) }
      });
      await expect(makeService(extTx).assertCanDownloadFile(extTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });

      const extExpiredTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        externalContractApplicationFile: {
          findFirst: jest.fn().mockResolvedValue({
            application: { id: "ext-1", projectId: "proj-1", status: "in_approval", submittedAt: new Date(now), approvalInstanceId: "inst-ext-1", applicantUserId: "initiator-1" }
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-ext-1",
            businessType: "external_contract_application",
            businessId: "ext-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: serialNodes
          })
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([globalDelegation("u-bd", "u-del", -1_000)]) }
      });
      await expect(makeService(extExpiredTx).assertCanDownloadFile(extExpiredTx as never, "file-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      for (const privStatus of ["draft", "abandoned"] as const) {
        const extPrivTx = makeBaseTx({
          ...makeRoleResolvers(roles),
          externalContractApplicationFile: {
            findFirst: jest.fn().mockResolvedValue({
              application: { id: "ext-1", projectId: "proj-1", status: privStatus, submittedAt: null, approvalInstanceId: null, applicantUserId: "initiator-1" }
            })
          }
        });
        await expect(makeService(extPrivTx).assertCanDownloadFile(extPrivTx as never, "file-1", "u-pm")).rejects.toBeInstanceOf(ForbiddenException);
      }

      // B) general_procurement V2: global delegation DENIED; exact scoped delegation ALLOWED
      const makeGpTx = (delegations: Array<Record<string, unknown>>) =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          generalProcurement: {
            findFirst: jest.fn().mockResolvedValue({
              id: "gp-1",
              projectId: "proj-1",
              requestProtocolVersion: 2,
              status: "approval_pending",
              applicantUserId: "initiator-1",
              approvalInstanceId: "inst-gp-1"
            })
          },
          approvalInstance: {
            findUnique: jest.fn().mockResolvedValue({
              id: "inst-gp-1",
              businessType: "general_procurement",
              businessId: "gp-1",
              status: "in_progress",
              currentNodeIndex: 0,
              frozenNodes: [
                { protocolVersion: 1, executionMode: "serial", name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], roleScopesByRole: { comprehensive_director: "global" } }
              ]
            })
          },
          approvalDelegation: { findMany: jest.fn().mockResolvedValue(delegations) }
        });
      const gpGlobalTx = makeGpTx([globalDelegation("u-cd", "u-del")]);
      await expect(makeService(gpGlobalTx).assertCanDownloadFile(gpGlobalTx as never, "file-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);
      const gpScopedTx = makeGpTx([scopedDelegation("u-cd", "u-del", "general_procurement.approve", GENERAL_REQUEST_DUTY_RESOURCE, "inst-gp-1:0")]);
      await expect(makeService(gpScopedTx).assertCanDownloadFile(gpScopedTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });

      // C) company_transfer: serial project_manager ALLOWED; global delegation DENIED; abandoned DENIED to non-owner
      const ctTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        companyTransfer: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ct-1",
            sourceProjectId: "proj-1",
            destinationProjectId: "proj-1",
            status: "submitted",
            applicantUserId: "initiator-1",
            approvalInstanceId: "inst-ct-1"
          })
        },
        approvalInstance: {
          findUnique: jest.fn().mockResolvedValue({
            id: "inst-ct-1",
            businessType: "company_transfer",
            businessId: "ct-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: serialNodes
          })
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([globalDelegation("u-bd", "u-del")]) }
      });
      await expect(makeService(ctTx).assertCanDownloadFile(ctTx as never, "file-1", "u-pm")).resolves.toMatchObject({ id: "file-1" });
      await expect(makeService(ctTx).assertCanDownloadFile(ctTx as never, "file-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      // D) temporary_contract_advance: downstream serial approver ALLOWED; global delegation DENIED; never-submitted abandoned DENIED
      const tcaTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        temporaryContractAdvanceAttachment: {
          findFirst: jest.fn().mockResolvedValue({
            advance: { id: "tca-1", projectId: "proj-1", status: "approval_pending", applicantUserId: "initiator-1" }
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-tca-1",
            businessType: "temporary_contract_advance",
            businessId: "tca-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: serialNodes
          })
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([globalDelegation("u-bd", "u-del")]) }
      });
      await expect(makeService(tcaTx).assertCanDownloadFile(tcaTx as never, "file-1", "u-bd")).resolves.toMatchObject({ id: "file-1" });
      await expect(makeService(tcaTx).assertCanDownloadFile(tcaTx as never, "file-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      const tcaAbandonedTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        temporaryContractAdvanceAttachment: {
          findFirst: jest.fn().mockResolvedValue({
            advance: { id: "tca-ab", projectId: "proj-1", status: "abandoned", applicantUserId: "initiator-1" }
          })
        },
        approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) }
      });
      await expect(makeService(tcaAbandonedTx).assertCanDownloadFile(tcaAbandonedTx as never, "file-1", "u-pm")).rejects.toBeInstanceOf(ForbiddenException);

      // E) contract_version V2 pending approval form PDF: exact scoped contract.approve/contract_approval_duty ALLOWED; global / wrong-instance / super_admin DENIED
      const fp = "a".repeat(64);
      const contractNodes = [
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "项目经理审批",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: [],
          roleScopesByRole: { project_manager: "project" },
          submissionSnapshot: {
            submissionProtocolVersion: 2,
            contractVersionId: "cv-1",
            applicantUserId: "initiator-1",
            draftRevision: 1,
            documentContentRevision: 1,
            documentContentFingerprint: fp
          }
        }
      ];
      const makePendingContractTx = (delegations: Array<Record<string, unknown>>) =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "cv-1",
              contractId: "c-1",
              status: "in_approval",
              numericProtocolVersion: 2,
              draftRevision: 1,
              documentContentRevision: 1,
              documentContentFingerprint: fp
            })
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              projectId: "proj-1",
              ownerUserId: "initiator-1",
              voidedAt: null
            })
          },
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-cv-1",
              businessType: "contract_version",
              businessId: "cv-1",
              flowType: "contract.approve",
              status: "in_progress",
              applicantUserId: "initiator-1",
              currentNodeIndex: 0,
              frozenNodes: contractNodes
            })
          },
          approvalDelegation: { findMany: jest.fn().mockResolvedValue(delegations) }
        });

      const scopedOkTx = makePendingContractTx([
        scopedDelegation("u-pm", "u-del", "contract.approve", CONTRACT_PARALLEL_DUTY_RESOURCE, "inst-cv-1:0")
      ]);
      await expect(makeService(scopedOkTx).assertCanDownloadContractApprovalForm("cv-1", "u-del")).resolves.toBeUndefined();

      // P0-1: Global delegation MUST NOT unlock pending V2 contract approval form
      const globalContractTx = makePendingContractTx([globalDelegation("u-pm", "u-del")]);
      await expect(makeService(globalContractTx).assertCanDownloadContractApprovalForm("cv-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      // Wrong-instance or wrong-actionKey scoped delegation MUST NOT grant access
      const wrongScopeTx = makePendingContractTx([
        scopedDelegation("u-pm", "u-del", "contract.approve", CONTRACT_PARALLEL_DUTY_RESOURCE, "inst-other:0"),
        scopedDelegation("u-pm", "u-del", "wrong.action", CONTRACT_PARALLEL_DUTY_RESOURCE, "inst-cv-1:0")
      ]);
      await expect(makeService(wrongScopeTx).assertCanDownloadContractApprovalForm("cv-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      // super_admin MUST NOT gain access
      const saContractTx = makePendingContractTx([
        scopedDelegation("u-pm", "u-sa", "contract.approve", CONTRACT_PARALLEL_DUTY_RESOURCE, "inst-cv-1:0")
      ]);
      await expect(makeService(saContractTx).assertCanDownloadContractApprovalForm("cv-1", "u-sa")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("enforces governed candidate freeze, selectedUserId:null fail-closed, serial currentNodeIndex start, countersign approvedRoleKeys & valid assignments (P0-2)", async () => {
      const roles = {
        "u-revoked": { projects: { "proj-1": ["employee"] } },
        "u-new-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-other-fd": { global: ["finance_director"] },
        "u-forged": { projects: { "proj-1": ["employee"] } }
      };
      const tx = makeBaseTx({ ...makeRoleResolvers(roles) });
      const svc = makeService(tx) as unknown as {
        isApprovalParticipantOrPending(
          client: unknown,
          instance: Record<string, unknown>,
          projectId: string | null,
          actorUserId: string
        ): Promise<boolean>;
      };

      // 1) Governed node: stripped role MUST NOT fall back to frozenCandidateUserIds
      const governedStripped = await svc.isApprovalParticipantOrPending(
        tx,
        {
          id: "inst-gov-1",
          businessType: "payment_request",
          businessId: "pay-1",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "财务主管",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              roleScopesByRole: { finance_director: "global" },
              candidateUserIdsByRole: { finance_director: ["u-revoked"] }
            }
          ]
        },
        "proj-1",
        "u-revoked"
      );
      expect(governedStripped).toBe(false);

      // 2) selectedUserId: null MUST fail closed (never fail open)
      const selectedNull = await svc.isApprovalParticipantOrPending(
        tx,
        {
          id: "inst-sel-null",
          businessType: "payment_request",
          businessId: "pay-2",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "项目经理",
              mode: "any",
              roleKeys: ["project_manager"],
              approvedRoleKeys: [],
              selectedUserId: null
            }
          ]
        },
        "proj-1",
        "u-new-pm"
      );
      expect(selectedNull).toBe(false);

      // 3) Serial round at currentNodeIndex=1 MUST NOT grant new role holder access on already-passed node 0
      const passedSerialNode = await svc.isApprovalParticipantOrPending(
        tx,
        {
          id: "inst-ser-passed",
          businessType: "payment_request",
          businessId: "pay-3",
          status: "in_progress",
          currentNodeIndex: 1,
          frozenNodes: [
            { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] },
            { name: "董事长", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: [] }
          ]
        },
        "proj-1",
        "u-new-pm"
      );
      expect(passedSerialNode).toBe(false);

      // 4) Partially-approved countersign (mode: "all") MUST NOT grant access to another holder of an already-approved role
      const approvedCountersignRole = await svc.isApprovalParticipantOrPending(
        tx,
        {
          id: "inst-all-1",
          businessType: "payment_request",
          businessId: "pay-4",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "会签",
              mode: "all",
              roleKeys: ["finance_director", "chairman"],
              approvedRoleKeys: ["finance_director"]
            }
          ]
        },
        "proj-1",
        "u-other-fd"
      );
      expect(approvedCountersignRole).toBe(false);

      // 5) Forged assignment (non-candidate / missing fromRoleKey) MUST be denied
      const forgedAssignment = await svc.isApprovalParticipantOrPending(
        tx,
        {
          id: "inst-assign-forged",
          businessType: "payment_request",
          businessId: "pay-5",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "财务主管",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              candidateUserIdsByRole: { finance_director: ["u-other-fd"] },
              assignments: [{ fromUserId: "u-revoked", toUserId: "u-forged", fromRoleKey: "finance_director", kind: "delegate" }]
            }
          ]
        },
        "proj-1",
        "u-forged"
      );
      expect(forgedAssignment).toBe(false);
    });
  });

  describe("7. P1-10a draft/never-submitted-abandoned attachment privacy & P2-4 returned general_procurement guard", () => {
    it("blocks non-owner project/global role holders from downloading draft & never-submitted abandoned projectExpenseRequest, reserve, and dispute attachments", async () => {
      const roles = {
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-bd": { projects: { "proj-1": ["budget_director"] } },
        "u-fd": { global: ["finance_director"] },
        "u-owner": { projects: { "proj-1": ["employee"] } },
        "u-handler": { projects: { "proj-1": ["employee"] } }
      };

      for (const privStatus of ["draft", "abandoned"] as const) {
        // 1) projectExpenseRequest draft & never-submitted abandoned
        const expTx = makeBaseTx({
          ...makeRoleResolvers(roles),
          projectExpenseRequest: {
            findFirst: jest.fn().mockResolvedValue({
              id: `per-${privStatus}`,
              projectId: "proj-1",
              applicantUserId: "u-owner",
              handlerUserId: "u-handler",
              status: privStatus
            })
          },
          approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) }
        });
        await expect(makeService(expTx).assertCanDownloadFile(expTx as never, "file-1", "u-pm")).rejects.toBeInstanceOf(ForbiddenException);
        await expect(makeService(expTx).assertCanDownloadFile(expTx as never, "file-1", "u-bd")).rejects.toBeInstanceOf(ForbiddenException);
        await expect(makeService(expTx).assertCanDownloadFile(expTx as never, "file-1", "u-fd")).rejects.toBeInstanceOf(ForbiddenException);
        await expect(makeService(expTx).assertCanDownloadFile(expTx as never, "file-1", "u-owner")).resolves.toMatchObject({ id: "file-1" });
        await expect(makeService(expTx).assertCanDownloadFile(expTx as never, "file-1", "u-handler")).resolves.toMatchObject({ id: "file-1" });
      }
    });

    it("P2-4: blocks prior reviewers on returned/draft general_procurement in assertApprovalFormBusinessAccess while allowing applicant", async () => {
      const roles = {
        "u-prior-reviewer": { global: ["comprehensive_director"] },
        "u-applicant": { projects: { "proj-1": ["employee"] } }
      };
      for (const status of ["draft", "returned"] as const) {
        const gpTx = makeBaseTx({
          ...makeRoleResolvers(roles),
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-gp-ret",
              businessType: "general_procurement",
              businessId: "gp-ret-1",
              status: "rejected",
              applicantUserId: "u-applicant",
              currentNodeIndex: 0,
              frozenNodes: [
                {
                  protocolVersion: 1,
                  executionMode: "serial",
                  name: "综合部主管",
                  mode: "any",
                  roleKeys: ["comprehensive_director"],
                  approvedRoleKeys: []
                }
              ]
            })
          },
          approvalActionLog: {
            findFirst: jest.fn().mockResolvedValue({ id: "log-prior-review" }),
            findMany: jest.fn().mockResolvedValue([])
          },
          generalProcurement: {
            findUnique: jest.fn().mockResolvedValue({
              status,
              applicantUserId: "u-applicant",
              projectId: "proj-1"
            })
          }
        });
        await expect(
          makeService(gpTx).assertCanViewApprovalFlow("general_procurement", "gp-ret-1", "u-prior-reviewer")
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          makeService(gpTx).assertCanViewApprovalFlow("general_procurement", "gp-ret-1", "u-applicant")
        ).resolves.toBeUndefined();
      }
    });

    it("P0-2 (#98): enforces dedicated D11 global-7-role + draft/never-submitted-abandoned privacy for fund_account_balance_registration and registered_principal_return (never falling through to APPROVAL_FORM_FALLBACK_ROLES)", async () => {
      const roles = {
        "u-global-fd": { global: ["finance_director"] },
        "u-global-acc": { global: ["finance_accountant"] },
        "u-global-cd": { global: ["comprehensive_director"] },
        "u-global-contract": { global: ["contract_director"] },
        "u-global-budget": { global: ["budget_director"] },
        "u-global-sa": { global: ["super_admin"] },
        "u-proj-fd": { projects: { "proj-1": ["finance_director"] } },
        "u-proj-acc": { projects: { "proj-1": ["finance_accountant"] } },
        "u-proj-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-proj-eng": { projects: { "proj-1": ["engineering_foreman"] } },
        "u-creator": { projects: { "proj-1": ["employee"] } },
        "u-reviewer": { projects: { "proj-1": ["employee"] } }
      };

      // 1) registered_principal_return (project-linked): D11 global 7 roles ALLOWED; project-scoped finance/PM/eng + global non-D11 + super_admin DENIED!
      const makePrTx = (
        status: string,
        opts: { hasActionLog?: boolean; approvalInstanceId?: string | null; reviewerId?: string } = {}
      ) =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-rpr-1",
              businessType: "registered_principal_return",
              businessId: "rpr-1",
              status: status === "approved" ? "approved" : "in_progress",
              applicantUserId: "u-creator",
              currentNodeIndex: 0,
              frozenNodes: [
                {
                  protocolVersion: 1,
                  executionMode: "serial",
                  name: "财务主管审批",
                  mode: "any",
                  roleKeys: ["finance_director"],
                  approvedRoleKeys: status === "approved" ? ["finance_director"] : [],
                  roleScopesByRole: { finance_director: "global" }
                }
              ]
            })
          },
          approvalActionLog: {
            findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { OR?: unknown[]; action?: unknown } }) => {
              if (where?.OR && opts.reviewerId) {
                return { id: "log-rev" };
              }
              if (where?.action && opts.hasActionLog) {
                return { id: "log-submit" };
              }
              return null;
            }),
            findMany: jest.fn().mockResolvedValue([])
          },
          registeredPrincipalReturnApplication: {
            findUnique: jest.fn().mockResolvedValue({
              id: "rpr-1",
              projectId: "proj-1",
              status,
              createdByUserId: "u-creator",
              approvalInstanceId: opts.approvalInstanceId === undefined ? "inst-rpr-1" : opts.approvalInstanceId
            })
          }
        });

      const activePrTx = makePrTx("pending");
      for (const allowedUser of ["u-creator", "u-global-fd", "u-global-acc", "u-global-cd"]) {
        await expect(
          makeService(activePrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", allowedUser)
        ).resolves.toBeUndefined();
      }
      for (const deniedUser of [
        "u-proj-fd",
        "u-proj-acc",
        "u-proj-pm",
        "u-proj-eng",
        "u-global-contract",
        "u-global-budget",
        "u-global-sa"
      ]) {
        await expect(
          makeService(activePrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", deniedUser)
        ).rejects.toBeInstanceOf(ForbiddenException);
      }

      // Approved PDF download path (requireApproved = true) also enforces global D11 7-role only
      const approvedPrTx = makePrTx("approved");
      await expect(
        makeService(approvedPrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", "u-global-acc")
      ).resolves.toBeUndefined();
      await expect(
        makeService(approvedPrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", "u-proj-fd")
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        makeService(approvedPrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", "u-proj-pm")
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Draft & never-submitted abandoned registered_principal_return: strictly creator-only (even global D11 & prior reviewers denied!)
      for (const privStatus of ["draft", "abandoned"] as const) {
        const privPrTx = makePrTx(privStatus, { hasActionLog: false, reviewerId: "u-reviewer" });
        await expect(
          makeService(privPrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", "u-global-fd")
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          makeService(privPrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", "u-reviewer")
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          makeService(privPrTx).assertCanViewApprovalFlow("registered_principal_return", "rpr-1", "u-creator")
        ).resolves.toBeUndefined();
      }

      // 2) fund_account_balance_registration: D11 global 7 roles ALLOWED; global non-D11 + project-scoped + super_admin DENIED!
      const makeRegTx = (
        status: string,
        opts: { approvalInstanceId?: string | null; confirmedAt?: Date | null } = {}
      ) =>
        makeBaseTx({
          ...makeRoleResolvers(roles),
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-fbr-1",
              businessType: "fund_account_balance_registration",
              businessId: "fbr-1",
              status: status === "confirmed" ? "approved" : "in_progress",
              applicantUserId: "u-creator",
              currentNodeIndex: 0,
              frozenNodes: []
            })
          },
          fundAccountBalanceRegistration: {
            findUnique: jest.fn().mockResolvedValue({
              id: "fbr-1",
              status,
              createdByUserId: "u-creator",
              confirmedByUserId: "u-reviewer",
              approvalInstanceId: opts.approvalInstanceId === undefined ? "inst-fbr-1" : opts.approvalInstanceId,
              confirmedAt: opts.confirmedAt ?? null
            })
          }
        });

      const activeRegTx = makeRegTx("pending_review");
      for (const allowedUser of ["u-creator", "u-global-fd", "u-global-acc", "u-global-cd"]) {
        await expect(
          makeService(activeRegTx).assertCanViewApprovalFlow("fund_account_balance_registration", "fbr-1", allowedUser)
        ).resolves.toBeUndefined();
      }
      for (const deniedUser of [
        "u-proj-fd",
        "u-proj-acc",
        "u-proj-pm",
        "u-global-contract",
        "u-global-budget",
        "u-global-sa"
      ]) {
        await expect(
          makeService(activeRegTx).assertCanViewApprovalFlow("fund_account_balance_registration", "fbr-1", deniedUser)
        ).rejects.toBeInstanceOf(ForbiddenException);
      }

      // Draft & never-submitted abandoned fund_account_balance_registration: strictly creator-only
      for (const [privStatus, instId] of [
        ["draft", "inst-fbr-1"],
        ["abandoned", null]
      ] as const) {
        const privRegTx = makeRegTx(privStatus, { approvalInstanceId: instId, confirmedAt: null });
        await expect(
          makeService(privRegTx).assertCanViewApprovalFlow("fund_account_balance_registration", "fbr-1", "u-global-fd")
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          makeService(privRegTx).assertCanViewApprovalFlow("fund_account_balance_registration", "fbr-1", "u-reviewer")
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          makeService(privRegTx).assertCanViewApprovalFlow("fund_account_balance_registration", "fbr-1", "u-creator")
        ).resolves.toBeUndefined();
      }
    });
  });

  describe("P0-3: revoked and expired frozen delegate assignments cannot download private files", () => {
    it("blocks private file access for revoked/expired delegate assignments (new and legacy) while allowing active ones", async () => {
      const past = new Date(Date.now() - 60_000);
      const future = new Date(Date.now() + 86_400_000);
      const roles = {
        "u-gm": { global: ["general_manager"] },
        "u-revoked-del": { projects: { "proj-1": ["employee"] } },
        "u-expired-del": { projects: { "proj-1": ["employee"] } },
        "u-legacy-revoked-del": { projects: { "proj-1": ["employee"] } },
        "u-active-del": { projects: { "proj-1": ["employee"] } }
      };
      const allDelegationRows = [
        {
          id: "del-rev-file",
          fromUserId: "u-gm",
          toUserId: "u-revoked-del",
          enabled: false,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-file-1"
        },
        {
          id: "del-exp-file",
          fromUserId: "u-gm",
          toUserId: "u-expired-del",
          enabled: true,
          startsAt: new Date(Date.now() - 86_400_000 * 2),
          endsAt: past,
          resourceType: "payment_request",
          resourceId: "pay-file-1"
        },
        {
          id: "del-legacy-rev-file",
          fromUserId: "u-gm",
          toUserId: "u-legacy-revoked-del",
          enabled: false,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-file-1"
        },
        {
          id: "del-active-file",
          fromUserId: "u-gm",
          toUserId: "u-active-del",
          enabled: true,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-file-1"
        }
      ];
      const tx = makeBaseTx({
        ...makeRoleResolvers(roles),
        approvalDelegation: {
          findMany: jest.fn().mockImplementation(async (args?: { where?: { enabled?: boolean } }) =>
            args?.where?.enabled === true ? [] : allDelegationRows
          )
        }
      });
      const svc = makeService(tx) as unknown as {
        isApprovalParticipantOrPending: (
          tx: unknown,
          instance: Record<string, unknown>,
          projectId: string | null,
          actorUserId: string
        ) => Promise<boolean>;
      };
      const instance = {
        id: "inst-file-del-1",
        businessType: "payment_request",
        businessId: "pay-file-1",
        status: "in_progress",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "董事长/总经理",
            mode: "any",
            roleKeys: ["general_manager"],
            approvedRoleKeys: [],
            candidateUserIdsByRole: { general_manager: ["u-gm"] },
            assignments: [
              {
                kind: "delegate",
                fromUserId: "u-gm",
                fromRoleKey: "general_manager",
                toUserId: "u-revoked-del",
                delegationId: "del-rev-file",
                startsAt: past.toISOString(),
                endsAt: future.toISOString()
              },
              {
                kind: "delegate",
                fromUserId: "u-gm",
                fromRoleKey: "general_manager",
                toUserId: "u-expired-del",
                delegationId: "del-exp-file",
                startsAt: new Date(Date.now() - 86_400_000 * 2).toISOString(),
                endsAt: past.toISOString()
              },
              {
                kind: "delegate",
                fromUserId: "u-gm",
                fromRoleKey: "general_manager",
                toUserId: "u-legacy-revoked-del"
              },
              {
                kind: "delegate",
                fromUserId: "u-gm",
                fromRoleKey: "general_manager",
                toUserId: "u-active-del",
                delegationId: "del-active-file",
                startsAt: past.toISOString(),
                endsAt: future.toISOString()
              }
            ]
          }
        ]
      };

      expect(await svc.isApprovalParticipantOrPending(tx, instance, "proj-1", "u-revoked-del")).toBe(false);
      expect(await svc.isApprovalParticipantOrPending(tx, instance, "proj-1", "u-expired-del")).toBe(false);
      expect(await svc.isApprovalParticipantOrPending(tx, instance, "proj-1", "u-legacy-revoked-del")).toBe(false);
      expect(await svc.isApprovalParticipantOrPending(tx, instance, "proj-1", "u-active-del")).toBe(true);
    });
  });
});
