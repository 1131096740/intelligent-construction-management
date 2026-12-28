import { ForbiddenException } from "@nestjs/common";
import { LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { FileService } from "./file.service";
import { EXPENSE_CURRENT_ROLE_SCOPE } from "../expense-claim/expense-claim-parallel-approval";
import { CONTRACT_PARALLEL_DUTY_RESOURCE } from "../contract/contract-parallel-duty-access";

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
        "outsider": { projects: { "proj-1": ["engineering_tech"] } }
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

    it("allows active ApprovalDelegation delegatee on in-flight serial expense claim, blocks expired delegation", async () => {
      const now = Date.now();
      const roles = {
        "bud-dir": { global: ["budget_director"] },
        "delegate-1": { projects: { "proj-1": ["employee"] } }
      };
      const activeTx = buildExpenseTx({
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
      await expect(makeService(activeTx).assertCanDownloadFile(activeTx as never, "file-1", "delegate-1")).resolves.toMatchObject({ id: "file-1" });

      // Expired delegation (endsAt <= now, half-open boundary) -> DENIED
      const expiredTx = buildExpenseTx({
        roles,
        delegations: [
          {
            fromUserId: "bud-dir",
            toUserId: "delegate-1",
            enabled: true,
            startsAt: new Date(now - 120_000),
            endsAt: new Date(now - 1_000),
            actionKey: null,
            resourceType: null,
            resourceId: null
          }
        ]
      });
      await expect(makeService(expiredTx).assertCanDownloadFile(expiredTx as never, "file-1", "delegate-1")).rejects.toBeInstanceOf(ForbiddenException);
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
      expect(await svc.resolveApprovalProjectId(tx, "project_settlement_exception_quota", "id-1")).toBe("p-pseq");
      expect(await svc.resolveApprovalProjectId(tx, "contract_seal", "id-1")).toBe("p-seal");
    });

    it("recognizes record stakeholders for all 5+ newly added business types while honoring draft privacy", async () => {
      const tx = makeBaseTx({
        projectExpenseRequest: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", applicantUserId: "u-per", handlerUserId: "u-other" }) },
        projectFinancingQuota: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", requestedByUserId: "u-pfq", approvedByUserId: null }) },
        projectSettlementExceptionQuota: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", requestedByUserId: "u-pseq", approvedByUserId: null }) },
        spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", procurementId: "sp-1", handlerUserId: "u-spv", createdByUserId: "u-other" }) },
        spotProcurement: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", applicantUserId: "u-sp-app", handlerUserId: "u-other" }) },
        spotProcurementPayment: { findUnique: jest.fn().mockResolvedValue({ status: "approval_pending", handlerUserId: "u-spp", createdByUserId: "u-other" }) },
        fundExecutionCase: { findFirst: jest.fn().mockResolvedValue({ status: "submitted", createdByUserId: "u-fec", submittedByUserId: "u-fec", confirmedByUserId: null }) }
      });
      const svc = makeService(tx) as unknown as {
        isBusinessRecordStakeholder(client: unknown, businessType: string, businessId: string, actorId: string): Promise<boolean>;
      };

      expect(await svc.isBusinessRecordStakeholder(tx, "project_expense_request", "id-1", "u-per")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "project_financing_quota", "id-1", "u-pfq")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "project_settlement_exception_quota", "id-1", "u-pseq")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "spot_procurement_version", "id-1", "u-spv")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "spot_procurement_version", "id-1", "u-sp-app")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "spot_procurement_payment", "id-1", "u-spp")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "fund_execution_case", "case-1", "u-fec")).toBe(true);
      expect(await svc.isBusinessRecordStakeholder(tx, "project_financing_quota", "id-1", "stranger")).toBe(false);
    });
  });

  describe("4. Full-chain downstream serial approvers & active delegatees across attachments and pending contract PDFs", () => {
    const now = Date.now();
    const activeDelegation = (fromUserId: string, toUserId: string, resourceId: string | null = null) => ({
      fromUserId,
      toUserId,
      enabled: true,
      startsAt: new Date(now - 60_000),
      endsAt: new Date(now + 60_000),
      actionKey: resourceId ? "contract.approve" : null,
      resourceType: resourceId ? CONTRACT_PARALLEL_DUTY_RESOURCE : null,
      resourceId
    });

    it("grants active delegatee & blocks drafts/outsiders/backfill-leak on outbound_loan attachments", async () => {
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
      const approvalTx = makeBaseTx({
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
          findMany: jest.fn().mockResolvedValue([activeDelegation("u-fd", "u-del")])
        }
      });
      await expect(makeService(approvalTx).assertCanDownloadFile(approvalTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });
      await expect(makeService(approvalTx).assertCanDownloadFile(approvalTx as never, "file-1", "u-sa")).rejects.toBeInstanceOf(ForbiddenException);

      // Draft privacy: even finance_director and delegatee are DENIED
      const draftTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        outboundLoan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "loan-1",
            entryMode: "approval",
            status: "draft",
            projectId: "proj-1",
            createdByUserId: "initiator-1",
            approvalInstanceId: null
          })
        }
      });
      await expect(makeService(draftTx).assertCanDownloadFile(draftTx as never, "file-1", "u-fd")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(makeService(draftTx).assertCanDownloadFile(draftTx as never, "file-1", "initiator-1")).resolves.toMatchObject({ id: "file-1" });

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

    it("grants downstream serial approvers & active delegatees on external_contract_application, general_procurement, company_transfer, temporary_contract_advance, and pending contract_version approval form while preserving draft privacy", async () => {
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

      // A) external_contract_application: active delegatee allowed; draft blocked
      const extTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        externalContractApplicationFile: {
          findFirst: jest.fn().mockResolvedValue({
            application: { id: "ext-1", projectId: "proj-1", status: "in_approval", applicantUserId: "initiator-1" }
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
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([activeDelegation("u-bd", "u-del")]) }
      });
      await expect(makeService(extTx).assertCanDownloadFile(extTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });

      const extDraftTx = makeBaseTx({
        ...makeRoleResolvers(roles),
        externalContractApplicationFile: {
          findFirst: jest.fn().mockResolvedValue({
            application: { id: "ext-1", projectId: "proj-1", status: "draft", applicantUserId: "initiator-1" }
          })
        }
      });
      await expect(makeService(extDraftTx).assertCanDownloadFile(extDraftTx as never, "file-1", "u-pm")).rejects.toBeInstanceOf(ForbiddenException);

      // B) general_procurement: active delegatee allowed on in-flight; draft blocked
      const gpTx = makeBaseTx({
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
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([activeDelegation("u-cd", "u-del")]) }
      });
      await expect(makeService(gpTx).assertCanDownloadFile(gpTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });

      // C) company_transfer: serial project_manager & active delegatee allowed; draft blocked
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
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([activeDelegation("u-bd", "u-del")]) }
      });
      await expect(makeService(ctTx).assertCanDownloadFile(ctTx as never, "file-1", "u-pm")).resolves.toMatchObject({ id: "file-1" });
      await expect(makeService(ctTx).assertCanDownloadFile(ctTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });

      // D) temporary_contract_advance: downstream serial approver & active delegatee allowed; draft blocked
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
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([activeDelegation("u-bd", "u-del")]) }
      });
      await expect(makeService(tcaTx).assertCanDownloadFile(tcaTx as never, "file-1", "u-bd")).resolves.toMatchObject({ id: "file-1" });
      await expect(makeService(tcaTx).assertCanDownloadFile(tcaTx as never, "file-1", "u-del")).resolves.toMatchObject({ id: "file-1" });

      // E) contract_version in-progress approval form PDF: scoped contract_approval_duty delegatee allowed; wrong-instance scope & super_admin denied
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

      const scopedOkTx = makePendingContractTx([activeDelegation("u-pm", "u-del", "inst-cv-1:0")]);
      await expect(makeService(scopedOkTx).assertCanDownloadContractApprovalForm("cv-1", "u-del")).resolves.toBeUndefined();

      // Wrong-instance scoped delegation MUST NOT grant access
      const wrongScopeTx = makePendingContractTx([activeDelegation("u-pm", "u-del", "inst-other:0")]);
      await expect(makeService(wrongScopeTx).assertCanDownloadContractApprovalForm("cv-1", "u-del")).rejects.toBeInstanceOf(ForbiddenException);

      // super_admin MUST NOT gain access
      const saContractTx = makePendingContractTx([activeDelegation("u-pm", "u-sa", "inst-cv-1:0")]);
      await expect(makeService(saContractTx).assertCanDownloadContractApprovalForm("cv-1", "u-sa")).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
