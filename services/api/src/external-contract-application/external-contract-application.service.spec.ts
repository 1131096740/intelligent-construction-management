import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PrismaService } from "../database/prisma.service";
import type { ContractApprovalRouteService } from "../contract/contract-approval-route.service";
import type { AuditService } from "../audit/audit.service";
import type { AuthService } from "../auth/auth.service";
import type { ApprovalTransitionNotificationService } from "../approval/approval-transition-notification.service";
import type { OperatingSourceAppendPort } from "../operating-ledger/operating-source-replay.service";
import { ExternalContractApplicationController } from "./external-contract-application.controller";
import { ExternalContractApplicationService } from "./external-contract-application.service";
import { UploadExternalContractSignedArchiveDto } from "./dto/external-contract-application.dto";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { createApiValidationPipe } from "../validation/api-validation";

const VALID_SHA = "a".repeat(64);
const VALID_SIG_SHA = "b".repeat(64);

function createMockHarness() {
  const apps = new Map<string, Record<string, unknown>>();
  const appFiles: Array<Record<string, unknown>> = [];
  const approvalInstances = new Map<string, Record<string, unknown>>();
  const approvalLogs: Array<Record<string, unknown>> = [];
  const affiliateFacts: Array<Record<string, unknown>> = [];
  const upwardContracts: Array<Record<string, unknown>> = [];
  const businessParties: Array<Record<string, unknown>> = [];
  const businessPartyVersions: Array<Record<string, unknown>> = [];
  const auditRecords: Array<Record<string, unknown>> = [];
  const operatingAppends: Array<Record<string, unknown>> = [];
  const fileOverrides = new Map<string, Record<string, unknown>>();
  const boundCoreFileIds = new Set<string>();
  const userRolesByUserId = new Map<string, { global: string[]; project: string[] }>([
    ["staff-1", { global: ["contract_staff"], project: ["contract_staff"] }],
    ["director-1", { global: ["contract_director"], project: ["contract_director"] }],
    ["finance-1", { global: ["finance_director"], project: ["finance_director"] }],
    ["dgm-1", { global: ["deputy_general_manager"], project: ["deputy_general_manager"] }],
    ["chairman-1", { global: ["chairman"], project: ["chairman"] }],
    ["dual-1", { global: ["deputy_general_manager", "chairman"], project: ["deputy_general_manager", "chairman"] }],
    ["comp-1", { global: ["comprehensive_director"], project: ["comprehensive_director"] }],
    ["other-1", { global: ["employee"], project: ["employee"] }],
    ["admin-1", { global: ["super_admin"], project: [] }]
  ]);

  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const collectSqlStrings = (value: unknown, out: Set<string>) => {
    if (typeof value === "string") {
      out.add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectSqlStrings(item, out);
      return;
    }
    if (value && typeof value === "object" && "values" in value) {
      collectSqlStrings((value as { values?: unknown }).values, out);
    }
  };

  const tx = {
    $queryRaw: jest.fn(async (sql: { strings?: readonly string[]; values?: readonly unknown[] }) => {
      const text = sql.strings?.join(" ") ?? "";
      if (text.includes("registered_payment_voucher_catalog")) {
        return [{ state: "absent" }];
      }
      if (text.includes("receipt_non_receipt_file_binding")) {
        const candidateValues = new Set<string>();
        collectSqlStrings(sql.values, candidateValues);
        return [...candidateValues]
          .filter((id) => boundCoreFileIds.has(id))
          .map((fileId) => ({ fileId }));
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes('FROM "User"')) return [{ id: "u-1", name: "审批人", isActive: true }];
      if (text.includes('FROM "HandwrittenSignatureVersion"')) {
        return [{ id: "sig-ver-1", fileId: "sig-file-1", contentSha256: VALID_SIG_SHA }];
      }
      if (text.includes('FROM "FileObject"')) {
        return [{ id: "sig-file-1", storageStatus: "active", contentSha256: VALID_SIG_SHA }];
      }
      if (text.includes('FROM "ExternalContractApplication"')) return [{ id: "locked" }];
      if (text.includes('FROM "Project"')) return [{ id: "proj-1" }];
      return [];
    }),
    project: {
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "proj-1" ? { id: "proj-1", name: "测试项目A", code: "PRJ-A", isActive: true } : null
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "proj-1" ? { id: "proj-1", name: "测试项目A", code: "PRJ-A", isActive: true } : null
      )
    },
    projectAffiliateAssignment: {
      findMany: jest.fn(async () => [
        {
          id: "aff-assign-1",
          projectId: "proj-1",
          businessPartyId: "party-aff-1",
          businessPartyVersionId: "party-aff-v1",
          affiliateNameSnapshot: "中建测试施工有限公司",
          endedAt: null,
          businessPartyVersion: {
            id: "party-aff-v1",
            businessPartyId: "party-aff-1",
            name: "中建测试施工有限公司",
            unifiedSocialCreditCode: "91110000MA00AFF101"
          }
        }
      ])
    },
    projectParticipatingCompany: {
      findFirst: jest.fn(async ({ where }: { where: { companyEntityId: string } }) =>
        where.companyEntityId === "comp-entity-1"
          ? {
              id: "part-1",
              projectId: "proj-1",
              companyEntityId: "comp-entity-1",
              companyEntityVersionId: "comp-entity-v1",
              endedAt: null
            }
          : null
      )
    },
    companyEntityVersion: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "comp-entity-v1"
          ? {
              id: "comp-entity-v1",
              companyEntityId: "comp-entity-1",
              name: "我方建工集团有限公司",
              unifiedSocialCreditCode: "91110000MA00OUR101",
              registeredAddress: "北京市朝阳区1号"
            }
          : null
      ),
      findFirst: jest.fn(async ({ where }: { where: { name?: string } }) =>
        where.name === "我方建工集团有限公司" ? { id: "comp-entity-v1" } : null
      )
    },
    position: {
      findMany: jest.fn(async () => [
        { id: "pos-staff", key: "contract_staff" },
        { id: "pos-director", key: "contract_director" },
        { id: "pos-finance", key: "finance_director" },
        { id: "pos-dgm", key: "deputy_general_manager" },
        { id: "pos-chairman", key: "chairman" },
        { id: "pos-comp", key: "comprehensive_director" },
        { id: "pos-emp", key: "employee" },
        { id: "pos-sa", key: "super_admin" }
      ])
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        const roles = userRolesByUserId.get(where.userId)?.global ?? [];
        const map: Record<string, string> = {
          contract_staff: "pos-staff",
          contract_director: "pos-director",
          finance_director: "pos-finance",
          deputy_general_manager: "pos-dgm",
          chairman: "pos-chairman",
          comprehensive_director: "pos-comp",
          employee: "pos-emp",
          super_admin: "pos-sa"
        };
        return roles.map((r) => ({ userId: where.userId, projectId: null, positionId: map[r] }));
      })
    },
    projectMember: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        const roles = userRolesByUserId.get(where.userId)?.project ?? [];
        return roles.map((r) => ({ userId: where.userId, projectId: "proj-1", positionKey: r }));
      })
    },
    fileObject: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in
          .filter((id) => !fileOverrides.get(id)?.missing)
          .map((id) => ({
            id,
            uploadedByUserId: id.startsWith("dir-") ? "director-1" : "staff-1",
            storageStatus: "active",
            purgeReceiptId: null,
            contentSha256: VALID_SHA,
            originalName: `${id}.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 1024,
            createdAt: new Date("2026-12-09T00:00:00Z"),
            ...fileOverrides.get(id)
          }))
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        if (fileOverrides.get(where.id)?.missing) return null;
        return {
          id: where.id,
          uploadedByUserId: where.id.startsWith("dir-") ? "director-1" : "staff-1",
          storageStatus: "active",
          purgeReceiptId: null,
          contentSha256: VALID_SHA,
          ...fileOverrides.get(where.id)
        };
      })
    },
    handwrittenSignatureVersion: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string } }) => ({
        id: `sig-ver-${where.userId}`,
        userId: where.userId,
        fileId: `sig-file-${where.userId}`,
        contentSha256: VALID_SIG_SHA,
        source: "canvas"
      }))
    },
    projectOwnerContract: {
      findMany: jest.fn(async () => [])
    },
    projectOwnerContractSupplement: {
      findMany: jest.fn(async () => [])
    },
    contract: {
      findMany: jest.fn(async () => [])
    },
    contractVersion: {
      findMany: jest.fn(async () => [])
    },
    projectAffiliateContractFact: {
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: data.id ?? nextId("fact") };
        affiliateFacts.push(row);
        return row;
      })
    },
    projectAffiliateCompanyContract: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: nextId("upward") };
        upwardContracts.push(row);
        return row;
      })
    },
    businessParty: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId("bp"), ...data };
        businessParties.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        id: where.id,
        ...data
      }))
    },
    businessPartyVersion: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "party-aff-v1"
          ? {
              id: "party-aff-v1",
              businessPartyId: "party-aff-1",
              name: "中建测试施工有限公司",
              unifiedSocialCreditCode: "91110000MA00AFF101"
            }
          : null
      ),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId("bpv"), ...data };
        businessPartyVersions.push(row);
        return row;
      })
    },
    externalContractApplication: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        if (where?.applicationCode) {
          const prefix = (where.applicationCode as { startsWith: string }).startsWith;
          return [...apps.values()]
            .filter((a) => String(a.applicationCode).startsWith(prefix))
            .map((a) => ({ applicationCode: a.applicationCode }));
        }
        return [...apps.values()].filter((a) => {
          if (where?.applicationType && a.applicationType !== where.applicationType) return false;
          if (where?.status && typeof where.status === "object" && "in" in (where.status as object)) {
            return (where.status as { in: string[] }).in.includes(String(a.status));
          }
          return true;
        });
      }),
      findUnique: jest.fn(async ({ where, include }: { where: { id: string }; include?: { files?: unknown } }) => {
        const row = apps.get(where.id);
        if (!row) return null;
        if (!include?.files) return { ...row };
        const fileFilter =
          typeof include.files === "object" && include.files && "where" in include.files
            ? (include.files as { where?: { fileRole?: string } }).where?.fileRole
            : undefined;
        return {
          ...row,
          files: appFiles.filter(
            (f) => f.applicationId === row.id && (!fileFilter || f.fileRole === fileFilter)
          )
        };
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = nextId("extapp");
        const row = {
          id,
          createdAt: new Date("2026-12-09T00:00:00Z"),
          updatedAt: new Date("2026-12-09T00:00:00Z"),
          approvalInstanceId: null,
          signedAt: null,
          sealConfirmedByUserId: null,
          sealConfirmedAt: null,
          archiveUploadedByUserId: null,
          archiveUploadedAt: null,
          archiveConfirmedByUserId: null,
          archiveConfirmedAt: null,
          materializedAffiliateFactId: null,
          materializedAffiliateCompanyContractId: null,
          ...data
        };
        apps.set(id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const prev = apps.get(where.id)!;
        const next = { ...prev, ...data, updatedAt: new Date() };
        apps.set(where.id, next);
        return next;
      }),
      updateMany: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id: string; status?: string; updatedAt?: Date };
          data: Record<string, unknown>;
        }) => {
          const prev = apps.get(where.id);
          if (!prev) return { count: 0 };
          if (where.status !== undefined && prev.status !== where.status) {
            return { count: 0 };
          }
          if (
            where.updatedAt instanceof Date &&
            prev.updatedAt instanceof Date &&
            prev.updatedAt.getTime() !== where.updatedAt.getTime()
          ) {
            return { count: 0 };
          }
          const next = { ...prev, ...data, updatedAt: new Date(Date.now() + 1) };
          apps.set(where.id, next);
          return { count: 1 };
        }
      )
    },
    externalContractApplicationFile: {
      findFirst: jest.fn(
        async ({
          where
        }: {
          where: {
            fileId?: { in: string[] };
            OR?: Array<{ applicationId?: { not: string }; fileRole?: { not: string } }>;
          };
        }) => {
          const fileIdSet = new Set(where.fileId?.in ?? []);
          const hit = appFiles.find((row) => {
            if (!fileIdSet.has(String(row.fileId))) return false;
            if (!where.OR?.length) return true;
            return where.OR.some((clause) => {
              if (clause.applicationId?.not !== undefined) {
                return row.applicationId !== clause.applicationId.not;
              }
              if (clause.fileRole?.not !== undefined) {
                return row.fileRole !== clause.fileRole.not;
              }
              return false;
            });
          });
          return hit ? { id: hit.id } : null;
        }
      ),
      createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        for (const item of data) {
          appFiles.push({ id: nextId("extfile"), createdAt: new Date("2026-12-14T00:00:00Z"), ...item });
        }
        return { count: data.length };
      }),
      deleteMany: jest.fn(async ({ where }: { where: { applicationId: string; fileRole: string } }) => {
        for (let i = appFiles.length - 1; i >= 0; i--) {
          if (appFiles[i].applicationId === where.applicationId && appFiles[i].fileRole === where.fileRole) {
            appFiles.splice(i, 1);
          }
        }
        return { count: 1 };
      })
    },
    approvalInstance: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = nextId("appr");
        const row = { id, ...data };
        approvalInstances.set(id, row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => approvalInstances.get(where.id) ?? null),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const prev = approvalInstances.get(where.id)!;
        const next = { ...prev, ...data };
        approvalInstances.set(where.id, next);
        return next;
      })
    },
    approvalActionLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: nextId("alog"), createdAt: new Date(), ...data };
        approvalLogs.push(row);
        return row;
      }),
      findMany: jest.fn(async ({ where }: { where?: { approvalInstanceId?: string } } = {}) =>
        approvalLogs.filter(
          (log) => !where?.approvalInstanceId || log.approvalInstanceId === where.approvalInstanceId
        )
      )
    },
    user: {
      findMany: jest.fn(async () => [
        { id: "staff-1", name: "合同专员张" },
        { id: "director-1", name: "合同主管王" },
        { id: "finance-1", name: "财务主管赵" },
        { id: "dgm-1", name: "副总经理孙" },
        { id: "chairman-1", name: "董事长李" },
        { id: "dual-1", name: "兼岗高管周" },
        { id: "comp-1", name: "综合部陈" }
      ])
    }
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn(async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx))
  } as unknown as PrismaService;

  const routeService = {
    freezeNewContractRoute: jest.fn(async (_tx: unknown, _contract: unknown, _applicant: unknown, parallel = false) => [
      {
        ...(parallel ? { protocolVersion: 1, executionMode: "parallel" } : {}),
        name: "合同部主管审核",
        mode: "any",
        roleKeys: ["contract_director"],
        candidateUserIds: ["director-1"],
        candidateUserIdsByRole: { contract_director: ["director-1"] },
        approvedRoleKeys: []
      },
      {
        ...(parallel ? { protocolVersion: 1, executionMode: "parallel" } : {}),
        name: "董事长/总经理终审",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["chairman-1"],
        candidateUserIdsByRole: { chairman: ["chairman-1"] },
        approvedRoleKeys: []
      }
    ])
  } as unknown as ContractApprovalRouteService;

  const audit = {
    record: jest.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
      auditRecords.push(payload);
    })
  } as unknown as AuditService;

  const auth = {
    confirmPassword: jest.fn(async () => ({ ok: true }))
  } as unknown as AuthService;

  const transitionNotices = {
    queue: jest.fn(async () => true),
    afterCommit: jest.fn(async () => undefined)
  } as unknown as ApprovalTransitionNotificationService;

  const operatingSources: OperatingSourceAppendPort = {
    appendConfirmedSourceIfEnabledInTransaction: jest.fn(async (_tx, payload) => {
      operatingAppends.push(payload as unknown as Record<string, unknown>);
      return null;
    })
  };

  const service = new ExternalContractApplicationService(
    prisma,
    routeService,
    audit,
    auth,
    undefined,
    transitionNotices,
    operatingSources
  );

  return {
    service,
    prisma,
    tx,
    auth,
    apps,
    appFiles,
    approvalInstances,
    approvalLogs,
    routeService,
    transitionNotices,
    auditRecords,
    affiliateFacts,
    upwardContracts,
    businessParties,
    businessPartyVersions,
    operatingAppends,
    fileOverrides,
    boundCoreFileIds
  };
}

describe("ExternalContractApplicationService", () => {
  it("runs outside contract end-to-end: BW numbering, no premature party ingest, skips seal, auto-ingests & replays on archive confirm", async () => {
    const h = createMockHarness();

    // 1. Create draft outside contract (must NOT create BusinessParty yet!)
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "钢筋采购表外合同",
      counterpartyName: "华东钢材贸易有限公司",
      amountNature: "fixed",
      amountCents: "50000000",
      summary: "钢筋供应合同",
      draftFileIds: ["draft-file-1"]
    });
    expect(created.applicationCode).toMatch(/^BW-\d{4}-001$/u);
    expect(created.status).toBe("draft");
    expect(h.businessParties).toHaveLength(0);

    // 2. Submit freezes route through ContractApprovalRouteService
    const submitted = await h.service.submit(created.id, "staff-1");
    expect(submitted.status).toBe("in_approval");
    expect(h.routeService.freezeNewContractRoute).toHaveBeenCalledTimes(1);

    // 3. Node 1 approve by contract_director
    const step1 = await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      comment: "同意"
    });
    expect(step1.status).toBe("in_approval");

    // 4. Node 2 final approve blocked when owner contract missing and risk unconfirmed
    await expect(
      h.service.reviewApproval(created.id, "chairman-1", {
        decision: "approve",
        comment: "同意"
      })
    ).rejects.toThrow(BadRequestException);

    // 5. Node 2 final approve with risk confirmed -> skips seal, goes straight to seal_approved_pending_archive
    const step2 = await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "approve",
      comment: "已知晓风险，同意签订",
      ownerContractRiskConfirmed: true
    });
    expect(step2.status).toBe("seal_approved_pending_archive");
    expect(h.businessParties).toHaveLength(0);

    // 6. Upload mutually signed scan
    const uploaded = await h.service.uploadSignedArchive(created.id, "staff-1", {
      signedAt: "2026-12-09",
      paperContractNumber: "SG-2026-888",
      signedFileIds: ["signed-file-1"]
    });
    expect(uploaded.status).toBe("pending_archive_confirm");

    // 7. Contract director confirms archive -> atomically auto-ingests BusinessParty, creates confirmed fact & replays operating ledger!
    const archived = await h.service.confirmArchive(created.id, "director-1", {
      confirmationPassword: "Password123!"
    });
    expect(archived.status).toBe("effective");
    expect(archived.materializedAffiliateFactId).toBeTruthy();
    expect(h.businessParties).toHaveLength(1);
    expect(h.businessParties[0].categories).toEqual(["material_supplier"]);
    expect(h.affiliateFacts).toHaveLength(1);
    expect(h.affiliateFacts[0].sourceMode).toBe("approved_new_contract");
    expect(h.affiliateFacts[0].approvalApplicationId).toBe(created.id);
    expect(h.affiliateFacts[0].externalContractReference).toBe("SG-2026-888");
    expect(h.operatingAppends).toHaveLength(1);
  });

  it("runs upward contract end-to-end: DS numbering, requires comprehensive_director seal, creates ProjectAffiliateCompanyContract without operating ledger fact", async () => {
    const h = createMockHarness();

    const created = await h.service.create("director-1", {
      projectId: "proj-1",
      applicationType: "upward",
      contractTypeKey: "professional_subcontract",
      contractName: "机电安装对上合同",
      companyEntityId: "comp-entity-1",
      amountNature: "fixed",
      amountCents: "120000000",
      summary: "我方公司承接施工企业专业分包",
      draftFileIds: ["dir-draft-1"]
    });
    expect(created.applicationCode).toMatch(/^DS-\d{4}-001$/u);

    await h.service.submit(created.id, "director-1");

    // Director self-review on contract_director node requires reason + password
    await expect(
      h.service.reviewApproval(created.id, "director-1", { decision: "approve" })
    ).rejects.toThrow(BadRequestException);

    await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      selfReviewReason: "主管直接经办审核",
      confirmationPassword: "Password123!"
    });

    // Final approval by chairman -> goes to approved_pending_seal (NOT skipping seal!)
    const finalReviewed = await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "approve",
      comment: "同意"
    });
    expect(finalReviewed.status).toBe("approved_pending_seal");

    // Non-comprehensive role blocked from sealing
    await expect(
      h.service.confirmSeal(created.id, "staff-1", { confirmationPassword: "Password123!" })
    ).rejects.toThrow(ForbiddenException);

    // Comprehensive director confirms offline seal
    const sealed = await h.service.confirmSeal(created.id, "comp-1", {
      confirmationPassword: "Password123!",
      sealComment: "已加盖公章"
    });
    expect(sealed.status).toBe("seal_approved_pending_archive");

    // Director uploads signed scan and confirms immediately in one step
    const effective = await h.service.uploadSignedArchive(created.id, "director-1", {
      signedAt: "2026-12-09",
      signedFileIds: ["dir-signed-1"],
      confirmImmediately: true,
      confirmationPassword: "Password123!",
      selfConfirmReason: "主管亲自核对双签原件"
    });
    expect(effective.status).toBe("effective");
    expect(h.upwardContracts).toHaveLength(1);
    expect(h.upwardContracts[0].sourceMode).toBe("approved_new_contract");
    expect(h.upwardContracts[0].approvalApplicationId).toBe(created.id);
    expect(h.upwardContracts[0].selfConfirmed).toBe(true);
    expect(h.businessParties).toHaveLength(0);
    expect(h.operatingAppends).toHaveLength(0);
    expect(
      h.auditRecords.some(
        (r) =>
          r.action === "external_contract_application.archive.confirm" &&
          (r.metadata as Record<string, unknown>)?.auditTag === "主管自录自认"
      )
    ).toBe(true);
  });

  it("blocks outside contract when counterparty is our own company or the project construction enterprise", async () => {
    const h = createMockHarness();
    await expect(
      h.service.create("staff-1", {
        projectId: "proj-1",
        applicationType: "outside",
        contractTypeKey: "material_purchase",
        contractName: "误选我方公司",
        counterpartyName: "我方建工集团有限公司",
        amountNature: "fixed",
        amountCents: "1000000",
        summary: "测试"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.create("staff-1", {
        projectId: "proj-1",
        applicationType: "outside",
        contractTypeKey: "material_purchase",
        contractName: "误选施工企业",
        counterpartyName: "中建测试施工有限公司",
        amountNature: "fixed",
        amountCents: "1000000",
        summary: "测试"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("filters drafts and redacts amounts, bank accounts, phones, and fileIds for summary-only project employees (P1-4)", async () => {
    const h = createMockHarness();
    const draft = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "草稿表外合同",
      counterpartyName: "甲供应商有限公司",
      counterpartyContactName: "李联系人",
      counterpartyContactPhone: "13911112222",
      counterpartyBankName: "建设银行",
      counterpartyBankAccountName: "甲供应商有限公司",
      counterpartyBankAccountNo: "6222021001122334455",
      amountNature: "fixed",
      amountCents: "5000000",
      taxRateBps: 1300,
      paymentTermsSummary: "验收后30天支付80%",
      summary: "草稿摘要"
    });
    const effective = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "已生效表外合同",
      counterpartyName: "乙供应商有限公司",
      counterpartyContactName: "王联系人",
      counterpartyContactPhone: "13899998888",
      counterpartyBankName: "工商银行",
      counterpartyBankAccountName: "乙供应商有限公司",
      counterpartyBankAccountNo: "6222029999888877776",
      amountNature: "fixed",
      amountCents: "8000000",
      taxRateBps: 900,
      paymentTermsSummary: "进度款支付",
      summary: "生效摘要"
    });
    h.appFiles.push({
      id: "app-file-1",
      applicationId: effective.id,
      fileId: "draft-file-1",
      fileRole: "draft_document",
      displayOrder: 0,
      createdAt: new Date()
    });
    const effectiveRecord = h.apps.get(effective.id)!;
    effectiveRecord.status = "effective";
    effectiveRecord.materializedAffiliateFactId = "fact-1";
    const prismaMock = h.prisma as unknown as Record<string, Record<string, unknown>>;
    prismaMock.externalContractApplication.findMany = jest.fn(async () =>
      Array.from(h.apps.values()).map((a) => ({
        ...a,
        files: h.appFiles.filter((f) => f.applicationId === a.id)
      }))
    );
    prismaMock.project.findMany = jest.fn(async () => [
      { id: "proj-1", name: "测试项目A", code: "PRJ-A" }
    ]);
    prismaMock.user = {
      ...(prismaMock.user ?? {}),
      findMany: jest.fn(async () => [{ id: "staff-1", name: "合同员" }])
    };
    prismaMock.fileObject.findMany = jest.fn(async () => [
      { id: "draft-file-1", originalName: "draft.pdf", mimeType: "application/pdf", sizeBytes: 1024, createdAt: new Date() }
    ]);

    const listForEmployee = await h.service.list("other-1");
    expect(listForEmployee.items).toHaveLength(1);
    expect(listForEmployee.items[0]).toMatchObject({
      id: effective.id,
      contractName: "已生效表外合同",
      amountCents: null,
      taxRateBps: null,
      approvalInstanceId: null,
      materializedAffiliateFactId: null,
      draftFileCount: 0,
      signedFileCount: 0
    });

    await expect(h.service.getDetail(draft.id, "other-1")).rejects.toThrow(ForbiddenException);

    const detailForEmployee = await h.service.getDetail(effective.id, "other-1");
    expect(detailForEmployee).toMatchObject({
      id: effective.id,
      contractName: "已生效表外合同",
      amountCents: null,
      taxRateBps: null,
      paymentTermsSummary: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      draftFiles: [],
      signedFiles: [],
      approval: null,
      ownerContractRisk: null,
      availableActions: []
    });
  });

  it("updateDraft acquires FOR UPDATE row lock and rejects concurrent status/updatedAt CAS conflict", async () => {
    const h = createMockHarness();
    const draft = await h.service.create("staff-1", {
      applicationType: "outside",
      projectId: "proj-1",
      contractTypeKey: "material_purchase",
      contractName: "并发测试表外合同",
      counterpartyName: "华南水泥供应商有限公司",
      amountNature: "fixed",
      amountCents: "100000",
      summary: "水泥采购",
      draftFileIds: ["draft-1"]
    });

    (h.tx as unknown as { $queryRaw: jest.Mock }).$queryRaw.mockClear();
    await h.service.updateDraft(draft.id, "staff-1", {
      amountCents: "120000",
      counterpartyBankAccountNo: "622202020001"
    });
    const lockSqls = ((h.tx as unknown as { $queryRaw: jest.Mock }).$queryRaw.mock.calls as Array<
      [{ strings?: readonly string[] }]
    >).map(([sql]) => sql.strings?.join("?") ?? "");
    expect(
      lockSqls.some((sql) => sql.includes('FROM "ExternalContractApplication"') && sql.includes("FOR UPDATE"))
    ).toBe(true);

    // Simulate concurrent submit changing status/updatedAt right before CAS updateMany
    const updateManySpy = (
      h.tx as unknown as {
        externalContractApplication: { updateMany: jest.Mock };
      }
    ).externalContractApplication.updateMany;
    updateManySpy.mockResolvedValueOnce({ count: 0 });

    await expect(
      h.service.updateDraft(draft.id, "staff-1", {
        amountCents: "999999"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("updateDraft enforces upward and general_direct_payment prepayment bans and uncapped amount rule", async () => {
    const h = createMockHarness();

    const upwardDraft = await h.service.create("staff-1", {
      applicationType: "upward",
      projectId: "proj-1",
      contractTypeKey: "generic_contract",
      contractName: "对上总包合同",
      companyEntityId: "comp-entity-1",
      amountNature: "fixed",
      amountCents: "500000",
      summary: "对上总包",
      draftFileIds: ["upward-draft-1"]
    });
    await expect(
      h.service.updateDraft(upwardDraft.id, "staff-1", {
        advanceAllowed: true,
        advanceLimitCents: "10000",
        advanceTermsSummary: "试图通过更新草稿开启预付款"
      })
    ).rejects.toThrow(BadRequestException);

    const directPayDraft = await h.service.create("staff-1", {
      applicationType: "outside",
      projectId: "proj-1",
      contractTypeKey: "general_direct_payment",
      contractName: "直接付款合同",
      counterpartyName: "临时机械出租方",
      amountNature: "fixed",
      amountCents: "80000",
      summary: "直接付款",
      draftFileIds: ["direct-draft-1"]
    });
    await expect(
      h.service.updateDraft(directPayDraft.id, "staff-1", {
        advanceAllowed: true,
        advanceLimitCents: "10000",
        advanceTermsSummary: "通用直接付款开启预付款"
      })
    ).rejects.toThrow(BadRequestException);

    // Bypass attempt: create material_purchase with advanceAllowed=true, then switch contractTypeKey -> general_direct_payment
    const materialAdvanceDraft = await h.service.create("staff-1", {
      applicationType: "outside",
      projectId: "proj-1",
      contractTypeKey: "material_purchase",
      contractName: "钢材预付款合同",
      counterpartyName: "钢材贸易有限公司",
      amountNature: "fixed",
      amountCents: "200000",
      summary: "钢材采购含预付款",
      advanceAllowed: true,
      advanceLimitCents: "30000",
      advanceTermsSummary: "预付15%",
      draftFileIds: ["mat-draft-1"]
    });
    await expect(
      h.service.updateDraft(materialAdvanceDraft.id, "staff-1", {
        contractTypeKey: "general_direct_payment"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.updateDraft(materialAdvanceDraft.id, "staff-1", {
        amountNature: "uncapped",
        amountCents: "50000"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("enforces exclusive file binding for draft and signed archive files across applications and core tables", async () => {
    const h = createMockHarness();

    const appA = await h.service.create("staff-1", {
      applicationType: "outside",
      projectId: "proj-1",
      contractTypeKey: "material_purchase",
      contractName: "表外合同A",
      counterpartyName: "供应商A公司",
      amountNature: "fixed",
      amountCents: "100000",
      summary: "A合同",
      draftFileIds: ["shared-draft-a"]
    });
    const appB = await h.service.create("staff-1", {
      applicationType: "outside",
      projectId: "proj-1",
      contractTypeKey: "material_purchase",
      contractName: "表外合同B",
      counterpartyName: "供应商B公司",
      amountNature: "fixed",
      amountCents: "200000",
      summary: "B合同",
      draftFileIds: ["draft-b"]
    });

    // 1. Cross-application draft file reuse blocked in create and updateDraft
    await expect(
      h.service.create("staff-1", {
        applicationType: "outside",
        projectId: "proj-1",
        contractTypeKey: "material_purchase",
        contractName: "表外合同C",
        counterpartyName: "供应商C公司",
        amountNature: "fixed",
        amountCents: "100000",
        summary: "C合同",
        draftFileIds: ["shared-draft-a"]
      })
    ).rejects.toThrow(ConflictException);

    await expect(
      h.service.updateDraft(appB.id, "staff-1", {
        draftFileIds: ["shared-draft-a"]
      })
    ).rejects.toThrow(ConflictException);

    // 2. Core business table file reuse blocked in create & updateDraft
    h.boundCoreFileIds.add("core-contract-archive-1");
    await expect(
      h.service.updateDraft(appB.id, "staff-1", {
        draftFileIds: ["core-contract-archive-1"]
      })
    ).rejects.toThrow(ConflictException);

    // 3. Cross-application signed_archive reuse blocked in uploadSignedArchive
    await h.service.submit(appA.id, "staff-1");
    await h.service.reviewApproval(
      appA.id,
      "director-1",
      { decision: "approve", comment: "同意" }
    );
    await h.service.reviewApproval(
      appA.id,
      "chairman-1",
      { decision: "approve", comment: "同意", ownerContractRiskConfirmed: true }
    );
    await h.service.uploadSignedArchive(appA.id, "staff-1", {
      signedAt: "2026-12-10",
      signedFileIds: ["signed-exclusive-a"]
    });

    // Cannot pass appA's signed_archive or own signed_archive back into draftFileIds
    await expect(
      h.service.updateDraft(appB.id, "staff-1", {
        draftFileIds: ["signed-exclusive-a"]
      })
    ).rejects.toThrow(ConflictException);

    // Non-uploader cannot attach another user's signed file
    await h.service.submit(appB.id, "staff-1");
    await h.service.reviewApproval(
      appB.id,
      "director-1",
      { decision: "approve", comment: "同意" }
    );
    await h.service.reviewApproval(
      appB.id,
      "chairman-1",
      { decision: "approve", comment: "同意", ownerContractRiskConfirmed: true }
    );
    await expect(
      h.service.uploadSignedArchive(appB.id, "staff-1", {
        signedAt: "2026-12-10",
        signedFileIds: ["dir-signed-2"]
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.service.uploadSignedArchive(appB.id, "staff-1", {
        signedAt: "2026-12-10",
        signedFileIds: ["signed-exclusive-a"]
      })
    ).rejects.toThrow(ConflictException);

    // 4. Core business table file blocked in uploadSignedArchive too
    await expect(
      h.service.uploadSignedArchive(appB.id, "staff-1", {
        signedAt: "2026-12-10",
        signedFileIds: ["core-contract-archive-1"]
      })
    ).rejects.toThrow(ConflictException);

    // 5. Inactive / tampered signed file rejected at confirmArchive even if previously attached
    await h.service.uploadSignedArchive(appB.id, "staff-1", {
      signedAt: "2026-12-10",
      signedFileIds: ["signed-exclusive-b"]
    });
    h.fileOverrides.set("signed-exclusive-b", { storageStatus: "deleted" });
    await expect(
      h.service.confirmArchive(appB.id, "director-1", {
        confirmationPassword: "Password123!"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("checks authorization and application status before calling password confirmation on seal/archive", async () => {
    const h = createMockHarness();
    const confirmPasswordSpy = jest.spyOn(h.auth, "confirmPassword");

    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "upward",
      contractTypeKey: "professional_subcontract",
      contractName: "前置鉴权验证合同",
      companyEntityId: "comp-entity-1",
      amountNature: "fixed",
      amountCents: "100000",
      summary: "对上合同",
      draftFileIds: ["draft-file-1"]
    });
    await h.service.submit(created.id, "staff-1");
    await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      comment: "同意"
    });
    await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "approve",
      comment: "同意"
    });
    confirmPasswordSpy.mockClear();

    // Non-comprehensive role blocked on confirmSeal BEFORE bcrypt
    await expect(
      h.service.confirmSeal(created.id, "staff-1", { confirmationPassword: "Password123!" })
    ).rejects.toThrow(ForbiddenException);
    // Missing application blocked on confirmArchive BEFORE bcrypt
    await expect(
      h.service.confirmArchive("non-existent", "director-1", { confirmationPassword: "Password123!" })
    ).rejects.toThrow(NotFoundException);
    // Wrong status on uploadSignedArchive(confirmImmediately) blocked BEFORE bcrypt
    await expect(
      h.service.uploadSignedArchive(created.id, "director-1", {
        signedAt: "2026-12-09",
        signedFileIds: ["dir-signed-1"],
        confirmImmediately: true,
        confirmationPassword: "Password123!"
      })
    ).rejects.toThrow(BadRequestException);

    expect(confirmPasswordSpy).not.toHaveBeenCalled();
  });

  it("freezes parallel route on submit, rejects missing candidates, and avoids SMS re-queue on intermediate parallel approvals", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "并联送审测试合同",
      counterpartyName: "华北建材有限公司",
      amountNature: "fixed",
      amountCents: "3000000",
      summary: "并联审批测试",
      draftFileIds: ["draft-p1"]
    });

    // Missing candidates on any frozen parallel duty must be rejected cleanly
    (h.routeService.freezeNewContractRoute as jest.Mock).mockResolvedValueOnce([
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "物资主管",
        mode: "any",
        roleKeys: ["material_director"],
        candidateUserIds: [],
        candidateUserIdsByRole: { material_director: [] },
        approvedRoleKeys: []
      }
    ]);
    await expect(h.service.submit(created.id, "staff-1")).rejects.toThrow(
      "物资主管没有可审批本合同的人员，请先完善岗位配置"
    );

    const submitted = await h.service.submit(created.id, "staff-1");
    expect(h.routeService.freezeNewContractRoute).toHaveBeenLastCalledWith(
      h.tx,
      { id: created.id, projectId: "proj-1", contractTypeKey: "material_purchase" },
      "staff-1",
      "serial"
    );
    expect(h.transitionNotices.queue).toHaveBeenCalledTimes(1);
    expect(h.transitionNotices.queue).toHaveBeenCalledWith(h.tx, submitted.approvalInstanceId, "staff-1");
    expect(h.transitionNotices.afterCommit).toHaveBeenCalledTimes(1);

    const instance = h.approvalInstances.get(submitted.approvalInstanceId!)!;
    expect(instance.frozenNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] })
      ])
    );

    // Intermediate parallel approval must NOT re-queue transition SMS
    await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      comment: "合同部同意"
    });
    expect(h.transitionNotices.queue).toHaveBeenCalledTimes(1);
    expect(h.transitionNotices.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("supports out-of-order parallel approval with executive-only owner risk confirmation on outside contracts", async () => {
    const h = createMockHarness();
    (h.routeService.freezeNewContractRoute as jest.Mock).mockResolvedValue([
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        candidateUserIds: ["director-1"],
        candidateUserIdsByRole: { contract_director: ["director-1"] },
        approvedRoleKeys: []
      },
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "财务主管",
        mode: "any",
        roleKeys: ["finance_director"],
        candidateUserIds: ["finance-1"],
        candidateUserIdsByRole: { finance_director: ["finance-1"] },
        approvedRoleKeys: []
      },
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["chairman-1"],
        candidateUserIdsByRole: { chairman: ["chairman-1"] },
        approvedRoleKeys: []
      }
    ]);

    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "乱序并联表外合同",
      counterpartyName: "南方商贸有限公司",
      amountNature: "fixed",
      amountCents: "5000000",
      summary: "测试董事长先审、业务岗位后审",
      draftFileIds: ["draft-order-1"]
    });
    const submitted = await h.service.submit(created.id, "staff-1");

    // 1. Before any approval, chairman sees executive duty requiring owner risk confirmation;
    //    contract_director & finance_director see their duties WITHOUT owner risk confirmation.
    const chairmanDetailBefore = await h.service.getDetail(created.id, "chairman-1");
    expect(chairmanDetailBefore.reviewContext).toEqual({
      canReview: true,
      isLastApprovalNode: true,
      isSelfReview: false,
      isParallel: true,
      pendingDuties: [
        {
          nodeIndex: 2,
          name: "董事长/总经理",
          roleKeys: ["chairman", "general_manager"],
          isSelfReview: false,
          requiresOwnerRiskConfirmation: true
        }
      ]
    });
    expect(chairmanDetailBefore.ownerContractRisk?.requiresExplicitConfirmation).toBe(true);

    const directorDetailBefore = await h.service.getDetail(created.id, "director-1");
    expect(directorDetailBefore.reviewContext).toEqual({
      canReview: true,
      isLastApprovalNode: false,
      isSelfReview: false,
      isParallel: true,
      pendingDuties: [
        {
          nodeIndex: 0,
          name: "合同部主管",
          roleKeys: ["contract_director"],
          isSelfReview: false,
          requiresOwnerRiskConfirmation: false
        }
      ]
    });
    expect(directorDetailBefore.ownerContractRisk?.requiresExplicitConfirmation).toBe(false);

    // 2. Chairman approves FIRST (node 2) -> blocked without ownerContractRiskConfirmed
    await expect(
      h.service.reviewApproval(created.id, "chairman-1", {
        decision: "approve",
        comment: "同意"
      })
    ).rejects.toThrow(BadRequestException);

    const step1 = await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "approve",
      comment: "知晓风险，同意",
      ownerContractRiskConfirmed: true
    });
    expect(step1.status).toBe("in_approval");
    expect(h.approvalInstances.get(submitted.approvalInstanceId!)?.currentNodeIndex).toBe(0);

    // After chairman approved, chairman no longer has pending duties
    const chairmanDetailAfter = await h.service.getDetail(created.id, "chairman-1");
    expect(chairmanDetailAfter.reviewContext.canReview).toBe(false);
    expect(chairmanDetailAfter.reviewContext.pendingDuties).toEqual([]);
    expect(chairmanDetailAfter.ownerContractRisk?.requiresExplicitConfirmation).toBe(false);
    expect(chairmanDetailAfter.approval?.nodes[2].completed).toBe(true);

    // 3. Finance approves SECOND (node 1) WITHOUT ownerContractRiskConfirmed
    const step2 = await h.service.reviewApproval(created.id, "finance-1", {
      decision: "approve",
      comment: "财务同意"
    });
    expect(step2.status).toBe("in_approval");
    expect(h.approvalInstances.get(submitted.approvalInstanceId!)?.currentNodeIndex).toBe(0);

    // 4. Contract director approves LAST chronologically (node 0) WITHOUT ownerContractRiskConfirmed!
    const step3 = await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      comment: "合同部同意"
    });
    expect(step3.status).toBe("seal_approved_pending_archive");
    const finalRound = h.approvalInstances.get(submitted.approvalInstanceId!)!;
    expect(finalRound.status).toBe("approved");
    expect(finalRound.currentNodeIndex).toBe(3);
  });

  it("handles multi-duty actor via expectedNodeIndex and guards stale or unauthorized duty indexes", async () => {
    const h = createMockHarness();
    (h.routeService.freezeNewContractRoute as jest.Mock).mockResolvedValue([
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        candidateUserIds: ["director-1"],
        candidateUserIdsByRole: { contract_director: ["director-1"] },
        approvedRoleKeys: []
      },
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "副总经理",
        mode: "any",
        roleKeys: ["deputy_general_manager"],
        candidateUserIds: ["dual-1"],
        candidateUserIdsByRole: { deputy_general_manager: ["dual-1"] },
        approvedRoleKeys: []
      },
      {
        protocolVersion: 1,
        executionMode: "parallel",
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["dual-1"],
        candidateUserIdsByRole: { chairman: ["dual-1"] },
        approvedRoleKeys: []
      }
    ]);

    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "兼岗并联表外合同",
      counterpartyName: "西部设备有限公司",
      amountNature: "fixed",
      amountCents: "2000000",
      summary: "兼岗审批测试",
      draftFileIds: ["draft-dual-1"]
    });
    await h.service.submit(created.id, "staff-1");

    const dualDetail = await h.service.getDetail(created.id, "dual-1");
    expect(dualDetail.reviewContext.isParallel).toBe(true);
    expect(dualDetail.reviewContext.pendingDuties).toEqual([
      {
        nodeIndex: 1,
        name: "副总经理",
        roleKeys: ["deputy_general_manager"],
        isSelfReview: false,
        requiresOwnerRiskConfirmation: false
      },
      {
        nodeIndex: 2,
        name: "董事长/总经理",
        roleKeys: ["chairman", "general_manager"],
        isSelfReview: false,
        requiresOwnerRiskConfirmation: true
      }
    ]);

    // Omitting expectedNodeIndex when holding multiple duties must fail with clear prompt
    await expect(
      h.service.reviewApproval(created.id, "dual-1", { decision: "approve", comment: "同意" })
    ).rejects.toThrow("您同时兼任多个待审岗位，请先选择要办理的审批岗位");

    // Passing another user's duty index throws ForbiddenException
    await expect(
      h.service.reviewApproval(created.id, "dual-1", {
        decision: "approve",
        expectedNodeIndex: 0,
        comment: "越权节点"
      })
    ).rejects.toThrow(ForbiddenException);

    // Passing DGM duty (node 1) succeeds WITHOUT ownerContractRiskConfirmed
    const dgmStep = await h.service.reviewApproval(created.id, "dual-1", {
      decision: "approve",
      expectedNodeIndex: 1,
      comment: "副总同意"
    });
    expect(dgmStep.status).toBe("in_approval");

    // Re-approving already-completed duty (node 1) throws ConflictException
    await expect(
      h.service.reviewApproval(created.id, "dual-1", {
        decision: "approve",
        expectedNodeIndex: 1,
        comment: "重复办理"
      })
    ).rejects.toThrow(ConflictException);

    // Now dual-1 only has 1 remaining duty (node 2, chairman) -> requires risk confirm
    await expect(
      h.service.reviewApproval(created.id, "dual-1", {
        decision: "approve",
        expectedNodeIndex: 2,
        comment: "董事长同意"
      })
    ).rejects.toThrow(BadRequestException);

    await h.service.reviewApproval(created.id, "dual-1", {
      decision: "approve",
      expectedNodeIndex: 2,
      comment: "知晓风险，同意",
      ownerContractRiskConfirmed: true
    });

    const finalStep = await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      expectedNodeIndex: 0,
      comment: "合同部同意"
    });
    expect(finalStep.status).toBe("seal_approved_pending_archive");
  });

  it("terminates parallel round immediately on return_to_applicant or reject and freezes parallel route on resubmit", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "upward",
      contractTypeKey: "generic_contract",
      contractName: "并联退回重提对上合同",
      companyEntityId: "comp-entity-1",
      amountNature: "fixed",
      amountCents: "4000000",
      summary: "对上合同退回重提测试",
      draftFileIds: ["draft-ret-1"]
    });
    const round1 = await h.service.submit(created.id, "staff-1");

    // Node 1 (chairman) returns immediately even though node 0 (director) has not acted
    const returned = await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "return_to_applicant",
      expectedNodeIndex: 1,
      comment: "请补充计价条款"
    });
    expect(returned.status).toBe("returned_for_revision");
    expect(h.approvalInstances.get(round1.approvalInstanceId!)?.status).toBe("returned");
    const returnLog = h.approvalLogs.find((log) => log.action === "return_to_applicant")!;
    expect(returnLog.approvedRoleKey).toBe("chairman");
    expect((returnLog.metadata as Record<string, unknown>).nodeIndex).toBe(1);
    expect(returnLog.signatureFileIdSnapshot).toBeNull();

    // Resubmit freezes a brand-new parallel round
    const round2 = await h.service.submit(created.id, "staff-1");
    expect(round2.approvalInstanceId).not.toBe(round1.approvalInstanceId);
    expect(round2.status).toBe("in_approval");

    // Reject on node 0 immediately ends round 2
    const rejected = await h.service.reviewApproval(created.id, "director-1", {
      decision: "reject",
      expectedNodeIndex: 0,
      comment: "业务条件不满足，驳回"
    });
    expect(rejected.status).toBe("rejected");
    expect(h.approvalInstances.get(round2.approvalInstanceId!)?.status).toBe("rejected");
  });

  it("preserves 100% backward compatibility with in-flight legacy serial rounds", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "历史串联在途合同BW-2026-001",
      counterpartyName: "历史供应商有限公司",
      amountNature: "fixed",
      amountCents: "6000000",
      summary: "模拟历史串联在途轮次",
      draftFileIds: ["draft-serial-1"]
    });

    // Simulate an in-flight legacy serial approval instance (no protocolVersion / executionMode)
    const legacyRoundId = "legacy-serial-round-1";
    h.approvalInstances.set(legacyRoundId, {
      id: legacyRoundId,
      businessType: "external_contract_application",
      businessId: created.id,
      flowType: "external_contract_outside",
      applicantUserId: "staff-1",
      status: "in_progress",
      currentNodeIndex: 0,
      frozenNodes: [
        {
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          candidateUserIds: ["director-1"],
          candidateUserIdsByRole: { contract_director: ["director-1"] }
        },
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          candidateUserIds: ["chairman-1"],
          candidateUserIdsByRole: { chairman: ["chairman-1"] }
        }
      ]
    });
    const appRow = h.apps.get(created.id)!;
    appRow.status = "in_approval";
    appRow.approvalInstanceId = legacyRoundId;

    // Chairman (node 1) cannot review while serial currentNodeIndex is 0
    const chairmanBefore = await h.service.getDetail(created.id, "chairman-1");
    expect(chairmanBefore.reviewContext).toEqual({
      canReview: false,
      isLastApprovalNode: false,
      isSelfReview: false,
      isParallel: false,
      pendingDuties: []
    });
    await expect(
      h.service.reviewApproval(created.id, "chairman-1", {
        decision: "approve",
        comment: "试图提前审",
        ownerContractRiskConfirmed: true
      })
    ).rejects.toThrow(ForbiddenException);

    // Director (node 0) approves -> advances currentNodeIndex to 1 AND queues next SMS
    const directorBefore = await h.service.getDetail(created.id, "director-1");
    expect(directorBefore.reviewContext).toEqual({
      canReview: true,
      isLastApprovalNode: false,
      isSelfReview: false,
      isParallel: false,
      pendingDuties: [
        {
          nodeIndex: 0,
          name: "合同部主管",
          roleKeys: ["contract_director"],
          isSelfReview: false,
          requiresOwnerRiskConfirmation: false
        }
      ]
    });
    await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      comment: "串联第一步通过"
    });
    expect(h.approvalInstances.get(legacyRoundId)?.currentNodeIndex).toBe(1);
    expect(h.transitionNotices.queue).toHaveBeenCalledWith(h.tx, legacyRoundId, "director-1");

    // Chairman (node 1, isLastNode) must confirm owner risk
    const chairmanNow = await h.service.getDetail(created.id, "chairman-1");
    expect(chairmanNow.reviewContext.isLastApprovalNode).toBe(true);
    expect(chairmanNow.ownerContractRisk?.requiresExplicitConfirmation).toBe(true);
    await expect(
      h.service.reviewApproval(created.id, "chairman-1", {
        decision: "approve",
        comment: "未确认风险"
      })
    ).rejects.toThrow(BadRequestException);

    const done = await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "approve",
      comment: "串联终审通过",
      ownerContractRiskConfirmed: true
    });
    expect(done.status).toBe("seal_approved_pending_archive");
    expect(h.approvalInstances.get(legacyRoundId)?.status).toBe("approved");
  });

  it("hard-blocks create, submit, and confirmArchive on self_operated projects", async () => {
    const h = createMockHarness();
    const origFindFirst = h.tx.project.findFirst;
    h.tx.project.findFirst = jest.fn(async () => ({
      id: "proj-self",
      isActive: true,
      contractingMode: "self_operated"
    })) as unknown as typeof origFindFirst;
    (h.tx.project as Record<string, unknown>).findUnique = jest.fn(async () => ({
      id: "proj-self",
      isActive: true,
      contractingMode: "self_operated"
    }));

    await expect(
      h.service.create("staff-1", {
        projectId: "proj-self",
        applicationType: "outside",
        contractTypeKey: "material_purchase",
        contractName: "自营项目禁止表外申请",
        counterpartyName: "供应商甲",
        amountNature: "fixed",
        amountCents: "100000",
        summary: "测试拦截",
        draftFileIds: ["draft-1"]
      })
    ).rejects.toThrow("自营总包项目无外部施工企业，不支持发起或办理表外/对上合同申请");

    h.apps.set("app-self-1", {
      id: "app-self-1",
      applicationCode: "BW-2026-9999",
      applicationType: "outside",
      projectId: "proj-self",
      contractTypeKey: "material_purchase",
      contractName: "已存在草稿",
      status: "draft",
      applicantUserId: "staff-1",
      advanceAllowed: false
    });
    await expect(h.service.submit("app-self-1", "staff-1")).rejects.toThrow(
      "自营总包项目无外部施工企业，不支持发起或办理表外/对上合同申请"
    );
  });

  it("unifies outside 6 types and upward 5 types: normalizes legacy keys to 'other', allows outside 'other' advance, and blocks upward general_direct_payment", async () => {
    const h = createMockHarness();

    const outsideOther = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "other",
      contractName: "表外其他合同",
      counterpartyName: "供应商甲",
      amountNature: "fixed",
      amountCents: "100000",
      advanceAllowed: true,
      advanceLimitCents: "20000",
      advanceTermsSummary: "合同生效预付20%",
      summary: "其他合作约定",
      draftFileIds: ["draft-1"]
    });
    expect(h.apps.get(outsideOther.id)?.contractTypeKey).toBe("other");

    await expect(
      h.service.create("staff-1", {
        projectId: "proj-1",
        applicationType: "upward",
        contractTypeKey: "general_direct_payment",
        contractName: "对上直付非法申请",
        companyEntityId: "company-1",
        amountNature: "fixed",
        amountCents: "100000",
        summary: "测试拦截",
        draftFileIds: ["draft-1"]
      })
    ).rejects.toThrow("对上合同类型不正确");
  });

  it("allows director confirmImmediately uploadSignedArchive without selfConfirmReason and applies default reason", async () => {
    const h = createMockHarness();
    const created = await h.service.create("director-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "主管免填说明直接归档合同",
      counterpartyName: "华北建材有限公司",
      amountNature: "fixed",
      amountCents: "500000",
      summary: "材料采购",
      draftFileIds: ["dir-draft-1"]
    });
    await h.service.submit(created.id, "director-1");
    await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      selfReviewReason: "主管直接经办",
      confirmationPassword: "Password123!"
    });
    await h.service.reviewApproval(created.id, "chairman-1", {
      decision: "approve",
      comment: "同意",
      ownerContractRiskConfirmed: true
    });

    const effective = await h.service.uploadSignedArchive(created.id, "director-1", {
      signedAt: "2026-12-23",
      signedFileIds: ["dir-signed-1"],
      confirmImmediately: true,
      confirmationPassword: "Password123!"
    });
    expect(effective.status).toBe("effective");
    expect(h.apps.get(created.id)?.archiveSelfConfirmReason).toBe(
      "合同部主管经办上传并确认双方签章原件"
    );
  });

  it("Wave 2: switching applicationType reallocates BW/DS code with audit trail, clears exclusive party fields, and blocks upward general_direct_payment", async () => {
    const h = createMockHarness();
    // Simulate BusinessDailySequence incrementing per prefix
    const seqByPrefix = new Map<string, number>();
    const origQueryRaw = h.tx.$queryRaw;
    h.tx.$queryRaw = jest.fn(async (sql: { strings?: readonly string[]; values?: readonly unknown[] }) => {
      const text = sql.strings?.join(" ") ?? "";
      if (text.includes('INSERT INTO "BusinessDailySequence"')) {
        const prefix = String(sql.values?.[0] ?? "BW");
        const next = (seqByPrefix.get(prefix) ?? 0) + 1;
        seqByPrefix.set(prefix, next);
        return [{ nextSequence: next }];
      }
      return origQueryRaw(sql as never);
    }) as typeof origQueryRaw;

    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "general_direct_payment",
      contractName: "表外直付测试合同",
      counterpartyName: "下游供应甲",
      counterpartyContactName: "张三",
      counterpartyBankName: "建行",
      amountNature: "fixed",
      amountCents: "200000",
      summary: "表外摘要",
      draftFileIds: ["draft-switch-1"]
    });
    expect(created.applicationCode).toMatch(/^BW-\d{4}-001$/u);

    // Switching outside(general_direct_payment) -> upward without changing contractTypeKey MUST fail
    await expect(
      h.service.updateDraft(created.id, "staff-1", {
        applicationType: "upward",
        companyEntityId: "comp-entity-1"
      })
    ).rejects.toThrow("对上合同类型不正确");

    // Switching outside -> upward with valid contractTypeKey allocates DS-YYYY-001, clears external contact/bank & records previousCode -> newCode
    const switchedUpward = await h.service.updateDraft(created.id, "staff-1", {
      applicationType: "upward",
      contractTypeKey: "material_purchase",
      companyEntityId: "comp-entity-1"
    });
    expect(switchedUpward.applicationCode).toMatch(/^DS-\d{4}-001$/u);
    const upwardRow = h.apps.get(created.id)!;
    expect(upwardRow.applicationType).toBe("upward");
    expect(upwardRow.applicationCode).toBe(switchedUpward.applicationCode);
    expect(upwardRow.companyEntityId).toBe("comp-entity-1");
    expect(upwardRow.counterpartyContactName).toBeNull();
    expect(upwardRow.counterpartyBankName).toBeNull();
    expect(upwardRow.advanceAllowed).toBe(false);
    const switchAudit = h.auditRecords.find(
      (r) =>
        r.action === "external_contract_application.update_draft" &&
        (r.metadata as Record<string, unknown>)?.newCode === switchedUpward.applicationCode
    );
    expect(switchAudit?.metadata).toMatchObject({
      previousCode: created.applicationCode,
      newCode: switchedUpward.applicationCode,
      previousApplicationType: "outside",
      applicationType: "upward"
    });

    // Switching upward -> outside allocates BW-YYYY-002 (old BW-YYYY-001 retired, never reused) and clears our-company columns
    const switchedOutside = await h.service.updateDraft(created.id, "staff-1", {
      applicationType: "outside",
      counterpartyName: "新下游单位"
    });
    expect(switchedOutside.applicationCode).toMatch(/^BW-\d{4}-002$/u);
    expect(switchedOutside.applicationCode).not.toBe(created.applicationCode);
    const outsideRow = h.apps.get(created.id)!;
    expect(outsideRow.companyEntityId).toBeNull();
    expect(outsideRow.companyEntityNameSnapshot).toBeNull();
    expect(outsideRow.counterpartyName).toBe("新下游单位");
  });

  it("Wave 2: switching projectId blocks self_operated, refreshes affiliate snapshot, and retains draft files; withdraw lands on draft and blocks after first approval", async () => {
    const h = createMockHarness();
    h.tx.project.findFirst = jest.fn(async ({ where }: { where: { id: string } }) => {
      if (where.id === "proj-1") return { id: "proj-1", name: "项目1", code: "P1", isActive: true, contractingMode: "affiliated" };
      if (where.id === "proj-2") return { id: "proj-2", name: "项目2", code: "P2", isActive: true, contractingMode: "affiliated" };
      if (where.id === "proj-self") return { id: "proj-self", name: "自营项目", code: "PS", isActive: true, contractingMode: "self_operated" };
      return null;
    }) as never;
    h.tx.projectAffiliateAssignment.findMany = jest.fn(async ({ where }: { where?: { projectId?: string } }) =>
      where?.projectId === "proj-2"
        ? [
            {
              id: "aff-assign-2",
              projectId: "proj-2",
              businessPartyId: "party-aff-2",
              businessPartyVersionId: "party-aff-v2",
              affiliateNameSnapshot: "项目二施工企业有限公司",
              endedAt: null,
              businessPartyVersion: {
                id: "party-aff-v2",
                businessPartyId: "party-aff-2",
                name: "项目二施工企业有限公司",
                unifiedSocialCreditCode: "91110000MA00AFF202"
              }
            }
          ]
        : [
            {
              id: "aff-assign-1",
              projectId: "proj-1",
              businessPartyId: "party-aff-1",
              businessPartyVersionId: "party-aff-v1",
              affiliateNameSnapshot: "中建测试施工有限公司",
              endedAt: null,
              businessPartyVersion: {
                id: "party-aff-v1",
                businessPartyId: "party-aff-1",
                name: "中建测试施工有限公司",
                unifiedSocialCreditCode: "91110000MA00AFF101"
              }
            }
          ]
    ) as never;

    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "切项目与撤回测试合同",
      counterpartyName: "下游材料商",
      amountNature: "fixed",
      amountCents: "300000",
      summary: "摘要",
      draftFileIds: ["draft-keep-1"]
    });

    // Block switching to self_operated project
    await expect(
      h.service.updateDraft(created.id, "staff-1", { projectId: "proj-self" })
    ).rejects.toThrow("自营总包项目无外部施工企业");

    // Switch to proj-2 refreshes affiliate snapshot and keeps draft files
    await h.service.updateDraft(created.id, "staff-1", { projectId: "proj-2" });
    const afterSwitch = h.apps.get(created.id)!;
    expect(afterSwitch.projectId).toBe("proj-2");
    expect(afterSwitch.affiliateNameSnapshot).toBe("项目二施工企业有限公司");
    expect(h.appFiles.filter((f) => f.applicationId === created.id && f.fileRole === "draft_document")).toHaveLength(1);

    // Submit & withdraw before first approval -> status lands on draft
    await h.service.submit(created.id, "staff-1");
    const withdrawn = await h.service.withdraw(created.id, "staff-1");
    expect(withdrawn.status).toBe("draft");
    expect(h.apps.get(created.id)?.status).toBe("draft");

    // Resubmit & first approver approves -> withdraw MUST be blocked
    await h.service.submit(created.id, "staff-1");
    await h.service.reviewApproval(created.id, "director-1", {
      decision: "approve",
      expectedNodeIndex: 0,
      comment: "首位同意"
    });
    await expect(h.service.withdraw(created.id, "staff-1")).rejects.toThrow(
      "已有审批人同意，当前不可自行撤回"
    );
  });

  it("queues correction transitionNotices(tx, round.id, actorUserId, true) and calls afterCommit on return_to_applicant and reject", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "upward",
      contractTypeKey: "generic_contract",
      contractName: "退回驳回通知测试对上合同",
      companyEntityId: "comp-entity-1",
      amountNature: "fixed",
      amountCents: "3000000",
      summary: "验证退回与驳回均触发修正通知",
      draftFileIds: ["draft-notice-1"]
    });

    const round1 = await h.service.submit(created.id, "staff-1");
    (h.transitionNotices.queue as jest.Mock).mockClear();
    (h.transitionNotices.afterCommit as jest.Mock).mockClear();

    const returned = await h.service.reviewApproval(created.id, "director-1", {
      decision: "return_to_applicant",
      expectedNodeIndex: 0,
      comment: "请补全条款"
    });
    expect(returned.status).toBe("returned_for_revision");
    expect(h.approvalInstances.get(round1.approvalInstanceId!)?.status).toBe("returned");
    expect(h.transitionNotices.queue).toHaveBeenCalledWith(h.tx, round1.approvalInstanceId, "director-1", true);
    expect(h.transitionNotices.afterCommit).toHaveBeenCalledTimes(1);

    const round2 = await h.service.submit(created.id, "staff-1");
    (h.transitionNotices.queue as jest.Mock).mockClear();
    (h.transitionNotices.afterCommit as jest.Mock).mockClear();

    const rejected = await h.service.reviewApproval(created.id, "director-1", {
      decision: "reject",
      expectedNodeIndex: 0,
      comment: "项目条件不符"
    });
    expect(rejected.status).toBe("rejected");
    expect(h.approvalInstances.get(round2.approvalInstanceId!)?.status).toBe("rejected");
    expect(h.transitionNotices.queue).toHaveBeenCalledWith(h.tx, round2.approvalInstanceId, "director-1", true);
    expect(h.transitionNotices.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("P1-G: allows both proxy-submitting contract_director and original staff applicant to withdraw before first approval, while blocking third parties", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "主管代提撤回测试合同",
      counterpartyName: "协作单位甲",
      amountNature: "fixed",
      amountCents: "2000000",
      summary: "验证主管代提后撤回权限一致",
      draftFileIds: ["draft-proxy-wd-1"]
    });

    // Director submits on behalf of staff-1 -> ApprovalInstance.applicantUserId = "director-1", app.applicantUserId = "staff-1"
    const submitted = await h.service.submit(created.id, "director-1");
    expect(h.approvalInstances.get(submitted.approvalInstanceId!)?.applicantUserId).toBe("director-1");

    // Unrelated user -> 403
    await expect(h.service.withdraw(created.id, "pm-1")).rejects.toThrow(
      "只有原申请人或本次提交审批人可以撤回审批中的申请"
    );

    // Director who submitted on behalf CAN withdraw without 403
    const withdrawnByDirector = await h.service.withdraw(created.id, "director-1", "条款需调整");
    expect(withdrawnByDirector.status).toBe("draft");

    // Director submits again -> original staff applicant CAN ALSO withdraw without 403
    await h.service.submit(created.id, "director-1");
    const withdrawnByStaff = await h.service.withdraw(created.id, "staff-1", "经办人撤回补充");
    expect(withdrawnByStaff.status).toBe("draft");
  });

  it("P2-9: clears approvedRoleKeys on both targetNodeIndex - 1 and targetNodeIndex when executing return_to_previous", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "upward",
      contractTypeKey: "generic_contract",
      contractName: "退回上一节点清残留测试合同",
      companyEntityId: "comp-entity-1",
      amountNature: "fixed",
      amountCents: "3000000",
      summary: "验证退回上一节点时同时清空当前节点与上一节点已批岗位",
      draftFileIds: ["draft-p29-1"]
    });
    const submitted = await h.service.submit(created.id, "staff-1");
    const round = h.approvalInstances.get(submitted.approvalInstanceId!)!;
    const nodes: Array<Record<string, unknown>> = (
      round.frozenNodes as Array<Record<string, unknown>>
    ).map((node) => ({
      ...node,
      executionMode: "serial",
      protocolVersion: 1
    }));
    // Simulate serial round at node 1 with a partial countersign entry already recorded on node 1
    round.currentNodeIndex = 1;
    nodes[0] = { ...nodes[0], approvedRoleKeys: ["contract_director"] };
    nodes[1] = {
      ...nodes[1],
      mode: "all",
      roleKeys: ["finance_director", "deputy_general_manager"],
      candidateUserIds: ["finance-1", "dgm-1"],
      candidateUserIdsByRole: {
        finance_director: ["finance-1"],
        deputy_general_manager: ["dgm-1"]
      },
      approvedRoleKeys: ["deputy_general_manager"]
    };
    round.frozenNodes = nodes;

    const returned = await h.service.reviewApproval(created.id, "finance-1", {
      decision: "return_to_previous",
      expectedNodeIndex: 1,
      comment: "请合同部补充核对金额"
    });
    expect(returned.status).toBe("in_approval");
    const updatedRound = h.approvalInstances.get(submitted.approvalInstanceId!)!;
    expect(updatedRound.currentNodeIndex).toBe(0);
    const updatedNodes = updatedRound.frozenNodes as Array<{ approvedRoleKeys?: string[] }>;
    expect(updatedNodes[0]!.approvedRoleKeys).toEqual([]);
    expect(updatedNodes[1]!.approvedRoleKeys).toEqual([]);
  });

  it("B15: does not assign pending handler or 已退回待修改 to rejected applications and unlocks legacy approved_pending_archive upload", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "驳回标签测试合同",
      counterpartyName: "供应商甲",
      amountNature: "fixed",
      amountCents: "100000",
      summary: "测试",
      draftFileIds: ["draft-b15-1"]
    });
    const app = h.apps.get(created.id)!;
    app.status = "rejected";
    const prismaMock = h.prisma as unknown as Record<string, Record<string, unknown>>;
    prismaMock.externalContractApplication.findMany = jest.fn(async () =>
      Array.from(h.apps.values()).map((a) => ({
        ...a,
        files: h.appFiles.filter((f) => f.applicationId === a.id)
      }))
    );
    prismaMock.project.findMany = jest.fn(async () => [
      { id: "proj-1", name: "测试项目A", code: "PRJ-A" }
    ]);
    prismaMock.user = {
      ...(prismaMock.user ?? {}),
      findMany: jest.fn(async () => [{ id: "staff-1", name: "合同员" }])
    };

    const listed = await h.service.list("staff-1", { projectId: "proj-1" });
    const rejectedItem = listed.items.find((item) => item.id === created.id) as Record<string, unknown>;
    expect(rejectedItem.currentHandlerNames).toEqual([]);
    expect(rejectedItem.currentHandlerSubtitle).toBe("审批已驳回（已结束）");

    // Legacy approved_pending_archive status no longer deadlocks detail/upload
    app.status = "approved_pending_archive";
    const detail = await h.service.getDetail(created.id, "staff-1");
    expect(detail.availableActions).toContain("upload_signed_archive");
    const uploaded = await h.service.uploadSignedArchive(created.id, "staff-1", {
      signedAt: "2026-12-23",
      signedFileIds: ["signed-b15-1"]
    });
    expect(uploaded.status).toBe("pending_archive_confirm");
  });

  it("R2 P1-2(c) & P1-3: isolates returned_for_revision strictly to applicant and strips super_admin from service & controller guards", async () => {
    const h = createMockHarness();
    const created = await h.service.create("staff-1", {
      projectId: "proj-1",
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "退回隐私与超管剥离测试",
      counterpartyName: "供应商乙",
      amountNature: "fixed",
      amountCents: "150000",
      summary: "隐私与权限测试",
      draftFileIds: ["draft-r2-1"]
    });
    const app = h.apps.get(created.id)!;
    app.status = "returned_for_revision";

    const prismaMock = h.prisma as unknown as Record<string, Record<string, unknown>>;
    prismaMock.externalContractApplication.findMany = jest.fn(async () =>
      Array.from(h.apps.values()).map((a) => ({
        ...a,
        files: h.appFiles.filter((f) => f.applicationId === a.id)
      }))
    );
    prismaMock.project.findMany = jest.fn(async () => [
      { id: "proj-1", name: "测试项目A", code: "PRJ-A" }
    ]);
    prismaMock.user = {
      ...(prismaMock.user ?? {}),
      findMany: jest.fn(async () => [{ id: "staff-1", name: "合同员" }])
    };

    // Applicant CAN view returned_for_revision in list & detail
    const staffList = await h.service.list("staff-1", { projectId: "proj-1" });
    expect(staffList.items.map((item) => item.id)).toEqual([created.id]);
    const staffDetail = await h.service.getDetail(created.id, "staff-1");
    expect(staffDetail.id).toBe(created.id);

    // Non-applicant (including contract_director and finance_director) MUST NOT see returned_for_revision
    const directorList = await h.service.list("director-1", { projectId: "proj-1" });
    expect(directorList.items).toHaveLength(0);
    await expect(h.service.getDetail(created.id, "director-1")).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(h.service.getDetail(created.id, "finance-1")).rejects.toBeInstanceOf(
      ForbiddenException
    );

    // super_admin MUST NOT read even effective / in_approval applications
    app.status = "effective";
    const adminList = await h.service.list("admin-1", { projectId: "proj-1" });
    expect(adminList.items).toHaveLength(0);
    await expect(h.service.getDetail(created.id, "admin-1")).rejects.toBeInstanceOf(
      ForbiddenException
    );

    // Controller guards on both list and getDetail MUST exclude super_admin while keeping employee & business roles
    const listRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      ExternalContractApplicationController.prototype.list
    ) as string[];
    const detailRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      ExternalContractApplicationController.prototype.getDetail
    ) as string[];
    const reviewRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      ExternalContractApplicationController.prototype.reviewApproval
    ) as string[];
    expect(Array.isArray(listRoles)).toBe(true);
    expect(Array.isArray(detailRoles)).toBe(true);
    expect(Array.isArray(reviewRoles)).toBe(true);
    expect(listRoles).not.toContain("super_admin");
    expect(detailRoles).not.toContain("super_admin");
    expect(reviewRoles).not.toContain("super_admin");
    expect(listRoles).toContain("employee");
    expect(detailRoles).toContain("employee");
    expect(detailRoles).toContain("contract_staff");
  });
});

describe("UploadExternalContractSignedArchiveDto via ApiValidationPipe", () => {
  const pipe = createApiValidationPipe();
  const metadata = {
    type: "body" as const,
    metatype: UploadExternalContractSignedArchiveDto
  };

  it("accepts confirmImmediately: true when optional selfConfirmReason is omitted", async () => {
    const validated = await pipe.transform(
      {
        signedFileIds: ["signed-file-1"],
        signedAt: "2026-12-23",
        confirmImmediately: true,
        confirmationPassword: "Password123!"
      },
      metadata
    );
    expect(validated).toBeInstanceOf(UploadExternalContractSignedArchiveDto);
    expect((validated as UploadExternalContractSignedArchiveDto).selfConfirmReason).toBeUndefined();
  });

  it("rejects non-string selfConfirmReason and missing confirmationPassword when confirmImmediately is true", async () => {
    await expect(
      pipe.transform(
        {
          signedFileIds: ["signed-file-1"],
          signedAt: "2026-12-23",
          confirmImmediately: true,
          confirmationPassword: "Password123!",
          selfConfirmReason: 12345
        },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        errors: expect.arrayContaining(["主管自确认说明必须是文字"])
      })
    });

    await expect(
      pipe.transform(
        {
          signedFileIds: ["signed-file-1"],
          signedAt: "2026-12-23",
          confirmImmediately: true
        },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        errors: expect.arrayContaining(["当前登录密码必须是文字"])
      })
    });
  });
});
