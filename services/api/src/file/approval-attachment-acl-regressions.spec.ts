import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ContractReadService } from "../contract/contract-read.service";
import {
  hasEffectiveContractPaymentReadAccess,
  hasScopedContractApprovalFileRole,
  pendingContractApprovalFormHasReaderRole
} from "../contract/contract-parallel-duty-access";
import { SPOT_APPROVAL_DUTY_RESOURCE } from "../approval/spot-approval-duty-access";
import { PrismaService } from "../database/prisma.service";
import { ExternalContractApplicationService } from "../external-contract-application/external-contract-application.service";
import { OutboundLoanService } from "../outbound-loan/outbound-loan.service";
import { OutboundLoanWriteOffService } from "../outbound-loan/outbound-loan-write-off.service";
import { PaymentReadService } from "../payment/payment-read.service";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import { FileService, PrivateFileStorage } from "./file.service";
import { signedSettlementUploadPrefix } from "./signed-settlement-file";

describe("Whole-site approval attachment ACL regressions (#11/#12/#13)", () => {
  const sha = "a".repeat(64);
  const now = new Date("2026-12-30T08:00:00.000Z");

  type RoleFixture = Record<string, { global?: string[]; projects?: Record<string, string[]>; isActive?: boolean }>;

  function makeRoleTables(roles: RoleFixture) {
    const allRoleKeys = [
      ...new Set(
        Object.values(roles).flatMap((entry) => [
          ...(entry.global ?? []),
          ...Object.values(entry.projects ?? {}).flat()
        ])
      )
    ];
    const positions = allRoleKeys.map((key) => ({ id: `pos-${key}`, key }));
    const userPositions: Array<{ userId: string; positionId: string; projectId: string | null }> = [];
    const projectMembers: Array<{ userId: string; projectId: string; positionKey: string }> = [];
    for (const [userId, spec] of Object.entries(roles)) {
      for (const role of spec.global ?? []) {
        userPositions.push({ userId, positionId: `pos-${role}`, projectId: null });
      }
      for (const [projectId, projRoles] of Object.entries(spec.projects ?? {})) {
        for (const role of projRoles) {
          userPositions.push({ userId, positionId: `pos-${role}`, projectId });
          projectMembers.push({ userId, projectId, positionKey: role });
        }
      }
    }
    return {
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          name: where.id,
          isActive: roles[where.id]?.isActive ?? true
        })),
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) =>
          (where?.id?.in ?? Object.keys(roles)).map((id) => ({
            id,
            name: id,
            isActive: roles[id]?.isActive ?? true
          }))
        )
      },
      position: {
        findFirst: jest.fn(async ({ where }: { where?: { key?: string } } = {}) =>
          positions.find((p) => !where?.key || p.key === where.key) ?? null
        ),
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] }; key?: { in?: string[] } } } = {}) => {
          let rows = positions;
          if (where?.id?.in) rows = rows.filter((p) => where.id!.in!.includes(p.id));
          if (where?.key?.in) rows = rows.filter((p) => where.key!.in!.includes(p.key));
          return rows;
        })
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string; positionId?: string; projectId?: unknown; OR?: Array<{ projectId?: unknown }> } } = {}) => {
          return userPositions.filter((row) => {
            if (where?.userId && row.userId !== where.userId) return false;
            if (where?.positionId && row.positionId !== where.positionId) return false;
            if (where?.OR) {
              return where.OR.some((clause) => {
                if (clause.projectId === null) return row.projectId === null;
                if (typeof clause.projectId === "string") return row.projectId === clause.projectId;
                return false;
              });
            }
            if (where && "projectId" in where) {
              if (where.projectId === null) return row.projectId === null;
              if (typeof where.projectId === "string") return row.projectId === where.projectId;
              if (where.projectId && typeof where.projectId === "object" && "in" in where.projectId) {
                return row.projectId !== null && (where.projectId as { in: string[] }).in.includes(row.projectId);
              }
              if (where.projectId && typeof where.projectId === "object" && "not" in where.projectId) {
                return row.projectId !== (where.projectId as { not: unknown }).not;
              }
            }
            return true;
          });
        })
      },
      projectRosterMember: {
        groupBy: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string; projectId?: unknown; positionKey?: string } } = {}) => {
          return projectMembers.filter((row) => {
            if (where?.userId && row.userId !== where.userId) return false;
            if (where?.positionKey && row.positionKey !== where.positionKey) return false;
            if (where && "projectId" in where) {
              if (typeof where.projectId === "string") return row.projectId === where.projectId;
              if (where.projectId && typeof where.projectId === "object" && "in" in where.projectId) {
                return (where.projectId as { in: string[] }).in.includes(row.projectId);
              }
            }
            return true;
          });
        })
      }
    };
  }

  function makeFileService(txOverrides: Record<string, unknown>) {
    const empty = {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([])
    };
    const baseTx: Record<string, unknown> = {
      $queryRaw: jest.fn(async (query?: { strings?: readonly string[] }) => {
        const sql = query?.strings?.join(" ") ?? "";
        if (sql.includes("registered_payment_voucher_catalog")) {
          return [{ state: "absent" }];
        }
        return [];
      }),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          originalName: "合同原件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          objectKey: "contracts/file-1.pdf",
          storageStatus: "active",
          contentSha256: sha,
          uploadedByUserId: "u-staff",
          createdAt: now
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", isActive: true }, { id: "proj-2", isActive: true }]),
        findFirst: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true })
      },
      contract: empty,
      contractVersion: empty,
      contractArchiveFile: empty,
      contractArchiveEvidenceFile: empty,
      contractFormalFile: empty,
      contractAuthorization: empty,
      contractSealTask: empty,
      approvalInstance: empty,
      approvalActionLog: empty,
      approvalDelegation: empty,
      paymentRequest: empty,
      signedContractSettlementAttachment: empty,
      settlementArchiveFile: empty,
      paymentExecution: empty,
      pdfDocument: empty,
      archiveRecord: empty,
      ...txOverrides
    };
    const tx = new Proxy(baseTx, {
      get(target, prop) {
        return prop in target ? target[String(prop)] : empty;
      }
    });
    const prisma = new Proxy(
      {
        $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx))
      },
      {
        get(target, prop) {
          return prop in target ? (target as Record<string, unknown>)[String(prop)] : tx[String(prop)];
        }
      }
    ) as unknown as PrismaService;
    return {
      tx,
      service: new FileService(prisma, new AuditService(prisma), {} as unknown as PrivateFileStorage)
    };
  }

  describe("Verifier #13: skipped nodes never grant pendingContractApprovalFormHasReaderRole", () => {
    it("excludes skipped engineering_director node from pending contract approval form reader check", () => {
      const nodes = [
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: ["project_manager"],
          roleScopesByRole: { project_manager: "project" }
        },
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          approvedRoleKeys: [],
          roleScopesByRole: { engineering_director: "project" },
          skipped: true,
          skipReason: "project_engineering_director_unconfigured"
        },
        {
          protocolVersion: 1,
          executionMode: "serial",
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          approvedRoleKeys: [],
          roleScopesByRole: { contract_director: "global" }
        }
      ];
      expect(
        pendingContractApprovalFormHasReaderRole(nodes, {
          globalRoleKeys: [],
          projectRoleKeys: ["engineering_director"]
        })
      ).toBe(false);
    });
  });

  describe("Track 1: hasScopedContractApprovalFileRole & FileService contract archive/formal ACL", () => {
    it("strictly scopes material_director to material/equipment and engineering_director to project labor/professional, never super_admin", () => {
      expect(
        hasScopedContractApprovalFileRole("material_purchase", {
          globalRoleKeys: ["material_director"],
          projectRoleKeys: []
        })
      ).toBe(true);
      expect(
        hasScopedContractApprovalFileRole("equipment_rental", {
          globalRoleKeys: ["material_director"],
          projectRoleKeys: []
        })
      ).toBe(true);
      expect(
        hasScopedContractApprovalFileRole("labor_subcontract", {
          globalRoleKeys: ["material_director"],
          projectRoleKeys: []
        })
      ).toBe(false);
      expect(
        hasScopedContractApprovalFileRole("labor_subcontract", {
          globalRoleKeys: [],
          projectRoleKeys: ["engineering_director"]
        })
      ).toBe(true);
      expect(
        hasScopedContractApprovalFileRole("professional_subcontract", {
          globalRoleKeys: [],
          projectRoleKeys: ["engineering_director"]
        })
      ).toBe(true);
      expect(
        hasScopedContractApprovalFileRole("material_purchase", {
          globalRoleKeys: [],
          projectRoleKeys: ["engineering_director"]
        })
      ).toBe(false);
      // super_admin is ALWAYS excluded even if also carrying material_director
      expect(
        hasScopedContractApprovalFileRole("material_purchase", {
          globalRoleKeys: ["super_admin", "material_director"],
          projectRoleKeys: []
        })
      ).toBe(false);
    });

    it("allows material_director on confirmed material_purchase archive & formal files, blocks on labor_subcontract and blocks super_admin/employee", async () => {
      const roles: RoleFixture = {
        "u-mat-dir": { global: ["material_director"] },
        "u-eng-p1": { projects: { "proj-1": ["engineering_director"] } },
        "u-eng-p2": { projects: { "proj-2": ["engineering_director"] } },
        "u-emp": { projects: { "proj-1": ["employee"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const roleTables = makeRoleTables(roles);

      const buildArchiveSvc = (contractTypeKey: string, versionStatus = "effective", projectActive = true) =>
        makeFileService({
          ...roleTables,
          project: {
            findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: projectActive }),
            findMany: jest.fn().mockResolvedValue([{ id: "proj-1", isActive: projectActive }])
          },
          contractArchiveFile: {
            findFirst: jest.fn().mockResolvedValue({
              id: "arch-1",
              contractVersionId: "cv-1",
              fileId: "file-1",
              status: "confirmed"
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({ id: "cv-1", contractId: "c-1", status: versionStatus })
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              id: "c-1",
              projectId: "proj-1",
              contractTypeKey,
              ownerUserId: "u-staff",
              voidedAt: null
            })
          }
        });

      const matArchive = buildArchiveSvc("material_purchase");
      await expect(matArchive.service.assertCanDownloadFile(matArchive.tx as never, "file-1", "u-mat-dir")).resolves.toMatchObject({ id: "file-1" });
      await expect(matArchive.service.assertCanDownloadFile(matArchive.tx as never, "file-1", "u-eng-p1")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(matArchive.service.assertCanDownloadFile(matArchive.tx as never, "file-1", "u-sa")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(matArchive.service.assertCanDownloadFile(matArchive.tx as never, "file-1", "u-emp")).rejects.toBeInstanceOf(ForbiddenException);

      const laborArchive = buildArchiveSvc("labor_subcontract");
      await expect(laborArchive.service.assertCanDownloadFile(laborArchive.tx as never, "file-1", "u-eng-p1")).resolves.toMatchObject({ id: "file-1" });
      await expect(laborArchive.service.assertCanDownloadFile(laborArchive.tx as never, "file-1", "u-eng-p2")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(laborArchive.service.assertCanDownloadFile(laborArchive.tx as never, "file-1", "u-mat-dir")).rejects.toBeInstanceOf(ForbiddenException);

      // Inactive project blocks engineering_director
      const inactiveProjectLabor = buildArchiveSvc("labor_subcontract", "effective", false);
      await expect(inactiveProjectLabor.service.assertCanDownloadFile(inactiveProjectLabor.tx as never, "file-1", "u-eng-p1")).rejects.toBeInstanceOf(ForbiddenException);

      // Draft privacy: neither material_director nor engineering_director can bypass draft
      const draftMat = buildArchiveSvc("material_purchase", "draft");
      await expect(draftMat.service.assertCanDownloadFile(draftMat.tx as never, "file-1", "u-mat-dir")).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("Track 2: Cross-project delegate access & expiry revocation on contract files", () => {
    it("allows active cross-project V2 delegate in assertCanReadVersionFile and revokes immediately upon expiration", async () => {
      const roles: RoleFixture = {
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-delegate": { projects: { "proj-2": ["employee"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const roleTables = makeRoleTables(roles);
      const fingerprint = "b".repeat(64);
      const buildReadService = (delegationEndsAt: Date, enabled = true) => {
        const tx = {
          ...roleTables,
          project: {
            findMany: jest.fn().mockResolvedValue([{ id: "proj-1", isActive: true }, { id: "proj-2", isActive: true }])
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "cv-1",
              contractId: "c-1",
              status: "in_approval",
              numericProtocolVersion: 2,
              draftRevision: 1,
              documentContentRevision: 1,
              documentContentFingerprint: fingerprint
            }),
            findMany: jest.fn().mockResolvedValue([])
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              id: "c-1",
              projectId: "proj-1",
              contractTypeKey: "material_purchase",
              ownerUserId: "u-staff",
              voidedAt: null
            })
          },
          contractDraftSubmissionRequest: {
            findMany: jest.fn().mockResolvedValue([]),
            groupBy: jest.fn().mockResolvedValue([])
          },
          contractSealTask: {
            findFirst: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([])
          },
          contractArchiveFile: {
            findMany: jest.fn().mockResolvedValue([])
          },
          contractFormalFile: {
            findMany: jest.fn().mockResolvedValue([])
          },
          contractAuthorization: {
            findMany: jest.fn().mockResolvedValue([])
          },
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "inst-1",
              businessType: "contract_version",
              businessId: "cv-1",
              flowType: "contract.approve",
              status: "in_progress",
              applicantUserId: "u-staff",
              currentNodeIndex: 0,
              updatedAt: now,
              frozenNodes: [
                {
                  protocolVersion: 1,
                  executionMode: "serial",
                  name: "项目经理",
                  mode: "any",
                  roleKeys: ["project_manager"],
                  roleScopesByRole: { project_manager: "project" },
                  approvedRoleKeys: [],
                  originatorUserIds: ["u-staff"],
                  submissionSnapshot: {
                    submissionProtocolVersion: 2,
                    contractVersionId: "cv-1",
                    applicantUserId: "u-staff",
                    draftRevision: 1,
                    documentContentRevision: 1,
                    documentContentFingerprint: fingerprint
                  }
                }
              ]
            }),
            findMany: jest.fn().mockResolvedValue([])
          },
          approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
          approvalDelegation: {
            findMany: jest.fn().mockResolvedValue(
              enabled && delegationEndsAt.getTime() > Date.now()
                ? [
                    {
                      fromUserId: "u-pm",
                      toUserId: "u-delegate",
                      enabled: true,
                      startsAt: new Date(Date.now() - 60_000),
                      endsAt: delegationEndsAt,
                      actionKey: "contract.approve",
                      resourceType: "contract_approval_duty",
                      resourceId: "inst-1:0"
                    }
                  ]
                : []
            )
          }
        };
        const visibility = new ProjectVisibilityService(tx as never);
        const service = new ContractReadService(tx as never, visibility);
        return { service, tx };
      };

      // Active cross-project delegate -> allowed!
      const live = buildReadService(new Date(Date.now() + 3600_000), true);
      await expect(live.service.assertCanReadVersionFile(live.tx as never, "cv-1", "u-delegate")).resolves.toBeUndefined();

      // Expired delegation -> rejected (NotFoundException)!
      const expired = buildReadService(new Date(Date.now() - 60_000), true);
      await expect(expired.service.assertCanReadVersionFile(expired.tx as never, "cv-1", "u-delegate")).rejects.toBeInstanceOf(NotFoundException);

      // super_admin -> rejected!
      await expect(live.service.assertCanReadVersionFile(live.tx as never, "cv-1", "u-sa")).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("P0-4 & P1-3: Signed settlement attachment ACL, PaymentReadService projection, and RegisteredPaymentVoucher cross-project delegate", () => {
    it("allows material_director on material signed settlement & non-draft payment approver/delegate, while blocking labor signed settlement & draft payment", async () => {
      const roles: RoleFixture = {
        "u-mat-dir": { global: ["material_director"] },
        "u-pay-delegate": { projects: { "proj-2": ["employee"] } },
        "u-outsider": { projects: { "proj-1": ["engineering_foreman"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const roleTables = makeRoleTables(roles);
      const signedFile = {
        id: "file-ss-1",
        originalName: "已签结算原件.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        objectKey: `${signedSettlementUploadPrefix("proj-1")}ss-1.pdf`,
        storageStatus: "active",
        contentSha256: sha,
        uploadedByUserId: "u-staff",
        createdAt: now
      };

      const buildSignedSettlementSvc = (contractTypeKey: string, hasLinkedPaymentApproval = false) =>
        makeFileService({
          ...roleTables,
          fileObject: { findUnique: jest.fn().mockResolvedValue(signedFile) },
          signedContractSettlementAttachment: {
            findUnique: jest.fn().mockResolvedValue({
              sha256: sha,
              settlement: {
                id: "ss-1",
                projectId: "proj-1",
                contractKind: "downstream",
                contractId: "c-1",
                ownerUserId: "u-staff",
                state: "confirmed"
              }
            })
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({ contractTypeKey })
          },
          paymentRequest: {
            findMany: jest.fn().mockResolvedValue(
              hasLinkedPaymentApproval ? [{ id: "pay-1", status: "approval_pending" }] : []
            )
          },
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query?.strings?.join(" ") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) {
              return [{ state: "absent" }];
            }
            if (hasLinkedPaymentApproval && sql.includes('FROM "ApprovalInstance"')) {
              return [{ businessId: "pay-1" }];
            }
            return [];
          })
        });

      const matSs = buildSignedSettlementSvc("material_purchase", false);
      await expect(matSs.service.assertCanDownloadFile(matSs.tx as never, "file-ss-1", "u-mat-dir")).resolves.toMatchObject({ id: "file-ss-1" });
      await expect(matSs.service.assertCanDownloadFile(matSs.tx as never, "file-ss-1", "u-outsider")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(matSs.service.assertCanDownloadFile(matSs.tx as never, "file-ss-1", "u-sa")).rejects.toBeInstanceOf(ForbiddenException);

      // material_director blocked on labor_subcontract signed settlement without payment participation
      const laborSs = buildSignedSettlementSvc("labor_subcontract", false);
      await expect(laborSs.service.assertCanDownloadFile(laborSs.tx as never, "file-ss-1", "u-mat-dir")).rejects.toBeInstanceOf(ForbiddenException);

      // Cross-project payment delegate allowed via linked non-draft PaymentRequest
      const delegatedPaySs = buildSignedSettlementSvc("labor_subcontract", true);
      await expect(delegatedPaySs.service.assertCanDownloadFile(delegatedPaySs.tx as never, "file-ss-1", "u-pay-delegate")).resolves.toMatchObject({ id: "file-ss-1" });
    });

    it("projects confirmed signedSettlementId attachments into PaymentReadService.paymentEvidenceFiles for non-draft payments", async () => {
      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        signedContractSettlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "ss-1",
            state: "confirmed",
            reviewedByUserId: "u-cd",
            reviewedAt: now,
            attachments: [{ fileId: "file-ss-1" }]
          })
        },
        fileObject: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "file-ss-1",
              originalName: "2026年12月已签结算.pdf",
              mimeType: "application/pdf",
              sizeBytes: 4096,
              uploadedByUserId: "u-staff",
              createdAt: now
            }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-staff", name: "合同员甲" },
            { id: "u-cd", name: "合同主管乙" }
          ])
        }
      };
      const service = new PaymentReadService(prisma as never);
      const evidenceFiles = await (
        service as unknown as {
          paymentEvidenceFiles(
            payment: { id: string; projectId: string; contractId: string | null; status?: string; signedSettlementId?: string | null },
            executions: unknown[]
          ): Promise<Array<{ fileId: string; purpose: string; canDownload: boolean }>>;
        }
      ).paymentEvidenceFiles(
        { id: "pay-1", projectId: "proj-1", contractId: "c-1", status: "approval_pending", signedSettlementId: "ss-1" },
        []
      );

      expect(evidenceFiles).toEqual([
        expect.objectContaining({
          fileId: "file-ss-1",
          purpose: "关联已签结算单原件",
          status: "confirmed",
          canDownload: true,
          disabledReason: null
        })
      ]);

      // Draft payment must NOT project signed settlement attachments
      const draftEvidence = await (
        service as unknown as {
          paymentEvidenceFiles(
            payment: { id: string; projectId: string; contractId: string | null; status?: string; signedSettlementId?: string | null },
            executions: unknown[]
          ): Promise<Array<{ fileId: string }>>;
        }
      ).paymentEvidenceFiles(
        { id: "pay-1", projectId: "proj-1", contractId: "c-1", status: "draft", signedSettlementId: "ss-1" },
        []
      );
      expect(draftEvidence).toEqual([]);
    });

    it("allows cross-project payment delegate to download RegisteredPaymentVoucher without project membership", async () => {
      const roles: RoleFixture = {
        "u-cross-delegate": { projects: { "proj-2": ["employee"] } },
        "u-pm-other": { projects: { "proj-2": ["project_manager"] } }
      };
      const roleTables = makeRoleTables(roles);
      const buildVoucherSvc = (delegateMatch: boolean) =>
        makeFileService({
          ...roleTables,
          paymentRequest: {
            findUnique: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "proj-1", status: "paid" })
          },
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query?.strings?.join(" ") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "installed" }];
            if (sql.includes("registered_payment_voucher_download")) {
              return [{ executionId: "exec-1", verifiedExecutionId: "exec-1", paymentRequestId: "pay-1", contentSha256: sha }];
            }
            if (sql.includes('FROM "ApprovalInstance"')) {
              return delegateMatch ? [{ id: "inst-pay-1" }] : [];
            }
            return [];
          })
        });

      const allowed = buildVoucherSvc(true);
      await expect(allowed.service.assertCanDownloadFile(allowed.tx as never, "file-1", "u-cross-delegate")).resolves.toMatchObject({ id: "file-1" });

      const denied = buildVoucherSvc(false);
      await expect(denied.service.assertCanDownloadFile(denied.tx as never, "file-1", "u-pm-other")).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("P1-4: SpotProcurementAccessService spot_procurement_payment attachment delegation", () => {
    it("allows active payment delegate to download actual payment attachments (forApprovalForm=false), while blocking wrong-scope or super_admin delegates", async () => {
      const roles: RoleFixture = {
        "u-fd": { global: ["finance_director"] },
        "u-delegate": { projects: { "proj-2": ["employee"] } },
        "u-sa": { global: ["super_admin"] }
      };
      const roleTables = makeRoleTables(roles);
      const makeSpotSvc = (delegation: Record<string, unknown> | null) => {
        const db = {
          ...roleTables,
          spotProcurementPayment: {
            findMany: jest.fn().mockResolvedValue([
              { id: "sp-pay-1", procurementId: "sp-1", projectId: "proj-1", handlerUserId: "u-handler", status: "approval_pending" }
            ])
          },
          spotProcurement: {
            findMany: jest.fn().mockResolvedValue([
              { id: "sp-1", projectId: "proj-1", applicantUserId: "u-handler", handlerUserId: "u-handler", currentVersionId: "sp-v1", status: "approved" }
            ])
          },
          spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
          approvalInstance: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "inst-sp-pay-1",
                businessType: "spot_procurement_payment",
                businessId: "sp-pay-1",
                status: "in_progress",
                currentNodeIndex: 0,
                frozenNodes: [
                  {
                    protocolVersion: 1,
                    executionMode: "serial",
                    name: "财务主管",
                    mode: "any",
                    roleKeys: ["finance_director"],
                    roleScopesByRole: { finance_director: "global" },
                    candidateUserIds: ["u-fd"]
                  }
                ]
              }
            ])
          },
          spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
          supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
          supplierBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
          approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
          approvalDelegation: {
            findMany: jest.fn().mockResolvedValue(delegation ? [delegation] : [])
          }
        };
        return { db, service: new SpotProcurementAccessService(db as never) };
      };

      const checkPaymentFile = (svc: SpotProcurementAccessService, db: unknown, actorId: string) =>
        (
          svc as unknown as {
            resolveBoundBusinessAccess(
              client: unknown,
              actorUserId: string,
              versionIds: ReadonlySet<string>,
              paymentIds: ReadonlySet<string>,
              formalPdfBusinessKeys: ReadonlySet<string>,
              directlyAssociatedActorUserIds?: ReadonlySet<string>,
              forApprovalForm?: boolean
            ): Promise<string>;
          }
        ).resolveBoundBusinessAccess(db, actorId, new Set(), new Set(["sp-pay-1"]), new Set(), new Set(), false);

      // Global standing delegation -> allowed even when forApprovalForm=false
      const globalDel = makeSpotSvc({
        fromUserId: "u-fd",
        actionKey: null,
        resourceType: null,
        resourceId: null
      });
      expect(await checkPaymentFile(globalDel.service, globalDel.db, "u-delegate")).toBe("allowed");

      // Scoped to a DIFFERENT resource -> denied!
      const wrongScope = makeSpotSvc({
        fromUserId: "u-fd",
        actionKey: "contract.approve",
        resourceType: "contract_approval_duty",
        resourceId: "other:0"
      });
      expect(await checkPaymentFile(wrongScope.service, wrongScope.db, "u-delegate")).toBe("denied");

      // super_admin actor even with delegation -> denied!
      expect(await checkPaymentFile(globalDel.service, globalDel.db, "u-sa")).toBe("denied");
    });
  });

  describe("P0-1 & P0-3: ContractReadService.getDetail emits canReadVersionFiles, archiveFiles.canDownload, formalFiles.canDownload", () => {
    it("grants material_director canReadVersionFiles & archive/formal canDownload on material_purchase and denies archive/formal on labor_subcontract", async () => {
      const roles: RoleFixture = {
        "u-mat-dir": { global: ["material_director"] },
        "u-eng-p1": { projects: { "proj-1": ["engineering_director"] } },
        "u-emp": { projects: { "proj-1": ["employee"] } }
      };
      const roleTables = makeRoleTables(roles);
      const buildDetailSvc = (contractTypeKey: string) => {
        const db = {
          ...roleTables,
          $queryRaw: jest.fn().mockResolvedValue([]),
          project: {
            findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目", isActive: true }),
            findMany: jest.fn().mockResolvedValue([{ id: "proj-1", isActive: true }])
          },
          contract: {
            findFirst: jest.fn().mockResolvedValue({
              id: "c-1",
              projectId: "proj-1",
              code: "CHYB-材-2026-031",
              temporaryCode: null,
              name: "钢材购销合同",
              counterparty: "钢材供应商",
              contractTypeKey,
              ownerUserId: "u-staff",
              voidedAt: null,
              source: "system",
              createdAt: now,
              updatedAt: now
            })
          },
          contractVersion: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "cv-1",
                contractId: "c-1",
                versionNo: 1,
                status: "effective",
                changeType: "original",
                contractGovernanceVersion: 1,
                numericProtocolVersion: 1,
                signingSubjectType: "our_company",
                amountCents: 100000n,
                amountYuan: null,
                amountLimitType: "fixed",
                invoiceType: "vat_special",
                taxMode: "tax_inclusive",
                defaultTaxRatePercent: 13,
                draftRevision: 1,
                documentContentRevision: 1,
                documentContentFingerprint: sha,
                draftData: {},
                firstSubmittedAt: now,
                effectiveAt: now,
                createdAt: now,
                updatedAt: now
              }
            ])
          },
          paymentTermsVersion: {
            findFirst: jest.fn().mockResolvedValue({ id: "ptv-1", contractVersionId: "cv-1", versionNo: 1, status: "active" })
          },
          paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
          settlement: { findMany: jest.fn().mockResolvedValue([]) },
          paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
          paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
          contractArchiveFile: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "arch-1",
                contractVersionId: "cv-1",
                archiveProtocolVersion: 1,
                fileId: "file-arch-1",
                status: "confirmed",
                uploadedByUserId: "u-staff",
                confirmedByUserId: "u-cd",
                confirmedAt: now,
                createdAt: now
              }
            ])
          },
          contractFormalFile: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "ff-1",
                contractVersionId: "cv-1",
                purpose: "mutually_signed_final",
                fileId: "file-ff-1",
                pageCount: 3,
                sourceRevision: 1,
                declarationSnapshot: null,
                status: "active",
                uploadedByUserId: "u-staff",
                confirmedByUserId: "u-cd",
                confirmedAt: now,
                createdAt: now
              }
            ])
          },
          contractSealTask: {
            findFirst: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([])
          },
          contractDraftSubmissionRequest: {
            findMany: jest.fn().mockResolvedValue([]),
            groupBy: jest.fn().mockResolvedValue([])
          },
          contractAuthorization: { findMany: jest.fn().mockResolvedValue([]) },
          settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
          projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([])
          },
          approvalActionLog: {
            findFirst: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([])
          },
          fileObject: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "file-arch-1",
                originalName: "双方签章归档件.pdf",
                mimeType: "application/pdf",
                sizeBytes: 2048,
                uploadedByUserId: "u-staff",
                createdAt: now
              },
              {
                id: "file-ff-1",
                originalName: "正式签署件.pdf",
                mimeType: "application/pdf",
                sizeBytes: 2048,
                uploadedByUserId: "u-staff",
                createdAt: now
              }
            ])
          }
        };
        const visibility = new ProjectVisibilityService(db as never);
        return new ContractReadService(db as never, visibility);
      };

      const matDetail = await buildDetailSvc("material_purchase").getDetail("CHYB-材-2026-031", ["proj-1"], "u-mat-dir");
      expect(matDetail.canReadVersionFiles).toBe(true);
      expect(matDetail.archiveFiles[0]?.canDownload).toBe(true);
      expect(matDetail.formalFiles?.[0]?.canDownload).toBe(true);

      // material_director viewing labor_subcontract: archiveFiles & formalFiles must stay blocked!
      const laborForMat = await buildDetailSvc("labor_subcontract").getDetail("CHYB-材-2026-031", ["proj-1"], "u-mat-dir");
      expect(laborForMat.archiveFiles[0]?.canDownload).toBe(false);
      expect(laborForMat.formalFiles?.[0]?.canDownload).toBe(false);

      // engineering_director on proj-1 viewing labor_subcontract -> allowed; material_purchase -> archive/formal blocked!
      const laborForEng = await buildDetailSvc("labor_subcontract").getDetail("CHYB-材-2026-031", ["proj-1"], "u-eng-p1");
      expect(laborForEng.canReadVersionFiles).toBe(true);
      expect(laborForEng.archiveFiles[0]?.canDownload).toBe(true);
      expect(laborForEng.formalFiles?.[0]?.canDownload).toBe(true);

      const matForEng = await buildDetailSvc("material_purchase").getDetail("CHYB-材-2026-031", ["proj-1"], "u-eng-p1");
      expect(matForEng.archiveFiles[0]?.canDownload).toBe(false);
      expect(matForEng.formalFiles?.[0]?.canDownload).toBe(false);
    });
  });

  describe("ExternalContractApplicationService.getDetail emits draftFiles/signedFiles canDownload & supports cross-project upcoming delegate", () => {
    it("allows cross-project active approval delegate to read detail with canDownload=true, and denies unrelated user", async () => {
      const roles: RoleFixture = {
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-cd": { global: ["contract_director"] },
        "u-delegate": { projects: { "proj-2": ["employee"] } },
        "u-outsider": { projects: { "proj-2": ["employee"] } }
      };
      const roleTables = makeRoleTables(roles);
      const makeExtService = (delegateUserId: string | null) => {
        const db = {
          ...roleTables,
          project: {
            findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目", code: "P01", isActive: true }),
            findMany: jest.fn().mockResolvedValue([
              { id: "proj-1", isActive: true },
              { id: "proj-2", isActive: true }
            ])
          },
          externalContractApplication: {
            findUnique: jest.fn().mockResolvedValue({
              id: "ext-1",
              applicationCode: "EXT-2026-001",
              paperContractNumber: null,
              applicationType: "upward",
              projectId: "proj-1",
              contractTypeKey: "owner_general_contract",
              contractName: "对上总包合同",
              affiliateAssignmentId: null,
              affiliateNameSnapshot: null,
              affiliateCreditCodeSnapshot: null,
              counterpartyName: "建设单位",
              counterpartyVersionId: null,
              counterpartyContactName: null,
              counterpartyContactPhone: null,
              counterpartyBankName: null,
              counterpartyBankAccountName: null,
              counterpartyBankAccountNo: null,
              companyEntityId: "co-1",
              companyEntityNameSnapshot: "本司",
              companyEntityCreditCodeSnapshot: "91110000",
              amountNature: "fixed",
              amountCents: 1000000n,
              taxRateBps: 900,
              summary: "摘要",
              paymentTermsSummary: "进度款",
              advanceAllowed: false,
              advanceLimitCents: null,
              advanceTermsSummary: null,
              status: "in_approval",
              applicantUserId: "u-staff",
              applicantRoleKey: "contract_staff",
              approvalInstanceId: "inst-ext-1",
              submittedAt: now,
              approvedAt: null,
              sealConfirmedByUserId: null,
              sealConfirmedAt: null,
              sealComment: null,
              signedAt: null,
              archiveUploadedByUserId: null,
              archiveUploadedAt: null,
              archiveConfirmedByUserId: null,
              archiveConfirmedAt: null,
              archiveSelfConfirmed: false,
              archiveSelfConfirmReason: null,
              materializedAffiliateFactId: null,
              materializedAffiliateCompanyContractId: null,
              createdAt: now,
              updatedAt: now,
              files: [
                { id: "ef-1", fileRole: "draft_document", fileId: "file-draft-1", displayOrder: 0, createdAt: now },
                { id: "ef-2", fileRole: "signed_archive", fileId: "file-signed-1", displayOrder: 0, createdAt: now }
              ]
            }),
            findMany: jest.fn().mockResolvedValue([])
          },
          approvalInstance: {
            findUnique: jest.fn().mockResolvedValue({
              id: "inst-ext-1",
              businessType: "external_contract_application",
              businessId: "ext-1",
              flowType: "external_contract_application.approve",
              status: "in_progress",
              applicantUserId: "u-staff",
              currentNodeIndex: 0,
              createdAt: now,
              updatedAt: now,
              frozenNodes: [
                {
                  protocolVersion: 1,
                  executionMode: "serial",
                  name: "项目经理",
                  mode: "any",
                  roleKeys: ["project_manager"],
                  roleScopesByRole: { project_manager: "project" },
                  approvedRoleKeys: []
                },
                {
                  protocolVersion: 1,
                  executionMode: "serial",
                  name: "合同部主管",
                  mode: "any",
                  roleKeys: ["contract_director"],
                  roleScopesByRole: { contract_director: "global" },
                  approvedRoleKeys: []
                }
              ]
            })
          },
          approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
          approvalDelegation: {
            findMany: jest.fn(async ({ where }: { where?: { toUserId?: string } }) =>
              delegateUserId && where?.toUserId === delegateUserId
                ? [
                    {
                      fromUserId: "u-cd",
                      toUserId: delegateUserId,
                      enabled: true,
                      startsAt: new Date(Date.now() - 60_000),
                      endsAt: new Date(Date.now() + 3600_000),
                      actionKey: null,
                      resourceType: null,
                      resourceId: null
                    }
                  ]
                : []
            )
          },
          fileObject: {
            findMany: jest.fn().mockResolvedValue([
              { id: "file-draft-1", originalName: "草稿合同.pdf", mimeType: "application/pdf", sizeBytes: 1024, createdAt: now },
              { id: "file-signed-1", originalName: "签章合同.pdf", mimeType: "application/pdf", sizeBytes: 2048, createdAt: now }
            ])
          },
          contract: { findMany: jest.fn().mockResolvedValue([]) },
          projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
          projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) }
        };
        const visibility = new ProjectVisibilityService(db as never);
        const service = new ExternalContractApplicationService(
          db as never,
          {} as never,
          new AuditService(db as never),
          undefined,
          visibility
        );
        return service;
      };

      // Upcoming serial delegate (proj-2 only, delegated for node 1 contract_director) -> can view & download both files!
      const svc = makeExtService("u-delegate");
      const detail = await svc.getDetail("ext-1", "u-delegate");
      expect(detail.draftFiles[0]).toMatchObject({ fileId: "file-draft-1", canDownload: true });
      expect(detail.signedFiles[0]).toMatchObject({ fileId: "file-signed-1", canDownload: true });

      // Cross-project outsider without delegation -> Forbidden!
      await expect(svc.getDetail("ext-1", "u-outsider")).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("OutboundLoanService & OutboundLoanWriteOffService emit evidenceFile.canDownload", () => {
    it("emits evidenceFile.canDownload=true for authorized approver/ledger reader and false for unauthorized viewer", async () => {
      const roles: RoleFixture = {
        "u-fd": { global: ["finance_director"] },
        "u-emp": { projects: { "proj-1": ["employee"] } }
      };
      const roleTables = makeRoleTables(roles);
      const tx = {
        ...roleTables,
        approvalInstance: {
          findUnique: jest.fn().mockResolvedValue({
            id: "inst-wo-1",
            status: "in_progress",
            currentNodeIndex: 0,
            applicantUserId: "u-staff",
            frozenNodes: [
              {
                protocolVersion: 1,
                executionMode: "serial",
                name: "财务主管",
                mode: "any",
                roleKeys: ["finance_director"],
                roleScopesByRole: { finance_director: "global" },
                approvedRoleKeys: []
              }
            ]
          })
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const loanSvc = new OutboundLoanService(tx as never, {} as never, new AuditService(tx as never));
      const baseLoanRow = {
        id: "loan-1",
        code: "OL-2026-001",
        entryMode: "approval",
        status: "in_approval",
        fundingChannel: "company_public",
        counterpartyKey: "bp:1",
        borrowerType: "business_party",
        borrowerBusinessPartyId: "bp-1",
        borrowerBusinessParty: { id: "bp-1", name: "外部单位" },
        borrowerUserId: null,
        borrowerUser: null,
        borrowerNameSnapshot: "外部单位",
        projectId: "proj-1",
        project: { id: "proj-1", name: "项目一", isActive: true },
        accountId: "acc-1",
        account: {
          id: "acc-1",
          scopeKey: "company_public",
          kind: "bank",
          companyEntityId: "co-1",
          company: { id: "co-1", name: "本司", isActive: true },
          publicCashCustody: null
        },
        companyEntityId: "co-1",
        companyEntity: { id: "co-1", name: "本司" },
        amountYuan: new Prisma.Decimal("10000"),
        principalYuan: new Prisma.Decimal("10000"),
        disbursedYuan: new Prisma.Decimal("0"),
        repaidPrincipalYuan: new Prisma.Decimal("0"),
        repaidInterestYuan: new Prisma.Decimal("0"),
        writeOffPrincipalYuan: new Prisma.Decimal("0"),
        voidedRemainingYuan: new Prisma.Decimal("0"),
        interestMode: "none",
        interestRatePercent: null,
        agreedDueDate: null,
        firstDisbursedOn: null,
        loanedOn: now,
        closedAt: null,
        closedShortAt: null,
        closeShortReason: null,
        reason: "周转",
        interestNote: null,
        note: null,
        evidenceFileId: "file-loan-1",
        evidenceFile: { id: "file-loan-1", originalName: "借款协议.pdf", mimeType: "application/pdf", sizeBytes: 1024 },
        approvalInstanceId: "inst-loan-1",
        approvalInstance: {
          id: "inst-loan-1",
          status: "in_progress",
          flowType: "outbound_loan.approve",
          businessType: "outbound_loan",
          businessId: "loan-1",
          currentNodeIndex: 0,
          applicantUserId: "u-staff",
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "serial",
              name: "财务主管",
              mode: "any",
              roleKeys: ["finance_director"],
              roleScopesByRole: { finance_director: "global" },
              approvedRoleKeys: []
            }
          ]
        },
        approvedAt: null,
        rejectedAt: null,
        cancelledAt: null,
        reversedAt: null,
        reversalReason: null,
        createdByUserId: "u-staff",
        createdBy: { id: "u-staff", name: "申请人" },
        confirmedByUserId: null,
        confirmedBy: null,
        returnedByUserId: null,
        returnedBy: null,
        cancelledByUserId: null,
        cancelledBy: null,
        reversedByUserId: null,
        reversedBy: null,
        backfillAllocations: [],
        disbursements: [],
        repayments: [],
        createdAt: now,
        updatedAt: now
      };
      const loanViewAuthorized = await (
        loanSvc as unknown as {
          formatLoanView(
            client: unknown,
            row: unknown,
            actorId: string,
            roles: readonly string[],
            contexts: Map<string, unknown>,
            rolling: unknown,
            bankFees: Map<string, unknown>
          ): Promise<{ evidenceFile: { canDownload: boolean } | null }>;
        }
      ).formatLoanView(tx, baseLoanRow, "u-fd", ["finance_director"], new Map(), null, new Map());
      expect(loanViewAuthorized.evidenceFile?.canDownload).toBe(true);

      const loanViewUnauthorized = await (
        loanSvc as unknown as {
          formatLoanView(
            client: unknown,
            row: unknown,
            actorId: string,
            roles: readonly string[],
            contexts: Map<string, unknown>,
            rolling: unknown,
            bankFees: Map<string, unknown>
          ): Promise<{ evidenceFile: { canDownload: boolean } | null }>;
        }
      ).formatLoanView(tx, { ...baseLoanRow, status: "draft" }, "u-fd", ["finance_director"], new Map(), null, new Map());
      expect(loanViewUnauthorized.evidenceFile?.canDownload).toBe(false);

      const writeOffSvc = new OutboundLoanWriteOffService(tx as never, {} as never, new AuditService(tx as never));
      const baseWriteOffRow = {
        id: "wo-1",
        code: "WO-2026-001",
        status: "in_approval",
        fundingChannel: "company_public",
        outboundLoanId: "loan-1",
        outboundLoan: {
          id: "loan-1",
          code: "OL-2026-001",
          borrowerNameSnapshot: "外部单位",
          principalYuan: new Prisma.Decimal("10000"),
          disbursedYuan: new Prisma.Decimal("10000"),
          repaidPrincipalYuan: new Prisma.Decimal("0"),
          writeOffPrincipalYuan: new Prisma.Decimal("0"),
          status: "active",
          fundingChannel: "company_public"
        },
        projectId: "proj-1",
        project: { id: "proj-1", name: "项目一" },
        companyEntityId: "co-1",
        companyEntity: { id: "co-1", name: "本司" },
        amountYuan: new Prisma.Decimal("2000"),
        writeOffAmountYuan: new Prisma.Decimal("2000"),
        writeOffDate: now,
        reason: "无法收回",
        note: null,
        evidenceFileId: "file-wo-1",
        evidenceFile: { id: "file-wo-1", originalName: "核销说明.pdf", mimeType: "application/pdf", sizeBytes: 1024 },
        approvalInstanceId: "inst-wo-1",
        operatingFactId: null,
        operatingImpactEntryId: null,
        requestedByUserId: "u-staff",
        requestedBy: { id: "u-staff", name: "申请人" },
        approvedAt: null,
        rejectedAt: null,
        abandonedAt: null,
        createdAt: now,
        updatedAt: now
      };
      const woAuthorized = await (
        writeOffSvc as unknown as {
          formatWriteOffView(
            client: unknown,
            row: unknown,
            actorId: string,
            roles: readonly string[]
          ): Promise<{ evidenceFile: { canDownload: boolean } | null }>;
        }
      ).formatWriteOffView(tx, baseWriteOffRow, "u-fd", ["finance_director"]);
      expect(woAuthorized.evidenceFile?.canDownload).toBe(true);

      const woUnauthorized = await (
        writeOffSvc as unknown as {
          formatWriteOffView(
            client: unknown,
            row: unknown,
            actorId: string,
            roles: readonly string[]
          ): Promise<{ evidenceFile: { canDownload: boolean } | null }>;
        }
      ).formatWriteOffView(tx, baseWriteOffRow, "u-emp", []);
      expect(woUnauthorized.evidenceFile?.canDownload).toBe(false);
    });
  });

  describe("Verifier #16 red-team regressions: Spot duty scope/per-node/revoked candidate, RegisteredPaymentVoucher projectVisible, skipped node in FileService, PaymentPlan alignment & ownerUserId order", () => {
    it("SpotProcurementAccessService enforces SPOT_APPROVAL_DUTY_RESOURCE, prevents cross-node delegation leak, and rejects revoked-role frozen candidates", async () => {
      const roles: RoleFixture = {
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-fd": { global: ["finance_director"] },
        "u-fd-revoked": { projects: { "proj-1": ["employee"] } },
        "u-delegate": { projects: { "proj-2": ["employee"] } }
      };
      const roleTables = makeRoleTables(roles);
      const makeSpotTwoNodeSvc = (
        delegation: Record<string, unknown> | null,
        node1Candidates = ["u-fd"]
      ) => {
        const db = {
          ...roleTables,
          spotProcurementPayment: {
            findMany: jest.fn().mockResolvedValue([
              { id: "sp-pay-1", procurementId: "sp-1", projectId: "proj-1", handlerUserId: "u-handler", status: "approval_pending" }
            ])
          },
          spotProcurement: {
            findMany: jest.fn().mockResolvedValue([
              { id: "sp-1", projectId: "proj-1", applicantUserId: "u-handler", handlerUserId: "u-handler", currentVersionId: "sp-v1", status: "approved" }
            ])
          },
          spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
          approvalInstance: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "inst-sp-pay-1",
                businessType: "spot_procurement_payment",
                businessId: "sp-pay-1",
                status: "in_progress",
                currentNodeIndex: 0,
                frozenNodes: [
                  {
                    protocolVersion: 1,
                    executionMode: "serial",
                    name: "项目经理",
                    mode: "any",
                    roleKeys: ["project_manager"],
                    roleScopesByRole: { project_manager: "project" },
                    candidateUserIds: ["u-pm"]
                  },
                  {
                    protocolVersion: 1,
                    executionMode: "serial",
                    name: "财务主管",
                    mode: "any",
                    roleKeys: ["finance_director"],
                    roleScopesByRole: { finance_director: "global" },
                    candidateUserIds: node1Candidates
                  }
                ]
              }
            ])
          },
          spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
          supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
          supplierBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
          approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
          approvalDelegation: {
            findMany: jest.fn().mockResolvedValue(delegation ? [delegation] : [])
          }
        };
        return { db, service: new SpotProcurementAccessService(db as never) };
      };
      const checkSpot = (svc: SpotProcurementAccessService, db: unknown, actorId: string) =>
        (
          svc as unknown as {
            resolveBoundBusinessAccess(
              client: unknown,
              actorUserId: string,
              versionIds: ReadonlySet<string>,
              paymentIds: ReadonlySet<string>,
              formalPdfBusinessKeys: ReadonlySet<string>,
              directlyAssociatedActorUserIds?: ReadonlySet<string>,
              forApprovalForm?: boolean
            ): Promise<string>;
          }
        ).resolveBoundBusinessAccess(db, actorId, new Set(), new Set(["sp-pay-1"]), new Set(), new Set(), false);

      // Exact SPOT_APPROVAL_DUTY_RESOURCE + spot_procurement.approve on matching node 1 -> allowed
      const exactDuty = makeSpotTwoNodeSvc({
        fromUserId: "u-fd",
        actionKey: "spot_procurement.approve",
        resourceType: SPOT_APPROVAL_DUTY_RESOURCE,
        resourceId: "inst-sp-pay-1:1"
      });
      expect(await checkSpot(exactDuty.service, exactDuty.db, "u-delegate")).toBe("allowed");

      // Legacy wrong resourceType "spot_approval_duty" -> denied
      const wrongResourceType = makeSpotTwoNodeSvc({
        fromUserId: "u-fd",
        actionKey: "spot_procurement.approve",
        resourceType: "spot_approval_duty",
        resourceId: "inst-sp-pay-1:1"
      });
      expect(await checkSpot(wrongResourceType.service, wrongResourceType.db, "u-delegate")).toBe("denied");

      // Cross-node leak: u-fd only holds finance_director (node 1), delegated ONLY for node 0 (:0) -> must be denied!
      const crossNodeLeak = makeSpotTwoNodeSvc({
        fromUserId: "u-fd",
        actionKey: "spot_procurement.approve",
        resourceType: SPOT_APPROVAL_DUTY_RESOURCE,
        resourceId: "inst-sp-pay-1:0"
      });
      expect(await checkSpot(crossNodeLeak.service, crossNodeLeak.db, "u-delegate")).toBe("denied");

      // Revoked-role frozen candidate: u-fd-revoked is in candidateUserIds of node 1 but lost finance_director -> denied directly & via delegate!
      const revokedCandidate = makeSpotTwoNodeSvc(
        {
          fromUserId: "u-fd-revoked",
          actionKey: "spot_procurement.approve",
          resourceType: SPOT_APPROVAL_DUTY_RESOURCE,
          resourceId: "inst-sp-pay-1:1"
        },
        ["u-fd-revoked"]
      );
      expect(await checkSpot(revokedCandidate.service, revokedCandidate.db, "u-fd-revoked")).toBe("denied");
      expect(await checkSpot(revokedCandidate.service, revokedCandidate.db, "u-delegate")).toBe("denied");
    });

    it("RegisteredPaymentVoucher blocks global/project sensitive roles on inactive projects while still allowing cross-project delegates", async () => {
      const roles: RoleFixture = {
        "u-fd": { global: ["finance_director"] },
        "u-pm": { projects: { "proj-1": ["project_manager"] } },
        "u-cross-delegate": { projects: { "proj-2": ["employee"] } },
        "u-inactive": { global: ["finance_director"], isActive: false }
      };
      const roleTables = makeRoleTables(roles);
      const buildVoucherForProject = (projectActive: boolean, delegateHit: boolean) =>
        makeFileService({
          ...roleTables,
          project: {
            findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: projectActive }),
            findMany: jest.fn().mockResolvedValue(
              projectActive
                ? [{ id: "proj-1", isActive: true }, { id: "proj-2", isActive: true }]
                : [{ id: "proj-2", isActive: true }]
            )
          },
          paymentRequest: {
            findUnique: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "proj-1", status: "paid" })
          },
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query?.strings?.join(" ") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "installed" }];
            if (sql.includes("registered_payment_voucher_download")) {
              return [{ executionId: "exec-1", verifiedExecutionId: "exec-1", paymentRequestId: "pay-1", contentSha256: sha }];
            }
            if (sql.includes('FROM "ApprovalInstance"')) {
              return delegateHit ? [{ id: "inst-pay-1" }] : [];
            }
            return [];
          })
        });

      // Inactive project -> finance_director & project_manager CANNOT bypass via role shortcut!
      const inactiveProj = buildVoucherForProject(false, false);
      await expect(inactiveProj.service.assertCanDownloadFile(inactiveProj.tx as never, "file-1", "u-fd")).rejects.toBeInstanceOf(ForbiddenException);
      await expect(inactiveProj.service.assertCanDownloadFile(inactiveProj.tx as never, "file-1", "u-pm")).rejects.toBeInstanceOf(ForbiddenException);

      // Inactive user on active project -> denied
      const activeProj = buildVoucherForProject(true, false);
      await expect(activeProj.service.assertCanDownloadFile(activeProj.tx as never, "file-1", "u-inactive")).rejects.toBeInstanceOf(ForbiddenException);

      // Active project -> finance_director allowed
      await expect(activeProj.service.assertCanDownloadFile(activeProj.tx as never, "file-1", "u-fd")).resolves.toMatchObject({ id: "file-1" });

      // Cross-project delegate -> still allowed even without project visibility
      const delegated = buildVoucherForProject(false, true);
      await expect(delegated.service.assertCanDownloadFile(delegated.tx as never, "file-1", "u-cross-delegate")).resolves.toMatchObject({ id: "file-1" });
    });

    it("FileService.isApprovalParticipantOrPending ignores skipped nodes", async () => {
      const roles: RoleFixture = {
        "u-eng-p1": { projects: { "proj-1": ["engineering_director"] } }
      };
      const roleTables = makeRoleTables(roles);
      const { service, tx } = makeFileService({ ...roleTables });
      const instance = {
        id: "inst-1",
        businessType: "contract_version",
        businessId: "cv-1",
        applicantUserId: "u-staff",
        status: "in_progress",
        currentNodeIndex: 1,
        frozenNodes: [
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"],
            roleScopesByRole: { project_manager: "project" },
            approvedRoleKeys: ["project_manager"]
          },
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "项目技术总工",
            mode: "any",
            roleKeys: ["engineering_director"],
            roleScopesByRole: { engineering_director: "project" },
            approvedRoleKeys: [],
            skipped: true,
            skipReason: "project_engineering_director_unconfigured"
          },
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "合同部主管",
            mode: "any",
            roleKeys: ["contract_director"],
            roleScopesByRole: { contract_director: "global" },
            approvedRoleKeys: []
          }
        ]
      };
      const allowed = await (
        service as unknown as {
          isApprovalParticipantOrPending(
            client: unknown,
            inst: unknown,
            projectId: string,
            actorId: string
          ): Promise<boolean>;
        }
      ).isApprovalParticipantOrPending(tx, instance, "proj-1", "u-eng-p1");
      expect(allowed).toBe(false);
    });

    it("aligns project_fund_plan payment read access for signed settlement & effective contract files, and enforces active/non-super_admin/non-voided before ownerUserId", async () => {
      const roles: RoleFixture = {
        "u-plan-approver": { projects: { "proj-2": ["employee"] } },
        "u-owner-inactive": { projects: { "proj-1": ["contract_staff"] }, isActive: false },
        "u-owner-sa": { global: ["super_admin"] }
      };
      const roleTables = makeRoleTables(roles);
      const signedFile = {
        id: "file-ss-plan",
        originalName: "计划付款结算原件.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        objectKey: `${signedSettlementUploadPrefix("proj-1")}ss-plan.pdf`,
        storageStatus: "active",
        contentSha256: sha,
        uploadedByUserId: "u-staff",
        createdAt: now
      };

      // Signed settlement linked to a non-draft PaymentRequest with paymentPlanId -> allowed via project_fund_plan
      const planSsSvc = makeFileService({
        ...roleTables,
        fileObject: { findUnique: jest.fn().mockResolvedValue(signedFile), findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlementAttachment: {
          findUnique: jest.fn().mockResolvedValue({
            sha256: sha,
            settlement: {
              id: "ss-plan-1",
              projectId: "proj-1",
              contractKind: "downstream",
              contractId: "c-1",
              ownerUserId: "u-staff",
              state: "confirmed"
            }
          })
        },
        contract: { findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "labor_subcontract" }) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pay-plan-1", status: "approval_pending", paymentPlanId: "plan-1" }
          ])
        },
        paymentPlan: {
          findMany: jest.fn().mockResolvedValue([
            { id: "plan-1", createdByUserId: "u-other", submittedByUserId: "u-other" }
          ])
        },
        $queryRaw: jest.fn(async (query: { strings?: readonly string[]; values?: readonly unknown[] }) => {
          const sql = query?.strings?.join(" ") ?? "";
          if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
          if (sql.includes('FROM "ApprovalInstance"') && query?.values?.includes("project_fund_plan")) {
            return [{ businessId: "plan-1" }];
          }
          return [];
        })
      });
      await expect(
        planSsSvc.service.assertCanDownloadFile(planSsSvc.tx as never, "file-ss-plan", "u-plan-approver")
      ).resolves.toMatchObject({ id: "file-ss-plan" });

      // Effective contract payment read access also checks paymentPlanId -> project_fund_plan
      expect(
        await hasEffectiveContractPaymentReadAccess(planSsSvc.tx, "c-1", "u-plan-approver", [])
      ).toBe(true);

      // ownerUserId boundary order: inactive owner & super_admin owner are denied even when ownerUserId === actorUserId
      const ownerBoundary = makeFileService({ ...roleTables });
      const canReadDynamic = (actorId: string, voidedAt: Date | null = null) =>
        (
          ownerBoundary.service as unknown as {
            canActorReadContractScopedOrDynamicFile(
              client: unknown,
              contract: { id: string; projectId: string; ownerUserId: string; voidedAt: Date | null; contractTypeKey: string },
              version: { id: string; status: string },
              actorUserId: string
            ): Promise<boolean>;
          }
        ).canActorReadContractScopedOrDynamicFile(
          ownerBoundary.tx,
          { id: "c-1", projectId: "proj-1", ownerUserId: actorId, voidedAt, contractTypeKey: "labor_subcontract" },
          { id: "cv-1", status: "effective" },
          actorId
        );
      expect(await canReadDynamic("u-owner-inactive")).toBe(false);
      expect(await canReadDynamic("u-owner-sa")).toBe(false);
      expect(await canReadDynamic("u-plan-approver", now)).toBe(false);
    });
  });
});
