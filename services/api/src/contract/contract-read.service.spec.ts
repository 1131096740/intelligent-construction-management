import * as upwardOperating from "./contract-generated-upward-operating";
import { Test } from "@nestjs/testing";
import { Prisma } from "@prisma/client";
import { ContractController } from "./contract.controller";
import { ContractService } from "./contract.service";
import { ContractWorkbenchService } from "../contract-workbench/contract-workbench.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import * as ExcelJS from "exceljs";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_SUMMARY_VIEW_ROLE_KEYS,
  DUAL_SCOPE_ROLE_KEYS,
  ROLE_KEYS
} from "@jiangkong/shared-domain";
import { ContractReadService } from "./contract-read.service";

describe("ContractReadService", () => {
  it("履约确认的登记人与被委托人计入合同读参与人，非参与者保持受限", async () => {
    const captured: { sql?: string; values?: unknown[] } = {};
    const prisma = {
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        captured.sql = query.sql;
        captured.values = query.values;
        return [{ contractId: "contract-1" }];
      })
    };
    const service = new ContractReadService(prisma as never, {} as never, { canRead: jest.fn() } as never, {} as never) as unknown as {
      contractParticipantIds(
        contracts: Array<{ id: string; projectId: string; ownerUserId?: string | null }>,
        versions: Array<{ id: string; contractId: string; status: string }>,
        roles: ReadonlyMap<string, readonly string[]>,
        actorId?: string,
        readClient?: unknown
      ): Promise<Set<string>>;
    };
    const result = await service.contractParticipantIds(
      [{ id: "contract-1", projectId: "project-1", ownerUserId: "owner" }],
      [{ id: "version-1", contractId: "contract-1", status: "in_approval" }],
      new Map([["project-1", ["employee"]]]),
      "delegate-1",
      prisma as never
    );
    expect([...result]).toEqual(["contract-1"]);
    expect(captured.sql).toContain('"ContractWorkCompletion"');
    expect(captured.sql).toContain("contract_work_completion");
    expect(captured.values).toContain("delegate-1");
  });

  it("excludes pending new drafts from formal options while retaining a real effective version beside a pending change", async () => {
    const prisma = {
      contract: { findMany: jest.fn().mockResolvedValue([
        { id: "pending", name: "未提交", code: null, temporaryCode: "草稿", contractTypeKey: "other", source: "system" },
        { id: "effective", name: "有效原合同", code: "HT-真实编号", temporaryCode: null, contractTypeKey: "material_purchase", source: "system" }
      ]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([
        { id: "pending-v1", contractId: "pending", versionNo: 1, status: "draft", signingSubjectType: "draft_unconfirmed", amountCents: 0n },
        { id: "effective-v2", contractId: "effective", versionNo: 2, status: "draft", signingSubjectType: "draft_unconfirmed", amountCents: 0n },
        { id: "effective-v1", contractId: "effective", versionNo: 1, status: "effective", signingSubjectType: "our_company", amountCents: 12345n }
      ]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ContractReadService(prisma as never);
    const options = await service.listCreateOptions("project-1");
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({ contractId: "effective", contractVersionId: "effective-v1", amountCents: "12345", paymentSubjectType: "our_company" });
  });

  it("negotiates v2 draft list/detail HTTP amounts and never presents the draft's placeholder as financial capacity", async () => {
    const now = new Date("2026-11-05T02:00:00.000Z");
    const contract = { id: "contract-1", projectId: "project-1", ownerUserId: "owner-1", contractTypeKey: "material_purchase", code: null, temporaryCode: "草稿一", name: "精确金额草稿", counterparty: "合成单位", updatedAt: now };
    const draft = { id: "version-2", contractId: contract.id, versionNo: 1, changeType: "original", status: "draft", numericProtocolVersion: 2, amountYuan: null as Prisma.Decimal | null, amountCents: 0n, updatedAt: now, firstSubmittedAt: null, draftRevision: 4 };
    const versions: Record<string, unknown>[] = [draft];
    const prisma = {
      contract: { findFirst: jest.fn().mockResolvedValue(contract), findMany: jest.fn().mockResolvedValue([contract]) },
      contractVersion: { findMany: jest.fn().mockImplementation(async () => versions) },
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "合成项目" }), findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "合成项目" }]) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "terms-1", status: "draft", versionNo: 1 }), findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) }, settlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) }, paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }, approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) }
    };
    let actingUserId = "owner-1";
    let actorRoleScopes = { globalRoleKeys: ["contract_director", "finance_staff"], projectRoleKeys: [] as string[] };
    const visibility = {
      visibleProjectIds: async () => ["project-1"],
      effectiveRoleKeys: async () => ["contract_director", "finance_staff"],
      effectiveRoleScopes: async () => actorRoleScopes,
      effectiveRoleKeysByProject: async () => new Map([["project-1", ["contract_director", "finance_staff"]]])
    };
    const service = new ContractReadService(prisma as never, visibility as never);
    const module = await Test.createTestingModule({ controllers: [ContractController], providers: [
      { provide: ContractReadService, useValue: service }, { provide: ContractService, useValue: {} },
      { provide: ContractWorkbenchService, useValue: {} }, { provide: ProjectVisibilityService, useValue: visibility }
    ] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: actingUserId }; next(); });
    try {
      await app.listen(0, "127.0.0.1"); const root = await app.getUrl();
      const paths = ["/contracts", "/contracts/lifecycle-ledger?view=my_drafts", "/contracts/workbench?view=my_drafts"];
      for (const path of paths) { const result = await fetch(`${root}${path}`); expect({ path, status: result.status, body: result.status === 200 ? await result.json() : undefined }).toMatchObject({ path, status: 409 }); }
      expect((await fetch(`${root}/contracts/contract-1`)).status).toBe(409);
      for (const amount of [null, "0.0000", "1.5340"]) {
        draft.amountYuan = amount === null ? null : new Prisma.Decimal(amount);
        const headers = { "x-contract-numeric-protocol": "2" };
        for (const path of paths) {
          const result = await fetch(`${root}${path}`, { headers }); expect(result.status).toBe(200);
          expect((await result.json()).rows[0].amount).toBe(amount === null ? "待确定" : `¥${amount}`);
        }
        const response = await fetch(`${root}/contracts/contract-1`, { headers });
        expect(response.status).toBe(200);
        const detail = await response.json();
        expect(detail.baseInfo).toContainEqual({ label: "合同金额", value: amount === null ? "待确定" : `¥${amount}` });
        expect(detail.settlementPayment.summary).toEqual([]);
        expect(detail.settlementPayment.calculationNote).toMatch(/草稿.*尚未生效.*工作台/u);
      }
      draft.versionNo = 2; draft.changeType = "change";
      versions.push({ ...draft, id: "effective-1", versionNo: 1, status: "effective", numericProtocolVersion: 1, amountYuan: null, amountCents: 12345n });
      expect((await fetch(`${root}/contracts/contract-1?versionId=version-2`)).status).toBe(409);
      const draftDetail = await (await fetch(`${root}/contracts/contract-1?versionId=version-2`, { headers: { "x-contract-numeric-protocol": "2" } })).json();
      expect(draftDetail.contractVersionId).toBe("version-2"); expect(draftDetail.settlementPayment.summary).toEqual([]);
      for (const suffix of ["", "?versionId=effective-1"]) {
        const response = await fetch(`${root}/contracts/contract-1${suffix}`); expect(response.status).toBe(200);
        const detail = await response.json(); expect(detail.contractVersionId).toBe("effective-1");
        expect(detail.baseInfo).toContainEqual({ label: "合同金额", value: "¥123.45" });
        expect(detail.settlementPayment.summary).toContainEqual(expect.objectContaining({ label: "最新合同剩余额度", value: "¥123.45" }));
      }
      const fingerprint = "a".repeat(64);
      versions[0] = { ...draft, status: "in_approval", firstSubmittedAt: now,
        documentContentRevision: 2, documentContentFingerprint: fingerprint };
      const submissionSnapshot = { submissionProtocolVersion: 2, contractVersionId: draft.id,
        applicantUserId: "owner-1", draftRevision: draft.draftRevision, documentContentRevision: 2,
        documentContentFingerprint: fingerprint };
      prisma.approvalInstance.findFirst.mockResolvedValue({
        id: "current-round", businessType: "contract_version", businessId: draft.id,
        status: "in_progress", flowType: "contract.approve", applicantUserId: "owner-1",
        frozenNodes: [{ name: "合同部主管", mode: "any", roleKeys: ["contract_director"],
          roleScopesByRole: { contract_director: "global" },
          protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [], submissionSnapshot },
        { name: "物资部主管", mode: "any", roleKeys: ["material_director"],
          roleScopesByRole: { material_director: "global" },
          protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] }]
      });
      const currentDetail = async () => {
        const response = await fetch(`${root}/contracts/contract-1?versionId=version-2`,
          { headers: { "x-contract-numeric-protocol": "2" } });
        const payload = await response.json();
        expect({ status: response.status, ...(response.ok ? {} : { payload }) }).toEqual({ status: 200 });
        return payload;
      };
      const downloadAction = { key: "download_approval_form", enabled: true };
      expect((await currentDetail()).availableActions).toContainEqual(expect.objectContaining(downloadAction));
      submissionSnapshot.documentContentRevision++;
      expect((await currentDetail()).availableActions).not.toContainEqual(expect.objectContaining(downloadAction));
      submissionSnapshot.documentContentRevision--;
      actingUserId = "materials-1";
      actorRoleScopes = { globalRoleKeys: [], projectRoleKeys: ["material_director"] };
      expect((await currentDetail()).availableActions).not.toContainEqual(expect.objectContaining(downloadAction));
      actorRoleScopes.projectRoleKeys.push("contract_staff");
      expect((await currentDetail()).availableActions).toContainEqual(expect.objectContaining(downloadAction));
      actorRoleScopes = { globalRoleKeys: ["material_director"], projectRoleKeys: [] };
      expect((await currentDetail()).availableActions).toContainEqual(expect.objectContaining(downloadAction));
    } finally { await app.close(); }
  });

  it.each([
    ["approved_pending_seal", "pending_approval"],
    ["in_seal", "in_seal"],
    ["seal_approved_pending_archive", "completed"],
    ["pending_archive_confirm", "completed"]
  ])("publishes material-change capability only for exact %s/%s coordinates", (
    status,
    sealTaskStatus
  ) => {
    const service = new ContractReadService({} as never) as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalReviewAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: [],
        context: Record<string, unknown>
      ): Array<{ key: string; enabled: boolean; requiresComment?: boolean }>;
    };
    const context = {
      actorUserId: "handler-1",
      ownerUserId: "handler-1",
      governed: true,
      sealTask: { id: "seal-1", status: sealTaskStatus, handlerUserId: "handler-1" },
      activeFinal: null,
      approvalFormAvailable: false,
      approvalParticipant: false,
      canUploadGovernedFinal: false,
      canSelfConfirmGovernedFinal: false,
      canReportSigningMaterialChange: true,
      genericDraftActionsAllowed: false
    };
    const actions = service.contractActions(
      status,
      ["contract_staff"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      [],
      context
    );

    expect(actions).toContainEqual(expect.objectContaining({
      key: "report_signing_material_change",
      enabled: true,
      requiresComment: true
    }));
    expect(service.contractActions(
      status,
      ["contract_staff"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      [],
      {
        ...context,
        sealTask: { ...context.sealTask, status: "cancelled" }
      }
    )).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "report_signing_material_change", enabled: true })
    ]));
  });

  it.each([
    ["frozen handler", "handler-1", true, true],
    ["active global director", "director-1", true, true],
    ["project-only director", "project-director-1", false, true],
    ["inactive global director", "inactive-director-1", true, false]
  ])("matches material-change write permission for %s", async (
    _label,
    actorUserId,
    hasGlobalAssignment,
    isActive
  ) => {
    const prisma = {
      position: { findUnique: jest.fn().mockResolvedValue({ id: "position-director" }) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive }) },
      userPosition: {
        findFirst: jest.fn().mockResolvedValue(
          hasGlobalAssignment ? { id: "global-director-assignment" } : null
        )
      }
    };
    const service = new ContractReadService(prisma as never) as unknown as {
      canReportSigningMaterialChange(
        actorUserId: string | undefined,
        sealTask: { handlerUserId: string } | null
      ): Promise<boolean>;
    };

    await expect(service.canReportSigningMaterialChange(
      actorUserId,
      { handlerUserId: "handler-1" }
    )).resolves.toBe(actorUserId === "handler-1" || (hasGlobalAssignment && isActive));

    if (actorUserId !== "handler-1" && isActive) {
      expect(prisma.userPosition.findFirst).toHaveBeenCalledWith({
        where: {
          userId: actorUserId,
          projectId: null,
          positionId: "position-director"
        },
        select: { id: true }
      });
    } else if (!isActive) {
      expect(prisma.userPosition.findFirst).not.toHaveBeenCalled();
    }
  });

  it("exposes separate governed final-file confirmation and correction actions", () => {
    const service = new ContractReadService({} as never);
    const actions = (service as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalReviewAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: [],
        context: Record<string, unknown>
      ): Array<{ key: string; enabled: boolean; requiresPassword: boolean }>;
    }).contractActions(
      "pending_archive_confirm",
      ["contract_director"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      [],
      {
        actorUserId: "director-1",
        ownerUserId: "handler-1",
        governed: true,
        sealTask: { handlerUserId: "handler-1" },
        activeFinal: { uploadedByUserId: "handler-1" },
        approvalFormAvailable: true,
        approvalParticipant: false,
        canUploadGovernedFinal: false,
        canConfirmGovernedFinal: true,
        canSelfConfirmGovernedFinal: false
      }
    );

    expect(actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "return_final_contract", enabled: true }),
      expect.objectContaining({
        key: "confirm_final_contract",
        enabled: true,
        requiresPassword: false
      })
    ]));
  });

  it("exposes same-person final confirmation only when the server grants the director-handler exception", () => {
    const service = new ContractReadService({} as never) as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalReviewAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: [],
        context: Record<string, unknown>
      ): Array<{ key: string; enabled: boolean }>;
    };
    const context = {
      actorUserId: "director-handler-1",
      ownerUserId: "director-handler-1",
      governed: true,
      sealTask: { handlerUserId: "director-handler-1" },
      activeFinal: { uploadedByUserId: "director-handler-1" },
      approvalFormAvailable: false,
      approvalParticipant: false,
      canUploadGovernedFinal: true,
      canConfirmGovernedFinal: true,
      canSelfConfirmGovernedFinal: false
    };

    const action = (canSelfConfirmGovernedFinal: boolean) => service.contractActions(
      "pending_archive_confirm",
      ["contract_director"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      [],
      { ...context, canSelfConfirmGovernedFinal }
    ).find((item) => item.key === "confirm_final_contract");

    expect(action(false)).toMatchObject({ enabled: false });
    expect(action(true)).toMatchObject({ enabled: true });
  });

  it("does not expose governed final correction or confirmation to a project-only contract director", () => {
    const service = new ContractReadService({} as never) as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalReviewAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: [],
        context: Record<string, unknown>
      ): Array<{ key: string; enabled: boolean }>;
    };
    const actions = service.contractActions(
      "pending_archive_confirm",
      ["contract_director"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      [],
      {
        actorUserId: "project-director-handler-1",
        ownerUserId: "project-director-handler-1",
        governed: true,
        sealTask: { handlerUserId: "project-director-handler-1" },
        activeFinal: { uploadedByUserId: "project-director-handler-1" },
        approvalFormAvailable: false,
        approvalParticipant: false,
        canUploadGovernedFinal: false,
        canConfirmGovernedFinal: false,
        canSelfConfirmGovernedFinal: false
      }
    );

    expect(actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "return_final_contract", enabled: false }),
      expect.objectContaining({ key: "confirm_final_contract", enabled: false })
    ]));
  });

  it.each([
    ["active global director handler", "director-handler-1", { id: "director-position" }, { id: "director-role" }, null, { isActive: true }, true, true, true],
    ["active contract staff handler", "staff-handler-1", { id: "director-position" }, null, { id: "staff-membership" }, { isActive: true }, true, false, false],
    ["project-scoped director handler", "director-handler-1", { id: "director-position" }, null, null, { isActive: true }, false, false, false],
    ["inactive handler", "director-handler-1", { id: "director-position" }, { id: "director-role" }, { id: "staff-membership" }, { isActive: false }, false, false, false]
  ])("derives governed final access from current employment for %s", async (
    _label,
    actorUserId,
    position,
    globalAssignment,
    member,
    actor,
    canUpload,
    canConfirm,
    canSelfConfirm
  ) => {
    const prisma = {
      position: { findUnique: jest.fn().mockResolvedValue(position) },
      userPosition: { findFirst: jest.fn().mockResolvedValue(globalAssignment) },
      projectMember: { findFirst: jest.fn().mockResolvedValue(member) },
      user: { findUnique: jest.fn().mockResolvedValue(actor) }
    };
    const service = new ContractReadService(prisma as never) as unknown as {
      governedFinalAccess(
        actorUserId: string | undefined,
        projectId: string,
        sealTask: { handlerUserId: string } | null,
        activeFinal: { uploadedByUserId: string } | null
      ): Promise<{ canUpload: boolean; canConfirm: boolean; canSelfConfirm: boolean }>;
    };

    await expect(service.governedFinalAccess(
      actorUserId,
      "project-1",
      { handlerUserId: actorUserId },
      { uploadedByUserId: actorUserId }
    )).resolves.toEqual({ canUpload, canConfirm, canSelfConfirm });
  });

  it("updates governed final capabilities when the same handler transfers from a project role to the global director role", async () => {
    const globalDirectorAssignments = new Set<string>();
    const prisma = {
      position: { findUnique: jest.fn().mockResolvedValue({ id: "director-position" }) },
      userPosition: {
        findFirst: jest.fn().mockImplementation(({ where }: { where: { userId: string } }) =>
          Promise.resolve(globalDirectorAssignments.has(where.userId) ? { id: "global-director-role" } : null))
      },
      projectMember: { findFirst: jest.fn().mockResolvedValue(null) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
    };
    const service = new ContractReadService(prisma as never) as unknown as {
      governedFinalAccess(
        actorUserId: string | undefined,
        projectId: string,
        sealTask: { handlerUserId: string } | null,
        activeFinal: { uploadedByUserId: string } | null
      ): Promise<{ canUpload: boolean; canConfirm: boolean; canSelfConfirm: boolean }>;
    };
    const access = () => service.governedFinalAccess(
      "director-handler-1",
      "project-1",
      { handlerUserId: "director-handler-1" },
      { uploadedByUserId: "director-handler-1" }
    );

    await expect(access()).resolves.toEqual({
      canUpload: false,
      canConfirm: false,
      canSelfConfirm: false
    });

    globalDirectorAssignments.add("director-handler-1");

    await expect(access()).resolves.toEqual({
      canUpload: true,
      canConfirm: true,
      canSelfConfirm: true
    });
  });

  it("does not expose a final upload or self-confirmation exception to a non-handler", async () => {
    const prisma = {
      position: { findUnique: jest.fn() },
      userPosition: { findFirst: jest.fn() },
      projectMember: { findFirst: jest.fn() },
      user: { findUnique: jest.fn() }
    };
    const service = new ContractReadService(prisma as never) as unknown as {
      governedFinalAccess(
        actorUserId: string | undefined,
        projectId: string,
        sealTask: { handlerUserId: string } | null,
        activeFinal: { uploadedByUserId: string } | null
      ): Promise<{ canUpload: boolean; canConfirm: boolean; canSelfConfirm: boolean }>;
    };

    await expect(service.governedFinalAccess(
      "contract-staff-2",
      "project-1",
      { handlerUserId: "director-handler-1" },
      { uploadedByUserId: "director-handler-1" }
    )).resolves.toEqual({ canUpload: false, canConfirm: false, canSelfConfirm: false });
    expect(prisma.position.findUnique).not.toHaveBeenCalled();
  });

  it("does not expose PDF archive generation before a governed contract is effective", () => {
    const service = new ContractReadService({} as never) as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalReviewAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: [],
        context: Record<string, unknown>
      ): Array<{ key: string }>;
    };
    const approvalAccess = { canAct: false, canReview: false, requiresSelfReviewConfirmation: false };
    const governedContext = {
      actorUserId: "handler-1",
      ownerUserId: "handler-1",
      contractTypeKey: "material_purchase",
      governed: true,
      sealTask: { handlerUserId: "handler-1" },
      activeFinal: null,
      approvalFormAvailable: false,
      approvalParticipant: false,
      canUploadGovernedFinal: false
    };

    expect(service.contractActions("in_seal", ["contract_staff"], approvalAccess, [], governedContext))
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ key: "generate_pdf_archive" })]));
    expect(service.contractActions("effective", ["contract_staff"], approvalAccess, [], governedContext))
      .toEqual(expect.arrayContaining([expect.objectContaining({ key: "generate_pdf_archive" })]));
    expect(service.contractActions("in_seal", ["contract_staff"], approvalAccess, [], {
      ...governedContext,
      governed: false
    })).toEqual(expect.arrayContaining([expect.objectContaining({ key: "generate_pdf_archive" })]));
  });
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-07-08T00:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("does not expose internal status values in contract detail labels", () => {
    const service = new ContractReadService({} as never) as unknown as {
      statusView(status: string): { label: string };
      takeoverStatusLabel(status: string): string;
      termsStatusLabel(status: string): string;
      settlementApprovalStatusLabel(status: string): string;
      contractArchiveFileStatusLabel(archiveFile: {
        status: string;
        confirmedAt: Date | null;
      }): string;
      settlementArchiveFileStatusLabel(archiveFile: {
        status: string;
        confirmedAt: Date | null;
      }): string;
      paymentApprovalStatusLabel(status: string): string;
    };

    expect(service.statusView("internal_contract_status").label).toBe("合同状态未读取");
    expect(service.takeoverStatusLabel("internal_takeover_status")).toBe("接管状态未读取");
    expect(service.termsStatusLabel("internal_terms_status")).toBe("付款条款状态未读取");
    expect(service.settlementApprovalStatusLabel("internal_settlement_status")).toBe(
      "结算审批状态未读取"
    );
    expect(
      service.contractArchiveFileStatusLabel({
        status: "internal_archive_status",
        confirmedAt: null
      })
    ).toBe("合同归档状态待核对");
    expect(
      service.settlementArchiveFileStatusLabel({
        status: "internal_archive_status",
        confirmedAt: null
      })
    ).toBe("结算归档状态待核对");
    expect(service.paymentApprovalStatusLabel("internal_payment_status")).toBe(
      "付款审批状态未读取"
    );
  });

  it("fails closed when the current-version takeover marker and exact relation drift", () => {
    const service = new ContractReadService({} as never) as unknown as {
      contractTakeoverLedgerProjection(
        contract: { id: string; projectId: string; source?: string | null },
        version: { id: string; contractId: string; changeType?: string | null },
        takeover: {
          id: string;
          contractVersionId: string;
          contractId: string;
          projectId: string;
          takeoverStatus: string;
        } | undefined,
        canReadTakeover: boolean
      ): Record<string, unknown>;
    };
    const contract = { id: "contract-1", projectId: "project-1", source: "system" };
    const version = {
      id: "version-1",
      contractId: "contract-1",
      changeType: "original"
    };
    const takeover = {
      id: "takeover-1",
      contractVersionId: "version-1",
      contractId: "contract-1",
      projectId: "project-1",
      takeoverStatus: "draft"
    };

    expect(service.contractTakeoverLedgerProjection(
      contract,
      version,
      takeover,
      true
    )).toEqual(expect.objectContaining({
      historicalTakeoverFlow: true,
      takeoverRelationMismatch: true,
      takeoverReadable: true,
      currentNode: "接管关联异常",
      pendingOwner: "历史接管工作台",
      nextAction: "检查接管关联",
      workbenchEditable: false,
      copyAvailable: false
    }));
    expect(service.contractTakeoverLedgerProjection(
      contract,
      version,
      takeover,
      true
    )).not.toHaveProperty("takeoverId");
    expect(service.contractTakeoverLedgerProjection(
      contract,
      version,
      takeover,
      true
    )).not.toHaveProperty("takeoverStatus");
    expect(service.contractTakeoverLedgerProjection(
      contract,
      { ...version, changeType: "historical_takeover" },
      undefined,
      true
    )).toEqual(expect.objectContaining({
      historicalTakeoverFlow: true,
      takeoverRelationMismatch: true,
      takeoverReadable: true,
      currentNode: "接管关联异常",
      nextAction: "检查接管关联",
      workbenchEditable: false
    }));

    const protectedProjection = service.contractTakeoverLedgerProjection(
      contract,
      version,
      takeover,
      false
    );
    expect(protectedProjection).toEqual(expect.objectContaining({
      historicalTakeoverFlow: true,
      currentNode: "历史合同接管",
      pendingOwner: "专用工作台",
      nextAction: "查看详情",
      takeoverReadable: false,
      workbenchEditable: false,
      copyAvailable: false
    }));
    expect(protectedProjection).not.toHaveProperty("takeoverId");
    expect(protectedProjection).not.toHaveProperty("takeoverStatus");
    expect(protectedProjection).not.toHaveProperty("takeoverRelationMismatch");

    expect(service.contractTakeoverLedgerProjection(
      contract,
      { ...version, changeType: "historical_takeover" },
      takeover,
      true
    )).toEqual(expect.objectContaining({
      historicalTakeoverFlow: true,
      takeoverRelationMismatch: false,
      currentNode: "接管准备",
      nextAction: "继续接管",
      copyAvailable: false
    }));
    expect(service.contractTakeoverLedgerProjection(
      contract,
      { ...version, changeType: "historical_takeover" },
      { ...takeover, takeoverStatus: "abandoned" },
      true
    )).toEqual(expect.objectContaining({
      historicalTakeoverFlow: true,
      currentNode: "已放弃",
      copyAvailable: false
    }));
    expect(service.contractTakeoverLedgerProjection(
      contract,
      version,
      { ...takeover, takeoverStatus: "abandoned" },
      true
    )).toEqual(expect.objectContaining({
      historicalTakeoverFlow: true,
      takeoverRelationMismatch: true,
      copyAvailable: false
    }));

    for (const driftedTakeover of [
      { ...takeover, contractId: "contract-other" },
      { ...takeover, projectId: "project-other" },
      { ...takeover, contractVersionId: "version-other" }
    ]) {
      const projection = service.contractTakeoverLedgerProjection(
        contract,
        { ...version, changeType: "historical_takeover" },
        driftedTakeover,
        true
      );
      expect(projection).toEqual(expect.objectContaining({
        historicalTakeoverFlow: true,
        takeoverRelationMismatch: true,
        currentNode: "接管关联异常",
        nextAction: "检查接管关联",
        workbenchEditable: false,
        copyAvailable: false
      }));
      expect(projection).not.toHaveProperty("takeoverId");
      expect(projection).not.toHaveProperty("takeoverStatus");
    }

    expect(service.contractTakeoverLedgerProjection(
      { ...contract, source: "historical_takeover" },
      { ...version, id: "version-change", changeType: "change" },
      undefined,
      true
    )).toEqual(expect.objectContaining({ historicalTakeoverFlow: false }));
  });

  it("exports only the visible contract ledger rows and records the export audit", async () => {
    jest.useRealTimers();
    const prisma = {};
    const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
    const service = new ContractReadService(
      prisma as never,
      undefined,
      audit as never
    );
    jest.spyOn(service, "listRecent").mockResolvedValue({
      rows: [
        {
          id: "HT-2026-009",
          contractId: "contract-9",
          contractNo: "HT-2026-009",
          name: "幕墙分包合同",
          project: "总部综合楼",
          counterparty: "幕墙分包单位",
          typePricing: "未明确类型 · 固定总价",
          amount: "¥986,500.00",
          version: "v2",
          status: "effective",
          currentNode: "可发起结算",
          nodeTone: "success",
          ownerDepartment: "合同部",
          pendingOwner: "合同部",
          stalledFor: "1 天",
          returnReason: "-",
          nextAction: "可发起结算",
          updatedAt: "2026/7/8 08:00:00",
          paymentTermsVersion: "v2"
        }
      ],
      summary: {
        total: 1,
        inApproval: 0,
        pendingSeal: 0,
        pendingArchive: 0,
        effective: 1
      }
    });

    const result = await service.exportLedger(["project-1"], "finance-user");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);

    expect(service.listRecent).toHaveBeenCalledWith(undefined, ["project-1"], {
      unbounded: true,
      actorUserId: "finance-user"
    });
    expect(result.fileName).toMatch(/^合同台账-\d{8}\.xlsx$/);
    expect(workbook.getWorksheet("合同台账")?.getRow(2).getCell(1).value).toBe(
      "HT-2026-009"
    );
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        actorUserId: "finance-user",
        action: "contract.ledger.export",
        businessType: "contract_ledger"
      })
    );
  });

  it("fails closed when the contract ledger export audit service is unavailable", async () => {
    jest.useRealTimers();
    const service = new ContractReadService({} as never);
    jest.spyOn(service, "listRecent").mockResolvedValue({
      rows: [],
      summary: {
        total: 0,
        inApproval: 0,
        pendingSeal: 0,
        pendingArchive: 0,
        effective: 0
      }
    });

    await expect(service.exportLedger(["project-1"], "finance-user")).rejects.toThrow(
      "合同台账导出审计服务暂不可用"
    );
  });

  it("does not expose contract PDF generation to read-only ledger users", () => {
    const service = new ContractReadService({} as never) as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalReviewAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: []
      ): Array<{ key: string; enabled: boolean }>;
    };

    const actions = service.contractActions(
      "effective",
      ["finance_staff"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      []
    );

    expect(actions.find((action) => action.key === "generate_pdf_archive")?.enabled).toBe(false);
  });

  it("builds contract ledger rows and summary from persisted contracts", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-2026-009",
            temporaryCode: null,
            name: "幕墙分包合同",
            counterparty: "幕墙分包单位",
            updatedAt: new Date("2026-06-30T10:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-2",
            contractId: "contract-1",
            versionNo: 2,
            status: "effective",
            amountCents: 98650000n
          }
        ])
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "terms-version-2",
            contractId: "contract-1",
            versionNo: 2
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "project-1",
            name: "总部综合楼"
          }
        ])
      }
    };
    const service = new ContractReadService(prisma as never, undefined, undefined, {
      getContractPendingWorkItems: jest.fn().mockResolvedValue([
        { businessType: "contract_version", businessId: "c4-v1" }
      ])
    } as never);

    const ledger = await service.listRecent(50);

    expect(prisma.contract.findMany).toHaveBeenCalledWith({
      take: 50,
      orderBy: { createdAt: "desc" }
    });
    expect(ledger.rows[0]).toMatchObject({
      id: "HT-2026-009",
      contractNo: "HT-2026-009",
      name: "幕墙分包合同",
      project: "总部综合楼",
      amount: "¥986,500.00",
      version: "v2",
      currentNode: "可发起结算",
      ownerDepartment: "系统归档",
      pendingOwner: "系统归档",
      stalledFor: "7天",
      returnReason: "-",
      nextAction: "可发起结算",
      paymentTermsVersion: "v2"
    });
    expect(ledger.summary).toEqual({
      total: 1,
      inApproval: 0,
      pendingSeal: 0,
      pendingArchive: 0,
      effective: 1
    });
  });

  it("filters contract ledger by visible projects", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn()
      },
      paymentTermsVersion: {
        findMany: jest.fn()
      },
      project: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ContractReadService(prisma as never);

    await service.listRecent(20, ["project-1"]);

    expect(prisma.contract.findMany).toHaveBeenCalledWith({
      where: { projectId: { in: ["project-1"] } },
      take: 20,
      orderBy: { createdAt: "desc" }
    });
  });

  it("keeps historical takeover drafts out of ordinary status semantics in the legacy ledger", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-historical",
          projectId: "project-1",
          source: "historical_takeover",
          code: "CHYB-机械-2026-006",
          temporaryCode: null,
          name: "历史机械合同",
          counterparty: "历史供应商",
          updatedAt: new Date("2026-08-01T00:00:00.000Z")
        }])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "version-historical",
          contractId: "contract-historical",
          versionNo: 1,
          changeType: "historical_takeover",
          status: "draft",
          amountCents: 18_000_000n
        }])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([{
          id: "takeover-1",
          contractVersionId: "version-historical",
          contractId: "contract-historical",
          projectId: "project-1",
          takeoverStatus: "draft"
        }])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }])
      }
    };
    const service = new ContractReadService(prisma as never);

    const result = await service.listRecent(50, ["project-1"]);

    expect(prisma.contractTakeover.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: { in: ["version-historical"] } },
      select: {
        id: true,
        contractVersionId: true,
        contractId: true,
        projectId: true,
        takeoverStatus: true
      }
    });
    expect(result.rows[0]).toMatchObject({
      historicalTakeoverFlow: true,
      currentNode: "历史合同接管",
      nextAction: "查看详情",
      takeoverReadable: false,
      workbenchEditable: false
    });
    expect(result.rows[0]).not.toHaveProperty("takeoverId");
    expect(result.rows[0]).not.toHaveProperty("takeoverStatus");
  });

  it("keeps retained abandoned versions while excluding deleting versions", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", projectId: "project-1", updatedAt: new Date(), name: "保留", counterparty: "乙方", code: "HT-1", temporaryCode: null },
          { id: "contract-2", projectId: "project-1", updatedAt: new Date(), name: "删除", counterparty: "乙方", code: null, temporaryCode: "草稿-2" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-abandoned",
            contractId: "contract-1",
            versionNo: 2,
            status: "abandoned",
            firstSubmittedAt: new Date(),
            abandonedAt: new Date(),
            abandonedByUserId: "owner-1",
            abandonReason: "不再继续",
            amountCents: 100n
          },
          { id: "version-effective", contractId: "contract-1", versionNo: 1, status: "effective", amountCents: 100n }
        ])
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "terms-1", contractId: "contract-1", contractVersionId: "version-effective", versionNo: 1 }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }]) }
    };
    const service = new ContractReadService(prisma as never);

    const result = await service.listRecent(50);

    expect(prisma.contractVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contractId: { in: ["contract-1", "contract-2"] }, status: { not: "deleting" } },
        orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
        select: expect.not.objectContaining({
          templateSnapshot: true,
          clauseSnapshot: true,
          readinessSnapshot: true
        })
      })
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ contractNo: "HT-1", version: "v1" });
  });

  it("omits another handler's private draft and falls back to the readable formal version", async () => {
    const now = new Date("2026-08-05T01:00:00.000Z");
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-with-formal-version",
            projectId: "project-1",
            code: "HT-READABLE-001",
            temporaryCode: null,
            name: "已有生效版本",
            counterparty: "乙方一",
            ownerUserId: "owner-1",
            voidedAt: null,
            updatedAt: now
          },
          {
            id: "contract-private-draft-only",
            projectId: "project-1",
            code: null,
            temporaryCode: "CG-PRIVATE-001",
            name: "他人私有草稿",
            counterparty: "乙方二",
            ownerUserId: "owner-2",
            voidedAt: null,
            updatedAt: now
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-private-v2",
            contractId: "contract-with-formal-version",
            versionNo: 2,
            status: "draft",
            changeType: "original",
            firstSubmittedAt: null,
            amountCents: 200n,
            updatedAt: now
          },
          {
            id: "version-effective-v1",
            contractId: "contract-with-formal-version",
            versionNo: 1,
            status: "effective",
            changeType: "original",
            firstSubmittedAt: null,
            amountCents: 100n,
            updatedAt: now
          },
          {
            id: "version-private-only",
            contractId: "contract-private-draft-only",
            versionNo: 1,
            status: "draft",
            changeType: "original",
            firstSubmittedAt: null,
            amountCents: 300n,
            updatedAt: now
          }
        ])
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "terms-effective-v1",
            contractId: "contract-with-formal-version",
            contractVersionId: "version-effective-v1",
            versionNo: 1
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }])
      }
    };
    const projectVisibility = {
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
        new Map([["project-1", ["project_manager"]]])
      )
    };
    const service = new ContractReadService(
      prisma as never,
      projectVisibility as never
    );

    const result = await service.listRecent(
      50,
      ["project-1"],
      { actorUserId: "reader-1" } as never
    );

    expect(result.rows).toEqual([
      expect.objectContaining({
        contractId: "contract-with-formal-version",
        contractVersionId: "version-effective-v1",
        version: "v1"
      })
    ]);
    expect(projectVisibility.effectiveRoleKeysByProject).toHaveBeenCalledWith(
      "reader-1",
      ["project-1"]
    );
  });

  it("lists business contract options for settlement and payment creation", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-historical",
            projectId: "project-1",
            contractTypeKey: "material_purchase",
            source: "historical_takeover",
            code: "HT-LS-001",
            temporaryCode: null,
            name: "历史材料合同",
            counterparty: "历史供应商",
            voidedAt: null,
            updatedAt: new Date("2026-07-03T08:00:00.000Z")
          },
          {
            id: "contract-draft",
            projectId: "project-1",
            contractTypeKey: "material_purchase",
            source: "system",
            code: "HT-DRAFT-001",
            temporaryCode: null,
            name: "未生效合同",
            counterparty: "分包单位",
            voidedAt: null,
            updatedAt: new Date("2026-07-03T09:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-historical",
            contractId: "contract-historical",
            versionNo: 1,
            status: "effective",
            amountCents: 100000000n
          },
          {
            id: "version-draft",
            contractId: "contract-draft",
            versionNo: 1,
            status: "draft",
            amountCents: 200000000n
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "contract-historical",
            takeoverLevel: "B",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-07-03T10:00:00.000Z"),
            balanceSourceSummary: "财务台账"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-effective",
            projectId: "project-1",
            contractId: "contract-historical",
            code: "JS-001",
            periodLabel: "2026-06",
            status: "effective",
            amountCents: 30000000n,
            payableAmountCents: 24000000n,
            paidAmountCents: 0n,
            createdAt: new Date("2026-07-03T11:00:00.000Z")
          },
          {
            id: "settlement-paid",
            projectId: "project-1",
            contractId: "contract-historical",
            code: "JS-000",
            periodLabel: "2026-05",
            status: "paid",
            amountCents: 20000000n,
            payableAmountCents: 16000000n,
            paidAmountCents: 16000000n,
            createdAt: new Date("2026-07-02T11:00:00.000Z")
          }
        ])
      }
    };
    const service = new ContractReadService(prisma as never);

    const options = await service.listCreateOptions("project-1");

    expect(prisma.contract.findMany).toHaveBeenCalledWith({
      where: { projectId: "project-1", voidedAt: null },
      orderBy: [{ code: "asc" }, { temporaryCode: "asc" }, { updatedAt: "desc" }]
    });
    expect(options[0]).toMatchObject({
      contractId: "contract-historical",
      contractVersionId: "version-historical",
      contractNo: "HT-LS-001",
      contractName: "历史材料合同",
      counterparty: "历史供应商",
      amountCents: "100000000",
      versionLabel: "合同 v1",
      contractStatusLabel: "已生效",
      source: "historical_takeover",
      sourceLabel: "历史接管 · 财务台账",
      takeoverLevel: "B",
      takeoverStatusLabel: "已接管",
      canCreateSettlement: true,
      settlementUnavailableReason: null,
      canCreatePayment: true,
      paymentUnavailableReason: null
    });
    expect(options[0].historicalBalanceConfirmedAt).toBe("2026-07-03T10:00:00.000Z");
    expect(options[0].settlements).toEqual([
      {
        settlementId: "settlement-effective",
        settlementNo: "JS-001",
        periodLabel: "2026-06",
        amountCents: "30000000",
        payableAmountCents: "24000000",
        paidAmountCents: "0",
        status: "effective",
        statusLabel: "审批通过",
        canCreatePayment: true,
        unavailableReason: null
      },
      {
        settlementId: "settlement-paid",
        settlementNo: "JS-000",
        periodLabel: "2026-05",
        amountCents: "20000000",
        payableAmountCents: "16000000",
        paidAmountCents: "16000000",
        status: "paid",
        statusLabel: "审批通过",
        canCreatePayment: false,
        unavailableReason: "结算未生效或已付款完成"
      }
    ]);
    expect(options[1]).toMatchObject({
      contractId: "contract-draft",
      contractVersionId: null,
      contractStatusLabel: "草拟中",
      canCreateSettlement: false,
      settlementUnavailableReason: "合同尚未生效，不能发起结算",
      canCreatePayment: false,
      paymentUnavailableReason: "合同状态为草拟中，不能发起付款"
    });
  });

  it("blocks payment option for historical contracts before balance confirmation", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-historical",
            projectId: "project-1",
            contractTypeKey: "material_purchase",
            source: "historical_takeover",
            code: "HT-LS-002",
            temporaryCode: null,
            name: "待确认历史合同",
            counterparty: "历史供应商",
            voidedAt: null,
            updatedAt: new Date("2026-07-03T08:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-historical",
            contractId: "contract-historical",
            versionNo: 1,
            status: "effective",
            amountCents: 100000000n
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "contract-historical",
            takeoverLevel: "C",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: null,
            balanceSourceSummary: null
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ContractReadService(prisma as never);

    const [option] = await service.listCreateOptions("project-1");

    expect(option.canCreateSettlement).toBe(true);
    expect(option.canCreatePayment).toBe(false);
    expect(option.paymentUnavailableReason).toBe("历史余额尚未确认，不能发起付款");
  });

  it("blocks settlement but preserves contract payment eligibility for a generic contract", async () => {
    const prisma = {
      contract: { findMany: jest.fn().mockResolvedValue([{
        id: "contract-generic",
        projectId: "project-1",
        source: "system",
        code: "HT-TY-001",
        temporaryCode: null,
        name: "通用服务合同",
        counterparty: "服务单位",
        contractTypeKey: "generic_contract",
        voidedAt: null,
        updatedAt: new Date("2026-07-18")
      }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([{
        id: "version-generic",
        contractId: "contract-generic",
        versionNo: 1,
        status: "effective",
        amountCents: 100_000n
      }]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ContractReadService(prisma as never);

    const [option] = await service.listCreateOptions("project-1");
    expect(option).toMatchObject({
      canCreateSettlement: false,
      settlementUnavailableReason: "直接付款合同按合同约定申请付款，不办理结算",
      canCreatePayment: true,
      paymentUnavailableReason: null
    });
    expect((service as unknown as {
      settlementBlockMessage(status: string, type: string): string;
    }).settlementBlockMessage("effective", "generic_contract")).toBe(
      "直接付款合同按合同约定申请付款，不办理结算"
    );
    const actions = (service as unknown as {
      contractActions(
        status: string,
        roleKeys: string[],
        approvalAccess: { canAct: boolean; canReview: boolean; requiresSelfReviewConfirmation: boolean },
        archiveFiles: unknown[],
        context: Record<string, unknown>
      ): Array<{ key: string }>;
    }).contractActions(
      "effective",
      ["contract_staff"],
      { canAct: false, canReview: false, requiresSelfReviewConfirmation: false },
      [],
      {
        ownerUserId: "contract-staff-1",
        contractTypeKey: "generic_contract",
        governed: false,
        sealTask: null,
        activeFinal: null,
        approvalFormAvailable: false,
        approvalParticipant: false,
        canUploadGovernedFinal: false
      }
    );
    expect(actions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "create_settlement" })
    ]));
  });

  it("displays temporaryCode when contract has no formal code and tolerates empty payment stages", async () => {
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-draft-1",
          projectId: "project-1",
          ownerUserId: "contract-owner-1",
          code: null,
          temporaryCode: "草稿-20260625-12345678",
          name: "",
          counterparty: ""
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-version-draft-1",
          versionNo: 1,
          status: "draft",
          amountCents: 0n
        }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-draft-1",
          versionNo: 1,
          status: "draft"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "old-approved",
          status: "approved",
          applicantUserId: "contract-owner-1"
        }),
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ContractReadService(prisma as never);

    const detail = await service.getDetail(
      "contract-draft-1",
      undefined,
      "contract-owner-1"
    );

    expect(detail.id).toBe("草稿-20260625-12345678");
    expect(detail.title).toBe("草稿-20260625-12345678 · ");
    expect(detail.paymentTermStages).toEqual([]);
    expect(detail.baseInfo).toContainEqual({ label: "合同金额", value: "¥0.00" });
    expect(detail.availableActions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "download_approval_form", enabled: true })
    ]));
    expect(prisma.approvalInstance.findFirst).toHaveBeenCalledWith({
      where: {
        businessType: "contract_version",
        businessId: "contract-version-draft-1"
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
    });
  });

  it("selects the readable effective version when a newer private draft belongs to another handler", async () => {
    const now = new Date("2026-08-05T02:00:00.000Z");
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-READABLE-001",
          temporaryCode: null,
          name: "可读生效合同",
          counterparty: "乙方",
          ownerUserId: "owner-1",
          contractTypeKey: "subcontract",
          updatedAt: now
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "项目一" })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-private-v2",
            contractId: "contract-1",
            versionNo: 2,
            status: "draft",
            changeType: "original",
            firstSubmittedAt: null,
            amountCents: 200n,
            draftRevision: 2,
            updatedAt: now,
            contractGovernanceVersion: null
          },
          {
            id: "version-effective-v1",
            contractId: "contract-1",
            versionNo: 1,
            status: "effective",
            changeType: "original",
            firstSubmittedAt: null,
            amountCents: 100n,
            draftRevision: 1,
            updatedAt: now,
            contractGovernanceVersion: null
          }
        ])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockImplementation(async ({
          where
        }: { where: { contractVersionId: string } }) => ({
          id: `terms-${where.contractVersionId}`,
          versionNo: where.contractVersionId === "version-effective-v1" ? 1 : 2,
          status: where.contractVersionId === "version-effective-v1" ? "effective" : "draft"
        }))
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractAuthorization: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["project_manager"])
    };
    const service = new ContractReadService(
      prisma as never,
      projectVisibility as never
    );

    const detail = await service.getDetail(
      "HT-READABLE-001",
      ["project-1"],
      "reader-1"
    );

    expect(detail.contractVersionId).toBe("version-effective-v1");
    expect(detail.meta).toContainEqual({ label: "当前版本", value: "合同 v1" });
    expect(prisma.paymentTermsVersion.findFirst).toHaveBeenCalledWith({
      where: { contractVersionId: "version-effective-v1" },
      orderBy: { versionNo: "desc" }
    });
  });

  it("returns a permissioned ended application history with no edit capability", async () => {
    const now = new Date("2026-08-08T10:00:00.000Z");
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-ended",
          projectId: "project-1",
          code: "HT-ENDED-001",
          temporaryCode: null,
          name: "最终驳回合同",
          counterparty: "乙方",
          ownerUserId: "owner-1",
          contractTypeKey: "subcontract",
          updatedAt: now
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "项目一" }) },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "version-ended",
          contractId: "contract-ended",
          versionNo: 1,
          status: "approval_rejected",
          changeType: "original",
          firstSubmittedAt: now,
          endedAt: now,
          amountCents: 100n,
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          draftRevision: 2,
          updatedAt: now,
          contractGovernanceVersion: null
        }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-ended", versionNo: 1, status: "draft" })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractAuthorization: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const fullService = new ContractReadService(prisma as never, {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"])
    } as never);

    const detail = await fullService.getDetail(
      "HT-ENDED-001",
      ["project-1"],
      "director-1",
      "version-ended"
    );

    expect(detail).toMatchObject({
      contractVersionId: "version-ended",
      contractLifecycleStage: "ended_retained",
      historyReadOnly: true,
      availableActions: [],
      availableActionKeys: []
    });
    expect(detail.approvalTimeline).toEqual(expect.any(Array));

    const summaryService = new ContractReadService(prisma as never, {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["employee"])
    } as never);
    await expect(
      summaryService.getDetail("HT-ENDED-001", ["project-1"], "employee-1", "version-ended")
    ).rejects.toThrow("未找到合同");
  });

  function contractDetailDatabaseFixture() {
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "幕墙分包单位"
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "contract-1" }])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockImplementation(async (
          args?: { where?: { signingSubjectType?: string } }
        ) =>
          args?.where?.signingSubjectType === "our_company"
            ? [{
                contractId: "contract-1",
                amountCents: 98650000n,
                signingSubjectType: "our_company"
              }]
            : [
                {
                  id: "contract-version-2",
                  contractId: "contract-1",
                  versionNo: 2,
                  status: "effective",
                  changeType: "change",
                  baseVersionId: "contract-version-1",
                  supersedesVersionId: "contract-version-1",
                  changeReason: "历史增项",
                  changeDirection: "increase",
                  changeAmountCents: 8650000n,
                  amountCents: 98650000n,
                  amountLimitType: "capped",
                  originalBaseAmountCents: 90000000n,
                  cumulativeIncreaseCents: 8650000n,
                  cumulativeDecreaseCents: 0n,
                  pricingNature: "fixed_total",
                  draftRevision: 5,
                  documentContentRevision: 2,
                  documentContentFingerprint: "d".repeat(64),
                  contractGovernanceVersion: 1,
                  invoiceType: "vat_special",
                  defaultTaxRatePercent: { toString: () => "13" }
                },
                {
                  id: "contract-version-1",
                  contractId: "contract-1",
                  versionNo: 1,
                  status: "superseded",
                  changeType: "original",
                  baseVersionId: null,
                  supersedesVersionId: null,
                  changeReason: null,
                  changeDirection: null,
                  changeAmountCents: null,
                  amountCents: 90000000n,
                  amountLimitType: "capped",
                  originalBaseAmountCents: null,
                  cumulativeIncreaseCents: 0n,
                  cumulativeDecreaseCents: 0n
                }
              ]
        )
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 90000000n }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-2",
          versionNo: 2,
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            name: "进度款",
            basis: "current_settlement",
            ratioBps: 8500,
            dueDays: 20,
            triggerEvent: "结算归档确认生效"
          }
        ])
      },
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "archive-file-pending",
            fileId: "file-pending-contract",
            status: "pending_confirm",
            uploadedByUserId: "contract-staff-1",
            confirmedByUserId: null,
            createdAt: new Date("2026-07-02T08:00:00.000Z"),
            confirmedAt: null
          },
          {
            id: "archive-file-1",
            fileId: "file-signed-contract",
            status: "confirmed",
            uploadedByUserId: "contract-staff-1",
            confirmedByUserId: "contract-director-1",
            createdAt: new Date("2026-07-01T08:00:00.000Z"),
            confirmedAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-signed-contract",
            originalName: "幕墙分包合同-盖章版.pdf",
            mimeType: "application/pdf",
            sizeBytes: 128000
          },
          {
            id: "file-pending-contract",
            originalName: "幕墙分包合同-待确认盖章版.pdf",
            mimeType: "application/pdf",
            sizeBytes: 129000
          },
          {
            id: "approval-original-file",
            originalName: "幕墙分包合同-审批原件.pdf"
          }
        ])
      },
      contractSealTask: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      contractFormalFile: {
        findMany: jest.fn().mockImplementation(({ where }) => Promise.resolve(
          typeof where.contractVersionId === "string"
            ? [{
                id: "approval-original-1",
                contractVersionId: "contract-version-2",
                purpose: "approval_original",
                fileId: "approval-original-file",
                pageCount: 3,
                sourceRevision: 4,
                status: "active",
                uploadedByUserId: "contract-staff-1",
                confirmedByUserId: null,
                confirmedAt: null,
                declarationSnapshot: {
                  documentContentRevision: 2,
                  documentContentFingerprint: "d".repeat(64)
                }
              }]
            : []
        ))
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-staff-1", name: "王合同员" },
          { id: "contract-director-1", name: "李合同主管" }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            code: "JS-2026-031",
            periodLabel: "2026年6月",
            status: "effective",
            amountCents: 30000000n,
            payableAmountCents: 30000000n,
            updatedAt: new Date("2026-06-30T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    return prisma;
  }

  it("只向在读取事务中仍有项目权限的用户展示对上内部依据", async () => {
    const db = contractDetailDatabaseFixture();
    const [existingVersion] = await db.contractVersion.findMany();
    const contract = await db.contract.findFirst();
    const version = { ...existingVersion, numericProtocolVersion: 2, signingSubjectType: "upward",
      versionNo: 1, changeType: "original", baseVersionId: null, supersedesVersionId: null };
    db.contractVersion.findMany.mockResolvedValue([version]);
    const archive = { id: "archive" };
    const tx = { contract: { findUnique: jest.fn().mockResolvedValue(contract) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue(version) },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(archive) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) } };
    Object.assign(db, { $transaction: async (operation: (client: typeof tx) => unknown) => operation(tx) });
    const scopes = { globalRoleKeys: [], projectRoleKeys: ["finance_staff"] };
    const visibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue(scopes),
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue(scopes),
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["project-1"])
    };
    const proof = jest.spyOn(upwardOperating, "readQualifiedGeneratedUpwardReference").mockResolvedValue({
      company: { name: "冻结我方公司" }, enterprise: { name: "冻结施工企业" }
    } as never);
    try {
      const service = new ContractReadService(db as never, visibility as never);
      const detail = () => service.getDetail("HT-2026-009", ["project-1"], "reader", undefined, "2");
      expect((await detail()).baseInfo).toContainEqual({ label: "对上内部依据", value: "我方公司：冻结我方公司；施工企业：冻结施工企业" });
      expect(proof).toHaveBeenCalledWith(tx, contract, version, archive);
      visibility.effectiveRoleScopesInTransaction.mockResolvedValueOnce({ globalRoleKeys: [], projectRoleKeys: ["employee"] });
      expect((await detail()).baseInfo.map(row => row.label)).not.toContain("对上内部依据");
      visibility.visibleProjectIdsInTransaction.mockResolvedValueOnce([]);
      expect((await detail()).baseInfo.map(row => row.label)).not.toContain("对上内部依据");
      expect(proof).toHaveBeenCalledTimes(1);
    } finally { proof.mockRestore(); }
  });

  it.each(["employee"])("无实际参与的普通员工%s不能读取合同敏感详情", async role => {
    const db = contractDetailDatabaseFixture();
    const scopeDb = {userPosition:{findMany:async({where}:{where:{projectId:unknown}})=>where.projectId===null?[]:[{projectId:"project-1",positionId:"role"}]},position:{findMany:async()=>[{id:"role",key:role}]},projectMember:{findMany:async()=>[]}};
    const service = new ContractReadService(db as never,new ProjectVisibilityService(scopeDb as never));
    await expect(service.getDetail("HT-2026-009",["project-1"],"reader")).rejects.toThrow("未找到合同");
  });

  it.each(["material_director","material_staff","budget_staff","engineering_tech","engineering_foreman"])("台账可见业务岗位%s可只读查看合同详情（200 OK，无审批写动作）", async role => {
    const db = contractDetailDatabaseFixture();
    const scopeDb = {userPosition:{findMany:async({where}:{where:{projectId:unknown}})=>where.projectId===null?[]:[{projectId:"project-1",positionId:"role"}]},position:{findMany:async()=>[{id:"role",key:role}]},projectMember:{findMany:async()=>[]}};
    const service = new ContractReadService(db as never,new ProjectVisibilityService(scopeDb as never));
    const detail = await service.getDetail("HT-2026-009",["project-1"],"reader");
    expect(detail.id).toBe("HT-2026-009");
    expect(detail.availableActions.filter(action=>action.enabled&&["review_approval","approve","submit_approval"].includes(action.key))).toEqual([]);
  });

  it("真实创建提交或签批参与事实保留本人合同敏感读取",async()=>{
    const db=contractDetailDatabaseFixture();
    Object.assign(db,{$queryRaw:async(query:{strings:readonly string[]})=>query.strings.join("").includes('SELECT DISTINCT v."contractId"')?[{contractId:"contract-1"}]:[]});
    const scopes={userPosition:{findMany:async({where}:{where:{projectId:unknown}})=>where.projectId===null?[]:[{projectId:"project-1",positionId:"employee"}]},position:{findMany:async()=>[{id:"employee",key:"employee"}]},projectMember:{findMany:async()=>[]}};
    await expect(new ContractReadService(db as never,new ProjectVisibilityService(scopes as never)).getDetail("HT-2026-009",["project-1"],"reader")).resolves.toMatchObject({id:"HT-2026-009",settlementPayment:{summary:[],calculationNote:expect.stringContaining("不展示汇总余额")}});
  });

  it("真实全局技术管理员严格隔离合同业务详情（404）",async()=>{
    const db=contractDetailDatabaseFixture();
    const scopes={userPosition:{findMany:async({where}:{where:{projectId:unknown}})=>where.projectId===null?[{positionId:"admin",projectId:null}]:[]},position:{findMany:async()=>[{id:"admin",key:"super_admin"}]},projectMember:{findMany:async()=>[]}};
    await expect(
      new ContractReadService(db as never,new ProjectVisibilityService(scopes as never)).getDetail("HT-2026-009",["project-1"],"technical-reader")
    ).rejects.toThrow("未找到合同");
  });

  it("已冻结给当前合法受托人的待审批合同可在签批前读取原单", async()=>{
    const db=contractDetailDatabaseFixture();
    const prior=db.contractVersion.findMany.getMockImplementation()!;
    db.contractVersion.findMany.mockImplementation(async args=>(await prior(args)).map((row:{id?:string;[key:string]:unknown})=>row.id==="contract-version-2"?{...row,status:"in_approval",supersedesVersionId:null}:row.id==="contract-version-1"?{...row,status:"effective"}:row));
    Object.assign(db,{approvalInstance:{findFirst:async()=>null,findMany:async({where}:{where:{status?:string}})=>where.status==="in_progress"?[{id:"approval-current",applicantUserId:"applicant",status:"in_progress",currentNodeIndex:0,updatedAt:new Date(),frozenNodes:[{name:"合同主管",mode:"any",roleKeys:["contract_director"],originatorUserIds:["applicant"],assignments:[{kind:"delegate",fromUserId:"director",fromRoleKey:"contract_director",toUserId:"reader"}]}]}]:[]},approvalActionLog:{findMany:async()=>[]},$queryRaw:async()=>[]});
    const scopes={userPosition:{findMany:async({where}:{where:{projectId:unknown}})=>where.projectId===null?[]:[{projectId:"project-1",positionId:"employee"}]},position:{findMany:async()=>[{id:"employee",key:"employee"}]},projectMember:{findMany:async()=>[]}};
    const service=new ContractReadService(db as never,new ProjectVisibilityService(scopes as never));
    await expect(service.getDetail("HT-2026-009",["project-1"],"reader")).resolves.toMatchObject({id:"HT-2026-009"});
  });

  it("builds contract detail from persisted contract version and payment terms", async () => {
    const prisma = contractDetailDatabaseFixture();
    const service = new ContractReadService(prisma as never);

    const detail = await service.getDetail("HT-2026-009");

    expect(prisma.contract.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "HT-2026-009" }, { code: "HT-2026-009" }] }
    });
    expect(detail.id).toBe("HT-2026-009");
    expect(detail.contractVersionId).toBe("contract-version-2");
    expect(detail).toMatchObject({
      draftRevision: 5,
      documentContentRevision: 2,
      documentContentFingerprint: "d".repeat(64),
      formalFiles: [expect.objectContaining({
        formalFileId: "approval-original-1",
        sourceRevision: 4,
        documentContentRevision: 2,
        documentContentFingerprint: "d".repeat(64)
      })]
    });
    expect(detail.title).toBe("HT-2026-009 · 幕墙分包合同");
    expect(detail.baseInfo).toContainEqual({ label: "项目", value: "总部综合楼" });
    expect(detail.baseInfo).toContainEqual({ label: "合同金额", value: "¥986,500.00" });
    expect(detail.ownerContractRisk).toMatchObject({
      status: "exceeds_owner_contract",
      ownerContractAmountCents: "90000000",
      downstreamContractAmountCents: "98650000",
      excessAmountCents: "8650000",
      requiresExplicitConfirmation: false
    });
    expect(detail.baseInfo).toContainEqual({
      label: "发票类型",
      value: "增值税专用发票"
    });
    expect(detail.baseInfo).toContainEqual({ label: "合同税率", value: "13%" });
    expect(detail.changeVersions?.[0]).toMatchObject({
      approvalRoute: [],
      approvalRouteLabel: "历史路线未冻结"
    });
    expect(detail.paymentTermStages[0]).toMatchObject({
      id: "stage-progress",
      version: "v2",
      paymentTermsVersion: "v2",
      status: "已生效",
      contractVersion: "合同 v2",
      basis: "当期结算",
      ratio: "85%",
      accountPeriod: "20天",
      triggerEvent: "结算归档确认生效"
    });
    expect(detail.archiveFiles).toEqual([
      {
        archiveRecordId: "archive-file-pending",
        fileId: "file-pending-contract",
        fileName: "幕墙分包合同-待确认盖章版.pdf",
        mimeType: "application/pdf",
        sizeBytes: 129000,
        status: "pending_confirm",
        statusLabel: "待确认归档",
        uploadedByName: "王合同员",
        createdAt: "2026-07-02T08:00:00.000Z",
        confirmedByName: null,
        confirmedAt: null,
        canDownload: false,
        disabledReason: "归档确认后开放下载"
      },
      {
        archiveRecordId: "archive-file-1",
        fileId: "file-signed-contract",
        fileName: "幕墙分包合同-盖章版.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128000,
        status: "confirmed",
        statusLabel: "已归档确认",
        uploadedByName: "王合同员",
        createdAt: "2026-07-01T08:00:00.000Z",
        confirmedByName: "李合同主管",
        confirmedAt: "2026-07-01T09:00:00.000Z",
        canDownload: true,
        disabledReason: null
      }
    ]);
    expect(detail.chainLinks.map((link) => link.to)).toEqual([
      "/contracts",
      "/settlements/JS-2026-031",
      "/archives",
      "/audit"
    ]);
  });

  it("shows the frozen in-progress change route after a contract director skips self-review", async () => {
    const changeVersion = {
      id: "contract-version-2",
      contractId: "contract-1",
      versionNo: 2,
      status: "in_approval",
      changeType: "change",
      baseVersionId: "contract-version-1",
      supersedesVersionId: null,
      changeReason: "调整工程量",
      changeDirection: "increase",
      changeAmountCents: 1000000n,
      amountCents: 91000000n,
      amountLimitType: "capped",
      originalBaseAmountCents: 90000000n,
      cumulativeIncreaseCents: 1000000n,
      cumulativeDecreaseCents: 0n
    };
    const originalVersion = {
      id: "contract-version-1",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      changeType: "original",
      baseVersionId: null,
      supersedesVersionId: null,
      changeReason: null,
      changeDirection: null,
      changeAmountCents: null,
      amountCents: 90000000n,
      amountLimitType: "capped",
      originalBaseAmountCents: null,
      cumulativeIncreaseCents: 0n,
      cumulativeDecreaseCents: 0n
    };
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-2026-010",
          name: "导演发起变更",
          counterparty: "乙方公司"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "项目一" }) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([changeVersion, originalVersion]) },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-2", versionNo: 2, status: "draft" })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([{
          businessId: changeVersion.id,
          status: "in_progress",
          frozenNodes: [
            { roleKeys: ["project_manager"], candidateUserIds: ["manager-1"] },
            { roleKeys: ["finance_director"], candidateUserIds: ["finance-1"] },
            { roleKeys: ["chairman", "general_manager"], candidateUserIds: ["chairman-1"] }
          ]
        }])
      }
    };
    const service = new ContractReadService(prisma as never);

    const detail = await service.getDetail("HT-2026-010");

    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ["approved", "in_progress"] } }),
      select: { businessId: true, frozenNodes: true, status: true, currentNodeIndex: true }
    }));
    expect(detail.changeVersions?.[0]).toMatchObject({
      approvalRouteLabel: "合同变更",
      approvalRoute: ["project_manager", "finance_director", "chairman_or_general_manager"]
    });
  });

  it("exposes enabled archive confirmation action for contract directors", async () => {
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "幕墙分包单位"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "总部综合楼" })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-version-2",
          contractId: "contract-1",
          versionNo: 2,
          status: "pending_archive_confirm",
          amountCents: 98650000n
        }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-2",
          versionNo: 2,
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"])
    };
    const service = new ContractReadService(prisma as never, projectVisibility as never);

    const detail = await service.getDetail("HT-2026-009", undefined, "user-director");

    expect(projectVisibility.effectiveRoleKeys).toHaveBeenCalledWith("user-director", "project-1");
    expect(detail.primaryAction).toBe("confirm_archive");
    expect(detail.availableActions).toContainEqual({
      key: "confirm_archive",
      label: "确认合同归档",
      kind: "primary",
      enabled: true,
      disabledReason: null,
      requiredAction: "contract.archive.confirm",
      requiresPassword: true
    });
    expect(detail.availableActionKeys).toContain("confirm_archive");
    expect(detail.disabledReasons).toEqual([]);
  });

  it("does not expose internal user accounts when contract archive operator names are unavailable", async () => {
    const prisma = {
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "archive-file-1",
            fileId: "file-signed-contract",
            status: "confirmed",
            uploadedByUserId: "upload-internal-id",
            confirmedByUserId: "confirm-internal-id",
            createdAt: new Date("2026-07-01T08:00:00.000Z"),
            confirmedAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-signed-contract",
            originalName: "盖章合同.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ContractReadService(prisma as never);
    const archiveFiles = await (
      service as unknown as {
        contractArchiveFilesForVersion(id: string): Promise<
          Array<{ uploadedByName: string; confirmedByName: string | null }>
        >;
      }
    ).contractArchiveFilesForVersion("contract-version-1");

    expect(archiveFiles[0]).toMatchObject({
      uploadedByName: "上传人待补充",
      confirmedByName: "确认人待补充"
    });
  });

  it("summarizes contract settlement and payment ledger without inventing payment term availability", async () => {
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "幕墙分包单位"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-version-2",
          versionNo: 2,
          status: "effective",
          amountCents: 100000000n
        }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-2",
          versionNo: 2,
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            code: "JS-2026-001",
            periodLabel: "第1期",
            status: "effective",
            amountCents: 30000000n,
            payableAmountCents: 30000000n,
            updatedAt: new Date("2026-06-20T08:00:00.000Z"),
            createdAt: new Date("2026-06-20T08:00:00.000Z")
          },
          {
            id: "settlement-2",
            code: "JS-2026-002",
            periodLabel: "第2期",
            status: "approval_pending",
            amountCents: 10000000n,
            payableAmountCents: 10000000n,
            updatedAt: new Date("2026-06-29T08:00:00.000Z"),
            createdAt: new Date("2026-06-29T08:00:00.000Z")
          },
          {
            id: "settlement-3",
            code: "JS-2026-003",
            periodLabel: "第3期",
            status: "paid",
            amountCents: 2000000n,
            payableAmountCents: 2000000n,
            updatedAt: new Date("2026-07-01T08:00:00.000Z"),
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            status: "confirmed",
            confirmedAt: new Date("2026-06-21T08:00:00.000Z"),
            createdAt: new Date("2026-06-21T08:00:00.000Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-1",
            settlementId: "settlement-1",
            code: "FK-2026-001",
            status: "paid",
            requestedAmountCents: 25000000n,
            approvedAmountCents: 22000000n,
            paidAmountCents: 20000000n,
            updatedAt: new Date("2026-06-25T08:00:00.000Z")
          },
          {
            id: "payment-2",
            settlementId: "settlement-1",
            code: "FK-2026-002",
            status: "approved_pending_payment",
            requestedAmountCents: 5000000n,
            approvedAmountCents: 5000000n,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-06-30T08:00:00.000Z")
          },
          {
            id: "payment-3",
            settlementId: "settlement-3",
            code: "FK-2026-003",
            status: "approval_pending",
            requestedAmountCents: 1000000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-02T08:00:00.000Z")
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-1",
            paymentRequestId: "payment-1",
            amountCents: 22000000n,
            paidAt: new Date("2026-06-26T08:00:00.000Z"),
            voucherFileId: "voucher-1"
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([
          { settlementId: "settlement-1", amountCents: BigInt(1000000) }
        ])
      }
    };
    const service = new ContractReadService(prisma as never);

    const detail = await service.getDetail("HT-2026-009");

    expect(detail.settlementPayment.summary).toEqual([
      { label: "累计生效结算", value: "¥320,000.00", tone: "success" },
      { label: "保守可申请余额", value: "¥30,000.00", tone: "warning" },
      { label: "审批中占用", value: "¥10,000.00", tone: "warning" },
      { label: "已批待付", value: "¥50,000.00", tone: "warning" },
      { label: "已实付", value: "¥220,000.00", tone: "success" },
      { label: "总包代付", value: "¥10,000.00", tone: "success" },
      { label: "累计已支付", value: "¥230,000.00", tone: "success" },
      { label: "最新合同剩余额度", value: "¥680,000.00", tone: "primary" }
    ]);
    expect(detail.settlementPayment.settlementRows.map((row) => row.settlementNo)).toEqual([
      "JS-2026-001",
      "JS-2026-002",
      "JS-2026-003"
    ]);
    expect(detail.settlementPayment.settlementRows[1]).toMatchObject({
      currentAmount: "¥100,000.00",
      cumulativeBeforeAmount: "¥300,000.00",
      cumulativeAfterAmount: "¥300,000.00",
      approvalStatus: "审批中"
    });
    expect(detail.settlementPayment.settlementRows[2]).toMatchObject({
      currentAmount: "¥20,000.00",
      cumulativeBeforeAmount: "¥300,000.00",
      cumulativeAfterAmount: "¥320,000.00",
      approvalStatus: "审批通过"
    });
    expect(detail.settlementPayment.settlementRows[0].archiveStatus).toBe("已归档确认");
    expect(
      detail.settlementPayment.paymentRows.find((row) => row.paymentNo === "FK-2026-001")
    ).toMatchObject({
      paymentNo: "FK-2026-001",
      paidAmount: "¥220,000.00",
      paymentDate: "2026/6/26 16:00:00",
      paymentStatus: "已付款",
      voucherStatus: "已上传"
    });
    expect(
      detail.settlementPayment.paymentRows.find((row) => row.paymentNo === "FK-2026-003")
    ).toMatchObject({
      paymentNo: "FK-2026-003",
      approvedAmount: "待审批",
      approvalStatus: "审批中",
      paymentStatus: "未付款"
    });
    expect(detail.settlementPayment.calculationNote).toContain("系统内金额与历史接管余额分列");

    const effective = new ContractReadService(prisma as never, undefined, undefined, undefined, {
      readEffectiveContractFacts: jest.fn().mockResolvedValue({
        amount: { effectiveAmountYuan: new Prisma.Decimal("229999.9999") },
        tax: { invoiceType: "vat_special", defaultTaxRatePercent: new Prisma.Decimal("6.123456") }
      })
    } as never);
    const updated = await effective.getDetail("HT-2026-009");
    expect(updated.baseInfo).toEqual(expect.arrayContaining([
      { label: "合同金额", value: "¥229999.9999" },
      { label: "合同税率", value: "6.123456%" }
    ]));
    expect(updated.settlementPayment.summary).toEqual(expect.arrayContaining([
      { label: "最新合同剩余额度", value: "¥0.0000", tone: "primary" },
      { label: "合同金额提示", value: "变更后合同金额低于累计生效结算、累计实付", tone: "warning" }
    ]));
    expect(updated.settlementPayment.paymentRows).toEqual(detail.settlementPayment.paymentRows);
  });

  it("separates historical takeover amounts in contract settlement payment summary", async () => {
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-HIS-001",
          name: "历史幕墙分包合同",
          counterparty: "幕墙分包单位"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-version-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100_000_000n
        }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1,
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            code: "JS-2026-041",
            periodLabel: "第4期",
            status: "effective",
            amountCents: 10_000_000n,
            payableAmountCents: 10_000_000n,
            updatedAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(20_000_000),
          historicalApprovalPendingPaymentCents: BigInt(1_000_000),
          historicalApprovedPendingPaymentCents: BigInt(2_000_000),
          historicalPaidCents: BigInt(5_000_000),
          historicalProxyPaidCents: BigInt(1_500_000),
          historicalAdvancePaidCents: BigInt(4_000_000),
          historicalAdvanceDeductedCents: BigInt(1_000_000),
          otherConfirmedOccupancyCents: BigInt(500_000)
        })
      }
    };
    const service = new ContractReadService(prisma as never);

    const detail = await service.getDetail("HT-HIS-001");

    expect(detail.settlementPayment.summary).toEqual(
      expect.arrayContaining([
        { label: "累计生效结算", value: "¥300,000.00", tone: "success" },
        { label: "系统内累计生效结算", value: "¥100,000.00", tone: "default" },
        { label: "历史累计生效结算", value: "¥200,000.00", tone: "success" },
        // 保守可申请余额 = (100k 系统应付 + 200k 历史已结算) - (50k 历史实付 + 15k 历史代付 + 40k 全额历史预付 + 10k 历史审批中 + 20k 历史已批待付 + 5k 历史其他占用) = 160k
        { label: "保守可申请余额", value: "¥160,000.00", tone: "warning" },
        { label: "历史审批中占用", value: "¥10,000.00", tone: "warning" },
        { label: "历史已批待付", value: "¥20,000.00", tone: "warning" },
        { label: "历史已实付", value: "¥50,000.00", tone: "success" },
        { label: "历史总包代付", value: "¥15,000.00", tone: "success" },
        { label: "历史其他确认占用", value: "¥5,000.00", tone: "warning" },
        { label: "历史预付款已付", value: "¥40,000.00", tone: "success" },
        { label: "历史预付款已扣回", value: "¥10,000.00", tone: "default" },
        { label: "最新合同剩余额度", value: "¥700,000.00", tone: "primary" }
      ])
    );
  });

  it("labels contract advance payment rows without settlement", async () => {
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "幕墙分包单位"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-version-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100000000n
        }])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1,
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-advance-1",
            settlementId: null,
            sourceType: "contract_advance",
            code: "FK-YF-2026-001",
            status: "paid",
            requestedAmountCents: 10000000n,
            approvedAmountCents: 10000000n,
            paidAmountCents: 10000000n,
            updatedAt: new Date("2026-07-20T08:00:00.000Z")
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-advance-1",
            paymentRequestId: "payment-advance-1",
            amountCents: 10000000n,
            paidAt: new Date("2026-07-21T08:00:00.000Z"),
            voucherFileId: "voucher-advance-1"
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ContractReadService(prisma as never);

    const detail = await service.getDetail("HT-2026-009");

    expect(detail.settlementPayment.paymentRows[0]).toMatchObject({
      paymentNo: "FK-YF-2026-001",
      settlementNo: "合同预付款",
      paidAmount: "¥100,000.00",
      paymentStatus: "已付款",
      voucherStatus: "已上传"
    });
  });

  it("does not expose contract detail outside visible projects", async () => {
    const prisma = {
      contract: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new ContractReadService(prisma as never);

    await expect(service.getDetail("HT-2026-009", ["project-1"])).rejects.toThrow(
      "未找到合同，请刷新合同台账后重试"
    );
    expect(prisma.contract.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: "HT-2026-009" }, { code: "HT-2026-009" }],
        projectId: { in: ["project-1"] }
      }
    });
  });

  it("uses Chinese business errors when contract detail core records are missing", async () => {
    const baseContract = {
      id: "contract-1",
      projectId: "project-1",
      code: "HT-2026-009"
    };
    const project = { findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "总部综合楼" }) };

    await expect(
      new ContractReadService({
        contract: { findFirst: jest.fn().mockResolvedValue(baseContract) },
        project,
        contractVersion: { findMany: jest.fn().mockResolvedValue([]) }
      } as never).getDetail("HT-2026-009")
    ).rejects.toThrow("未找到合同版本，请刷新合同台账后重试");

    await expect(
      new ContractReadService({
        contract: { findFirst: jest.fn().mockResolvedValue(baseContract) },
        project,
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([{ id: "version-1", contractId: "contract-1" }])
        },
        paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) }
      } as never).getDetail("HT-2026-009")
    ).rejects.toThrow("未找到合同付款条款版本，请刷新合同台账后重试");
  });

  it("为本人发起的董事长终审节点返回精确自审访问标记", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "leader-1",
          frozenNodes: [{ roleKeys: ["chairman", "general_manager"] }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-08-02T01:00:01.000Z")
        }])
      }
    };
    const service = new ContractReadService(prisma as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{
        access: {
          canAct: boolean;
          canReview: boolean;
          requiresSelfReviewConfirmation: boolean;
        };
        approval: unknown;
      }>;
      contractActions(
        status: string,
        roleKeys: never[],
        access: unknown,
        archiveFiles: never[]
      ): Array<Record<string, unknown>>;
    };

    const review = await service.canReviewCurrentApproval(
      "contract_version",
      "contract-version-1",
      "project-1",
      ["chairman"],
      "leader-1"
    );
    expect(review).toEqual({
      access: {
        canAct: true,
        canReview: true,
        requiresSelfReviewConfirmation: true
      },
      approval: {
        id: "approval-instance-1",
        currentNodeIndex: 0,
        updatedAt: new Date("2026-08-02T01:00:01.000Z")
      }
    });
    expect(service.contractActions("approval_pending", ["chairman"] as never[], review.access, [])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "review_approval",
          enabled: true,
          requiresSelfReviewConfirmation: true
        }),
        expect.objectContaining({ key: "transfer_approval", enabled: true }),
        expect.objectContaining({ key: "delegate_approval", enabled: true })
      ])
    );
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith({
      where: {
        businessType: "contract_version",
        businessId: "contract-version-1",
        flowType: "contract.approve",
        status: "in_progress"
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2,
      select: {
        id: true,
        applicantUserId: true,
        frozenNodes: true,
        currentNodeIndex: true,
        updatedAt: true
      }
    });
  });

  it.each([
    ["双端启用", true, true],
    ["委托人停用", false, false],
    ["受托人停用", false, true]
  ] as const)("standing delegation 在%s时 canReview=%s", async (_label, expected, delegatorActive) => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [{ name: "合同部主管", roleKeys: ["contract_director"], originatorUserIds: ["applicant-1"] }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-08-02T01:00:01.000Z")
        }])
      },
      approvalDelegation: {
        groupBy: jest.fn().mockResolvedValue([{ fromUserId: "delegator-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegator-1", isActive: delegatorActive },
          { id: "delegatee-1", isActive: _label !== "受托人停用" }
        ])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockImplementation((userId: string) =>
        userId === "delegator-1" ? ["contract_director"] : []
      ),
      effectiveRoleScopes: jest.fn().mockImplementation((userId: string) =>
        userId === "delegator-1"
          ? { globalRoleKeys: ["contract_director"], projectRoleKeys: [] }
          : { globalRoleKeys: [], projectRoleKeys: [] }
      )
    };
    const service = new ContractReadService(prisma as never, projectVisibility as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{ access: { canReview: boolean } }>;
    };

    const review = await service.canReviewCurrentApproval(
      "contract_version",
      "contract-version-1",
      "project-1",
      [],
      "delegatee-1"
    );

    expect(review.access.canReview).toBe(expected);
  });

  it("keeps frozen assignment review without consulting standing delegation", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [
            {
              roleKeys: ["contract_director"],
              originatorUserIds: ["applicant-1"],
              assignments: [{ fromRoleKey: "contract_director", toUserId: "assigned-1" }]
            }
          ],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-08-02T01:00:01.000Z")
        }])
      },
      approvalDelegation: { groupBy: jest.fn() }
    };
    const service = new ContractReadService(prisma as never, {} as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{ access: { canReview: boolean } }>;
    };

    const review = await service.canReviewCurrentApproval(
      "contract_version",
      "contract-version-1",
      "project-1",
      [],
      "assigned-1"
    );

    expect(review.access.canReview).toBe(true);
    expect(prisma.approvalDelegation.groupBy).not.toHaveBeenCalled();
  });

  it.each([
    ["冻结候选调岗后", "contract-director-1", [], false],
    ["同岗位非冻结候选", "contract-director-2", ["contract_director"], false]
  ] as const)("受治理合同节点%s按当前任职拒绝无效办理", async (_label, actorUserId, roleKeys, expected) => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [{
            roleKeys: ["contract_director"],
            candidateUserIdsByRole: { contract_director: ["contract-director-1"] },
            candidateUserIds: ["contract-director-1"]
          }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-08-02T01:00:01.000Z")
        }])
      },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ContractReadService(prisma as never, {
      effectiveRoleKeys: jest.fn().mockResolvedValue([])
    } as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{ access: { canAct: boolean; canReview: boolean } }>;
    };

    const review = await service.canReviewCurrentApproval(
      "contract_version",
      "contract-version-1",
      "project-1",
      [...roleKeys],
      actorUserId
    );

    expect(review.access.canAct).toBe(expected);
    expect(review.access.canReview).toBe(expected);
  });
  it("paginates mutually exclusive lifecycle views with full visible counts", async () => {
    const now = new Date("2026-07-20T01:00:00.000Z");
    const contracts = [
      { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "变更后合同", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now },
      { id: "c2", projectId: "p1", code: null, temporaryCode: "CG-2", name: "纯草稿", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now },
      { id: "c3", projectId: "p1", code: "HT-3", temporaryCode: null, name: "驳回合同", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now },
      { id: "c4", projectId: "p1", code: "HT-4", temporaryCode: null, name: "作废合同", counterparty: "乙方", ownerUserId: "u2", voidedAt: now, updatedAt: now },
      { id: "c5", projectId: "p1", code: null, temporaryCode: "CG-5", name: "删除的纯草稿", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now },
      { id: "c6", projectId: "p1", code: "HT-6", temporaryCode: null, name: "作废版本之上的放弃变更", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now }
    ];
    const version = (contractId: string, id: string, versionNo: number, status: string) => ({
      id, contractId, versionNo, status, amountCents: 100n, amountLimitType: "capped",
      pricingNature: "fixed_total", changeType: versionNo > 1 ? "change" : "original",
      firstSubmittedAt: ["approval_rejected", "abandoned"].includes(status)
        ? now
        : null,
      draftRevision: 3, updatedAt: now,
      abandonedAt: status === "abandoned" ? now : null,
      abandonReason: status === "abandoned" ? "不再继续" : null
    });
    const versions = [
      version("c1", "c1-v2", 2, "abandoned"), version("c1", "c1-v1", 1, "effective"),
      version("c2", "c2-v1", 1, "draft"), version("c3", "c3-v1", 1, "approval_rejected"),
      version("c4", "c4-v1", 1, "effective"), version("c5", "c5-v1", 1, "abandoned"),
      version("c6", "c6-v2", 2, "abandoned"), version("c6", "c6-v1", 1, "voided")
    ];
    const prisma = {
      contract: { findMany: jest.fn().mockResolvedValue(contracts) },
      contractVersion: { findMany: jest.fn().mockResolvedValue(versions) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ContractReadService(prisma as never, {effectiveRoleKeysByProject:async()=>new Map([["p1",["contract_staff"]]])} as never);

    const ended = await service.lifecycleLedger("ended", 1, 10, ["p1"], "u1");
    expect(ended.summary).toEqual({ formal_ledger: 1, my_drafts: 1, returned_for_revision: 0, ended: 5 });
    expect(ended.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ contractVersionId: "c1-v2", lifecycleKind: "approval_draft", abandonReason: "不再继续" }),
      expect.objectContaining({ contractVersionId: "c4-v1", lifecycleKind: "formal_record" }),
      expect.objectContaining({
        contractVersionId: "c5-v1",
        contractLifecycleStage: "ended_retained",
        lifecycleKind: "approval_draft",
        copyAvailable: false
      }),
      expect.objectContaining({ contractVersionId: "c6-v2", lifecycleKind: "approval_draft" })
    ]));
    const formal = await service.lifecycleLedger("formal_ledger", 1, 1, ["p1"], "u1");
    expect(formal.meta).toEqual({ page: 1, pageSize: 1, total: 1, totalPages: 1 });
    expect(formal.rows[0]).toEqual(expect.objectContaining({ contractVersionId: "c1-v1" }));
  });

  it("projects contract-root workbench status views without changing legacy lifecycle views", async () => {
    const now = new Date("2026-07-23T12:00:00.000Z");
    const contracts = [
      { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "草稿合同", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now },
      { id: "c2", projectId: "p1", code: "HT-2", temporaryCode: null, name: "审批合同", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now },
      { id: "c3", projectId: "p1", code: "HT-3", temporaryCode: null, name: "用章合同", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now },
      { id: "c4", projectId: "p1", code: "HT-4", temporaryCode: null, name: "归档合同", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now },
      { id: "c5", projectId: "p1", code: "HT-5", temporaryCode: null, name: "生效合同", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now },
      { id: "c6", projectId: "p1", code: "HT-6", temporaryCode: null, name: "退回合同", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now }
    ];
    const version = (contractId: string, id: string, status: string) => ({
      id, contractId, versionNo: 1, status, amountCents: 100n, amountLimitType: "capped",
      pricingNature: "fixed_total", changeType: "original", draftRevision: 1, updatedAt: now,
      firstSubmittedAt: status === "approval_rejected" ? now : null,
      abandonedAt: null, abandonReason: null
    });
    const prisma = {
      contract: { findMany: jest.fn().mockResolvedValue(contracts) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([
        version("c1", "c1-v1", "draft"), version("c2", "c2-v1", "in_approval"),
        version("c3", "c3-v1", "approved_pending_seal"),
        version("c4", "c4-v1", "pending_archive_confirm"), version("c5", "c5-v1", "effective"),
        version("c6", "c6-v1", "approval_rejected")
      ]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) }
    };
    const service = new ContractReadService(prisma as never, {effectiveRoleKeysByProject:async()=>new Map([["p1",["contract_staff"]]])} as never, undefined, {
      getContractPendingWorkItems: jest.fn().mockResolvedValue([
        { businessType: "contract_version", businessId: "c4-v1" }
      ])
    } as never);

    const pendingArchive = await service.workbenchLedger("pending_archive", 1, 20, ["p1"], "u1");

    expect(pendingArchive.summary).toEqual({
      pending_action: 1, my_drafts: 1, in_approval: 1, pending_seal: 1, pending_archive: 1, effective: 1, all: 5
    });
    expect(pendingArchive.rows).toEqual([
      expect.objectContaining({ contractVersionId: "c4-v1", contractNo: "HT-4", currentNode: "合同部主管确认双方最终版" })
    ]);
  });

  it("selects the latest active version for an effective workbench view", async () => {
    const now = new Date("2026-08-01T01:00:00.000Z");
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-1",
          projectId: "project-1",
          code: "HT-1",
          temporaryCode: null,
          name: "有效版本合同",
          counterparty: "乙方",
          ownerUserId: "owner-1",
          voidedAt: null,
          updatedAt: now
        }])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-abandoned",
            contractId: "contract-1",
            versionNo: 2,
            status: "abandoned",
            changeType: "change",
            firstSubmittedAt: now,
            abandonedAt: now,
            abandonedByUserId: "owner-1",
            abandonReason: "放弃变更",
            amountCents: 200n,
            updatedAt: now
          },
          {
            id: "version-effective",
            contractId: "contract-1",
            versionNo: 1,
            status: "effective",
            changeType: "original",
            firstSubmittedAt: null,
            abandonedAt: null,
            abandonedByUserId: null,
            abandonReason: null,
            amountCents: 100n,
            updatedAt: now
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }]) }
    };
    const service = new ContractReadService(prisma as never);

    const result = await service.workbenchLedger("effective", 1, 20, ["project-1"], "owner-1");

    expect(result.rows).toEqual([
      expect.objectContaining({ contractVersionId: "version-effective", version: "v1" })
    ]);
  });

  it("does not expose an unsubmitted draft to another project-scoped reader", async () => {
    const now = new Date("2026-08-01T01:00:00.000Z");
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([{
          id: "contract-1",
          projectId: "project-1",
          code: null,
          temporaryCode: "CG-1",
          name: "私有草稿",
          counterparty: "乙方",
          ownerUserId: "owner-1",
          voidedAt: null,
          updatedAt: now
        }])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "version-draft",
          contractId: "contract-1",
          versionNo: 1,
          status: "draft",
          changeType: "original",
          firstSubmittedAt: null,
          amountCents: 100n,
          updatedAt: now
        }])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }]) }
    };
    const service = new ContractReadService(prisma as never, {
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
        new Map([["project-1", ["project_manager"]]])
      )
    } as never);

    const result = await service.workbenchLedger("all", 1, 20, ["project-1"], "intruder-1");

    expect(result.rows).toEqual([]);
    expect(result.summary.all).toBe(0);
  });

  it("batch-projects one exact-version lifecycle classification into both contract ledgers", async () => {
    const now = new Date("2026-07-31T01:00:00.000Z");
    const contracts = [
      {
        id: "contract-pristine",
        projectId: "project-1",
        code: "HT-PRISTINE",
        temporaryCode: "CG-PRISTINE",
        name: "纯净草稿",
        counterparty: "乙方一",
        ownerUserId: "user-1",
        voidedAt: null,
        updatedAt: now
      },
      {
        id: "contract-submitted",
        projectId: "project-1",
        code: "HT-SUBMITTED",
        temporaryCode: null,
        name: "曾提交草稿",
        counterparty: "乙方二",
        ownerUserId: "user-1",
        voidedAt: null,
        updatedAt: now
      },
      {
        id: "contract-signed",
        projectId: "project-1",
        code: "HT-SIGNED",
        temporaryCode: null,
        name: "已有双方签署版",
        counterparty: "乙方三",
        ownerUserId: "user-1",
        voidedAt: null,
        updatedAt: now
      },
      {
        id: "contract-takeover",
        projectId: "project-1",
        source: "historical_takeover",
        code: "HT-TAKEOVER",
        temporaryCode: null,
        name: "历史接管草稿",
        counterparty: "乙方四",
        ownerUserId: "user-1",
        voidedAt: null,
        updatedAt: now
      }
    ];
    const version = (
      contractId: string,
      id: string,
      draftRevision: number,
      firstSubmittedAt: Date | null
    ) => ({
      id,
      contractId,
      versionNo: 1,
      status: "draft",
      changeType: "original",
      firstSubmittedAt,
      amountCents: 100n,
      amountLimitType: "capped",
      pricingNature: "fixed_total",
      draftRevision,
      updatedAt: now,
      abandonedAt: null,
      abandonReason: null
    });
    const versions = [
      version("contract-pristine", "version-pristine", 4, null),
      version("contract-submitted", "version-submitted", 7, now),
      version("contract-signed", "version-signed", 9, null),
      {
        ...version("contract-takeover", "version-takeover", 5, null),
        changeType: "historical_takeover"
      }
    ];
    const prisma = {
      contract: { findMany: jest.fn().mockResolvedValue(contracts) },
      contractVersion: { findMany: jest.fn().mockResolvedValue(versions) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "approval-submitted", businessId: "version-submitted" }
        ])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          { approvalInstanceId: "approval-submitted" }
        ])
      },
      contractFormalFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractVersionId: "version-signed",
            purpose: "mutually_signed_final",
            status: "active"
          }
        ])
      },
      contractAuthorization: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([{
          id: "takeover-1",
          projectId: "project-1",
          contractId: "contract-takeover",
          contractVersionId: "version-takeover",
          takeoverStatus: "draft"
        }])
      }
    };
    const projectVisibility = {
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([
        ["project-1", ["contract_staff"]]
      ]))
    };
    const service = new ContractReadService(
      prisma as never,
      projectVisibility as never
    );

    const [workbench, lifecycle] = await Promise.all([
      service.workbenchLedger("all", 1, 20, ["project-1"], "user-1"),
      service.lifecycleLedger("my_drafts", 1, 20, ["project-1"], "user-1")
    ]);

    expect(workbench.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        contractId: "contract-pristine",
        id: "HT-PRISTINE",
        contractVersionId: "version-pristine",
        contractLifecycleStage: "unsubmitted_draft",
        contractLifecycleCapabilities: expect.objectContaining({
          canEdit: true,
          canPhysicallyDelete: true
        }),
        lifecycleKind: "pristine_draft",
        lifecycleBlockers: [],
        draftRevision: 4,
        source: "system",
        changeType: "original",
        takeoverId: null,
        takeoverStatus: null,
        workbenchEditable: true
      }),
      expect.objectContaining({
        contractVersionId: "version-submitted",
        contractLifecycleStage: "returned_editable",
        lifecycleKind: "approval_draft",
        draftRevision: 7,
        workbenchEditable: true
      }),
      expect.objectContaining({
        contractVersionId: "version-signed",
        contractLifecycleStage: "protected_formal",
        contractLifecycleCapabilities: expect.objectContaining({
          canEdit: false,
          canPhysicallyDelete: false,
          historyRetention: "permanent"
        }),
        lifecycleKind: "formal_record",
        draftRevision: 9,
        workbenchEditable: false
      }),
      expect.objectContaining({
        contractVersionId: "version-takeover",
        source: "historical_takeover",
        changeType: "historical_takeover",
        projectId: "project-1",
        takeoverId: "takeover-1",
        takeoverStatus: "draft",
        takeoverReadable: true,
        currentNode: "接管准备",
        pendingOwner: "接管责任人",
        nextAction: "继续接管",
        workbenchEditable: false
      })
    ]));
    expect(workbench.summary).toMatchObject({
      my_drafts: 1,
      all: 4
    });
    expect(lifecycle.rows).toEqual([
      expect.objectContaining({
        contractVersionId: "version-pristine",
        lifecycleKind: "pristine_draft",
        lifecycleBlockers: [],
        draftRevision: 4
      })
    ]);
    expect(lifecycle.summary).toEqual({
      formal_ledger: 1,
      my_drafts: 1,
      returned_for_revision: 1,
      ended: 0
    });
    for (const reader of [
      prisma.approvalInstance,
      prisma.approvalActionLog,
      prisma.contractFormalFile,
      prisma.contractAuthorization,
      prisma.contractVersionAuthorizationLink,
      prisma.contractSealTask,
      prisma.contractArchiveFile,
      prisma.settlement,
      prisma.paymentRequest
    ]) {
      expect(reader.findMany).toHaveBeenCalledTimes(2);
    }
    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: { in: versions.map((item) => item.id) } },
      select: { contractVersionId: true }
    });
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: { in: versions.map((item) => item.id) } },
      select: { contractVersionId: true }
    });
    expect(prisma.contractTakeover.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.contractTakeover.findMany).toHaveBeenCalledWith({
      where: {
        contractVersionId: { in: versions.map((item) => item.id) }
      },
      select: {
        id: true,
        contractVersionId: true,
        contractId: true,
        projectId: true,
        takeoverStatus: true
      }
    });

    projectVisibility.effectiveRoleKeysByProject.mockResolvedValueOnce(new Map([
      ["project-1", ["budget_staff"]]
    ]));
    const ledgerWithoutTakeoverAccess = await service.workbenchLedger(
      "all",
      1,
      20,
      ["project-1"],
      "budget-user"
    );
    const protectedHistoricalRow = ledgerWithoutTakeoverAccess.rows.find(
      (row) => row.contractVersionId === "version-takeover"
    );
    expect(protectedHistoricalRow).toEqual(expect.objectContaining({
      source: "historical_takeover",
      changeType: "historical_takeover",
      currentNode: "历史合同接管",
      pendingOwner: "专用工作台",
      nextAction: "查看详情",
      takeoverReadable: false,
      workbenchEditable: false
    }));
    expect(protectedHistoricalRow).not.toHaveProperty("takeoverId");
    expect(protectedHistoricalRow).not.toHaveProperty("takeoverStatus");
  });

  it("keeps historical takeover detail outside generic draft-ending actions and exact-version downstream facts", async () => {
    const now = new Date("2026-07-31T02:00:00.000Z");
    const version = {
      id: "version-takeover",
      contractId: "contract-takeover",
      versionNo: 1,
      status: "draft",
      changeType: "historical_takeover",
      firstSubmittedAt: null,
      amountCents: 75000000n,
      amountLimitType: "capped",
      pricingNature: "fixed_total",
      draftRevision: 5,
      updatedAt: now,
      contractGovernanceVersion: null
    };
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-takeover",
          projectId: "project-1",
          code: "HT-HIS-001",
          temporaryCode: null,
          name: "历史接管合同",
          counterparty: "历史乙方",
          ownerUserId: "user-1",
          contractTypeKey: "subcontract",
          updatedAt: now
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "项目一" })
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([version]) },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-takeover",
          versionNo: 1,
          status: "draft"
        })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractAuthorization: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
    };
    const service = new ContractReadService(prisma as never, projectVisibility as never);

    const detail = await service.getDetail("HT-HIS-001", ["project-1"], "user-1");

    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      where: { contractId: "contract-takeover" },
      orderBy: { createdAt: "asc" }
    });
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      where: { contractId: "contract-takeover" },
      orderBy: { updatedAt: "desc" }
    });
    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: { in: ["version-takeover"] } },
      select: { contractVersionId: true }
    });
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      where: { contractVersionId: { in: ["version-takeover"] } },
      select: { contractVersionId: true }
    });
    expect(detail.contractLifecycleStage).toBe("protected_formal");
    expect(detail.contractLifecycleCapabilities).toEqual(expect.objectContaining({
      canEdit: false,
      canPhysicallyDelete: false
    }));
    expect(detail.lifecycleKind).toBe("formal_record");
    expect(detail.availableActions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "submit_approval" }),
      expect.objectContaining({ key: "delete_pristine_draft" }),
      expect.objectContaining({ key: "abandon_application" })
    ]));
  });

  it("marks the owner abandonment capability as requiring a reason", async () => {
    const now = new Date("2026-07-31T02:00:00.000Z");
    const version = {
      id: "version-submitted",
      contractId: "contract-submitted",
      versionNo: 1,
      status: "draft",
      changeType: "original",
      firstSubmittedAt: now,
      amountCents: 75000000n,
      amountLimitType: "capped",
      pricingNature: "fixed_total",
      draftRevision: 5,
      updatedAt: now,
      contractGovernanceVersion: null
    };
    const prisma = {
      contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-submitted",
          projectId: "project-1",
          code: null,
          temporaryCode: "DRAFT-SUBMITTED-001",
          name: "已提交后退回的合同",
          counterparty: "乙方",
          ownerUserId: "user-1",
          contractTypeKey: "subcontract",
          updatedAt: now
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "项目一"
        })
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([version]) },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-submitted",
          versionNo: 1,
          status: "draft"
        })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractAuthorization: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersionAuthorizationLink: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
    };
    const service = new ContractReadService(
      prisma as never,
      projectVisibility as never
    );

    const detail = await service.getDetail(
      "DRAFT-SUBMITTED-001",
      ["project-1"],
      "user-1"
    );

    expect(detail.availableActions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "abandon_application",
          enabled: true,
          requiresComment: true
        })
      ])
    );
    expect(detail.availableActionKeys).toContain("abandon_application");
  });

  describe("Issue #9 — lifecycle-based contract read visibility", () => {
    const now = new Date("2026-07-20T01:00:00.000Z");
    const ledgerVersion = (
      contractId: string,
      id: string,
      versionNo: number,
      status: string,
      extra: Record<string, unknown> = {}
    ) => ({
      id,
      contractId,
      versionNo,
      status,
      amountCents: 100n,
      amountLimitType: "capped",
      pricingNature: "fixed_total",
      changeType: versionNo > 1 ? "change" : "original",
      firstSubmittedAt: ["approval_rejected", "abandoned", "effective"].includes(status)
        ? now
        : null,
      draftRevision: 1,
      updatedAt: now,
      abandonedAt: status === "abandoned" ? now : null,
      abandonReason: status === "abandoned" ? "不再继续" : null,
      ...extra
    });
    const makeLedgerService = (
      contracts: unknown[],
      versions: unknown[],
      roles: string[]
    ) => {
      const prisma = {
        contract: { findMany: jest.fn().mockResolvedValue(contracts) },
        contractVersion: { findMany: jest.fn().mockResolvedValue(versions) },
        paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const projectVisibility = {
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
          new Map([["p1", roles]])
        )
      };
      return new ContractReadService(prisma as never, projectVisibility as never);
    };

    it.each([
      ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.map((role) => [role, role === "super_admin" ? "none" : "full"] as const),
      ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS.map((role) => [role, "full"] as const),
      ...CONTRACT_SUMMARY_VIEW_ROLE_KEYS.map((role) => [role, "none"] as const)
    ])("resolves %s to %s visibility", (role, expected) => {
      const service = new ContractReadService({} as never) as unknown as {
        getContractVisibilityLevel(roleKeys: string[]): string;
      };
      expect(service.getContractVisibilityLevel([role])).toBe(expected);
    });

    it("covers every role while allowing explicitly declared dual-scope positions", () => {
      const groups = [
        CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
        CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
        CONTRACT_SUMMARY_VIEW_ROLE_KEYS
      ];
      for (const role of ROLE_KEYS) {
        const hits = groups.filter((group) => group.some((candidate) => candidate === role)).length;
        expect(hits).toBeGreaterThanOrEqual(1);
        expect(hits).toBeLessThanOrEqual(DUAL_SCOPE_ROLE_KEYS.includes(role) ? 2 : 1);
      }
    });

    it("backfills signingParty and amount in contractLedgerRow from contract and simpleForm draft fallback", () => {
      const service = new ContractReadService({} as never) as unknown as {
        contractLedgerRow(
          contract: Record<string, unknown>,
          version: Record<string, unknown>,
          termsVersion?: unknown,
          project?: unknown,
          lifecycle?: Record<string, unknown>,
          numericProtocol?: string
        ): { signingParty: string; amount: string; amountYuan: string | null };
      };
      const row = service.contractLedgerRow(
        {
          id: "c-simple",
          code: null,
          temporaryCode: "CG-2026-001",
          name: "简易合同草稿",
          projectId: "p-1",
          counterparty: "钢材供应商",
          companyEntityName: "建工智管建设有限公司",
          updatedAt: new Date("2026-12-20T00:00:00.000Z")
        },
        {
          id: "v-1",
          status: "draft",
          versionNo: 1,
          amountCents: 128000000n,
          numericProtocolVersion: 2,
          amountYuan: null,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: null,
          draftData: {
            simpleForm: {
              partyA: { name: "建工智管建设有限公司" },
              amountYuan: 1280000
            }
          }
        },
        undefined,
        undefined,
        {},
        "2"
      );
      expect(row.signingParty).toBe("建工智管建设有限公司");
      expect(row.amount).toBe("¥1280000.0000");
      expect(row.amountYuan).toBe("1280000.0000");
    });

    it("rejects a role that is configured nowhere from any contract rows", () => {
      const service = new ContractReadService({} as never) as unknown as {
        getContractVisibilityLevel(roleKeys: string[]): string;
      };
      expect(service.getContractVisibilityLevel(["future_security_guard"])).toBe("none");
    });

    it.each([
      ["u1", ["contract_staff"], 1],
      ["u2", ["contract_director"], 2],
      ["u3", ["super_admin"], 0],
      ["u1", ["project_manager"], 1],
      ["u4", ["project_manager"], 0],
      ["u5", ["employee"], 0]
    ])("my_drafts for %s with roles %j shows %i rows", async (actorUserId, roles, expected) => {
      const draftContracts = [
        { id: "c1", projectId: "p1", code: null, temporaryCode: "CG-1", name: "A草稿", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" },
        { id: "c2", projectId: "p1", code: null, temporaryCode: "CG-2", name: "B草稿", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" }
      ];
      const draftVersions = [
        ledgerVersion("c1", "c1-v1", 1, "draft"),
        ledgerVersion("c2", "c2-v1", 1, "draft")
      ];
      const service = makeLedgerService(draftContracts, draftVersions, roles);
      const result = await service.lifecycleLedger("my_drafts", 1, 10, ["p1"], actorUserId);
      expect(result.summary.my_drafts).toBe(expected);
      expect(result.rows).toHaveLength(expected);
    });

    it.each(["employee", "super_admin"])("strictly isolates unrelated %s from formal contracts in lifecycleLedger", async (role) => {
      const formalContracts = [
        { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "正式合同", counterparty: "甲方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" },
        { id: "c2", projectId: "p1", code: null, temporaryCode: "CG-2", name: "他人草稿", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" }
      ];
      const formalVersions = [
        ledgerVersion("c1", "c1-v1", 1, "effective", { effectiveAt: now }),
        ledgerVersion("c2", "c2-v1", 1, "draft")
      ];
      const service = makeLedgerService(formalContracts, formalVersions, [role]);
      const result = await service.lifecycleLedger("formal_ledger", 1, 10, ["p1"], "emp");
      expect(result.summary).toEqual({
        formal_ledger: 0,
        my_drafts: 0,
        returned_for_revision: 0,
        ended: 0
      });
      expect(result.rows).toHaveLength(0);
    });

    it.each(["material_director", "material_staff", "budget_staff", "engineering_tech", "engineering_foreman"])("grants full read-only formal_ledger visibility to ledger-visible business role %s", async (role) => {
      const formalContracts = [
        { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "正式合同", counterparty: "甲方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" },
        { id: "c2", projectId: "p1", code: null, temporaryCode: "CG-2", name: "他人草稿", counterparty: "乙方", ownerUserId: "u2", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" }
      ];
      const formalVersions = [
        ledgerVersion("c1", "c1-v1", 1, "effective", { effectiveAt: now }),
        ledgerVersion("c2", "c2-v1", 1, "draft")
      ];
      const service = makeLedgerService(formalContracts, formalVersions, [role]);
      const result = await service.lifecycleLedger("formal_ledger", 1, 10, ["p1"], "emp");
      expect(result.summary.formal_ledger).toBe(1);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].contractNo).toBe("HT-1");
    });

    it("keeps the formal ledger free of drafts and ended applications", async () => {
      const endedContracts = [
        { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "A", counterparty: "甲方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" },
        { id: "c2", projectId: "p1", code: null, temporaryCode: "CG-2", name: "B", counterparty: "乙方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" },
        { id: "c3", projectId: "p1", code: "HT-3", temporaryCode: null, name: "C", counterparty: "甲方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" }
      ];
      const endedVersions = [
        ledgerVersion("c1", "c1-v2", 2, "abandoned"),
        ledgerVersion("c1", "c1-v1", 1, "effective"),
        ledgerVersion("c2", "c2-v1", 1, "draft"),
        ledgerVersion("c3", "c3-v1", 1, "approval_rejected")
      ];
      const service = makeLedgerService(endedContracts, endedVersions, ["contract_staff"]);
      const formal = await service.lifecycleLedger("formal_ledger", 1, 10, ["p1"], "reader");
      expect(formal.summary.formal_ledger).toBe(1);
      expect(formal.rows[0]).toEqual(expect.objectContaining({ contractVersionId: "c1-v1" }));
      const ended = await service.lifecycleLedger("ended", 1, 10, ["p1"], "reader");
      expect(ended.summary.ended).toBe(2);
      expect(ended.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ contractVersionId: "c1-v2" }),
        expect.objectContaining({ contractVersionId: "c3-v1" })
      ]));
    });

    it("returns no rows for a role not configured anywhere", async () => {
      const contracts = [
        { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "正式合同", counterparty: "甲方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" }
      ];
      const versions = [
        ledgerVersion("c1", "c1-v1", 1, "effective")
      ];
      const service = makeLedgerService(contracts, versions, ["future_security_guard"]);
      const result = await service.lifecycleLedger("formal_ledger", 1, 10, ["p1"], "x");
      expect(result.rows).toEqual([]);
      expect(result.summary).toEqual({
        formal_ledger: 0,
        my_drafts: 0,
        returned_for_revision: 0,
        ended: 0
      });
    });

    it("keeps employee and unknown roles out of the legacy workbench rows", async () => {
      const contracts = [
        { id: "c1", projectId: "p1", code: "HT-1", temporaryCode: null, name: "正式合同", counterparty: "甲方", ownerUserId: "u1", voidedAt: null, updatedAt: now, contractTypeKey: "engineering_general" }
      ];
      const versions = [
        ledgerVersion("c1", "c1-v1", 1, "effective")
      ];
      for (const roles of [["employee"], ["future_security_guard"]]) {
        const service = makeLedgerService(contracts, versions, roles);
        const result = await service.workbenchLedger("all", 1, 10, ["p1"], "x");
        expect(result.rows).toEqual([]);
        expect(result.summary.all).toBe(0);
      }
    });
  });

  describe("cross-flow contract read regressions (P0-7, P1-1, P1-5, P2-7)", () => {
    it("projects simple historical takeover (changeType original) without mismatch and maps pending_finance (P0-7)", () => {
      const service = new ContractReadService({} as never) as unknown as {
        contractTakeoverLedgerProjection(
          contract: { id: string; projectId: string; source?: string | null },
          version: { id: string; contractId: string; changeType?: string | null },
          takeover: {
            id: string;
            contractVersionId: string;
            contractId: string;
            projectId: string;
            takeoverStatus: string;
          } | undefined,
          canReadTakeover: boolean
        ): Record<string, unknown>;
      };
      const projection = service.contractTakeoverLedgerProjection(
        { id: "c-simple-1", projectId: "p-1", source: "historical_takeover" },
        { id: "v-simple-1", contractId: "c-simple-1", changeType: "original" },
        {
          id: "tk-simple-1",
          contractVersionId: "v-simple-1",
          contractId: "c-simple-1",
          projectId: "p-1",
          takeoverStatus: "pending_finance"
        },
        true
      );
      expect(projection).toEqual(
        expect.objectContaining({
          historicalTakeoverFlow: true,
          takeoverRelationMismatch: false,
          takeoverId: "tk-simple-1",
          takeoverStatus: "pending_finance",
          currentNode: "待财务核对",
          pendingOwner: "财务部",
          nextAction: "财务核对"
        })
      );
    });

    it("excludes opening historical_takeover settlement from system settlement totals and renders invoiceType none as 无票 (P1-1 & P2-7)", async () => {
      const confirmedAt = new Date("2026-06-01T00:00:00.000Z");
      const prisma = {
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "contract-his-1",
            projectId: "project-1",
            code: "HT-HIS-P11",
            temporaryCode: null,
            name: "历史无票结算合同",
            counterparty: "测试乙方",
            contractTypeKey: "material_purchase",
            source: "historical_takeover",
            ownerUserId: "u-owner",
            updatedAt: new Date("2026-07-02T00:00:00.000Z")
          })
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "一号项目" })
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-1",
              contractId: "contract-his-1",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              amountCents: 100_000_000n,
              pricingNature: "fixed_total",
              amountLimitType: "fixed",
              invoiceType: "none",
              defaultTaxRatePercent: new Prisma.Decimal("0"),
              taxFactStatus: "confirmed",
              taxFactRevision: 1,
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-1",
              companyEntityNameSnapshot: "建工一公司",
              updatedAt: new Date("2026-07-02T00:00:00.000Z")
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "terms-1",
            versionNo: 1,
            status: "effective"
          })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "settlement-open",
              code: "HT-OPEN-tk1",
              periodLabel: "历史期初",
              status: "effective",
              amountCents: 20_000_000n,
              payableAmountCents: 20_000_000n,
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-1",
              updatedAt: confirmedAt
            },
            {
              id: "settlement-sys-1",
              code: "JS-2026-001",
              periodLabel: "2026-07",
              status: "effective",
              amountCents: 10_000_000n,
              payableAmountCents: 10_000_000n,
              sourceType: "system",
              sourceTakeoverId: null,
              updatedAt: new Date("2026-07-02T00:00:00.000Z")
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-1",
            contractId: "contract-his-1",
            contractVersionId: "ver-1",
            paymentTermsVersionId: "terms-1",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: confirmedAt,
            historicalSettledCents: 20_000_000n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 5_000_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        }
      };

      const service = new ContractReadService(prisma as never);
      const detail = await service.getDetail("HT-HIS-P11");

      // P1-1: Total = 100k (system) + 200k (historical) = 300k (NOT 500k!); remaining = 700k (NOT 500k!).
      // Conservative available = 300k - 50k historicalPaid = 250k (NOT 50k or 0!).
      expect(detail.settlementPayment.summary).toEqual(
        expect.arrayContaining([
          { label: "累计生效结算", value: "¥300,000.00", tone: "success" },
          { label: "系统内累计生效结算", value: "¥100,000.00", tone: "default" },
          { label: "历史累计生效结算", value: "¥200,000.00", tone: "success" },
          { label: "保守可申请余额", value: "¥250,000.00", tone: "warning" },
          { label: "最新合同剩余额度", value: "¥700,000.00", tone: "primary" }
        ])
      );
      expect(detail.settlementPayment.settlementRows.map((row) => row.settlementNo)).toEqual([
        "HT-HIS-P11 · 历史期初",
        "JS-2026-001"
      ]);
      expect(detail.settlementPayment.settlementRows[0]).toMatchObject({
        period: "历史接管期初",
        currentAmount: "¥200,000.00",
        cumulativeBeforeAmount: "¥0.00",
        cumulativeAfterAmount: "¥200,000.00",
        detailPath: "/历史合同接管?projectId=project-1&takeoverId=tk-1"
      });
      expect(detail.settlementPayment.settlementRows[1]).toMatchObject({
        settlementNo: "JS-2026-001",
        cumulativeBeforeAmount: "¥200,000.00",
        cumulativeAfterAmount: "¥300,000.00"
      });
      expect(detail.settlementPayment.paymentRows[0]).toMatchObject({
        paymentNo: "HT-HIS-P11 · 历史期初已付",
        paidAmount: "¥50,000.00",
        detailPath: "/历史合同接管?projectId=project-1&takeoverId=tk-1"
      });
      // P2-7: invoiceType "none" renders as "无票"
      expect(detail.baseInfo).toEqual(
        expect.arrayContaining([{ label: "发票类型", value: "无票" }])
      );
    });

    it("aligns archive file canDownload with FileService download roles and populates ledger initiatorName (P1-5 & P2-7)", async () => {
      const now = new Date("2026-07-02T00:00:00.000Z");
      const makeService = (roleKeys: string[]) => {
        const prisma = {
          contract: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "c1",
                projectId: "p1",
                code: "HT-1",
                temporaryCode: null,
                name: "测试合同",
                counterparty: "测试乙方",
                ownerUserId: "u-initiator",
                voidedAt: null,
                updatedAt: now,
                contractTypeKey: "material_purchase"
              }
            ])
          },
          contractVersion: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "v1",
                contractId: "c1",
                versionNo: 1,
                changeType: "original",
                status: "effective",
                amountCents: 100_000n,
                signingSubjectType: "our_company",
                companyEntityIdSnapshot: "co-1",
                companyEntityNameSnapshot: "建工一公司",
                updatedAt: now
              }
            ])
          },
          paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
          project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
          user: {
            findMany: jest.fn().mockResolvedValue([{ id: "u-initiator", name: "张经办" }])
          },
          contractArchiveFile: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "caf-1",
                contractVersionId: "v1",
                archiveProtocolVersion: 1,
                fileId: "file-img-1",
                status: "confirmed",
                uploadedByUserId: "u-initiator",
                confirmedByUserId: "u-initiator",
                createdAt: now,
                confirmedAt: now
              }
            ])
          },
          fileObject: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "file-img-1",
                originalName: "scan.jpg",
                mimeType: "image/jpeg",
                sizeBytes: 1024
              }
            ])
          }
        };
        const projectVisibility = {
          effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p1", roleKeys]]))
        };
        return new ContractReadService(prisma as never, projectVisibility as never);
      };

      const pmService = makeService(["project_manager"]);
      const ledger = await pmService.lifecycleLedger("formal_ledger", 1, 10, ["p1"], "u-pm");
      expect(ledger.rows[0]).toMatchObject({ initiatorName: "张经办" });

      const pmArchives = await (pmService as unknown as {
        contractArchiveFilesForVersion(id: string, roles: string[], actorId: string): Promise<Array<{ canDownload: boolean; disabledReason: string | null }>>;
      }).contractArchiveFilesForVersion("v1", ["project_manager"], "u-pm");
      expect(pmArchives[0]).toMatchObject({ canDownload: true, disabledReason: null });

      const adminService = makeService(["super_admin"]);
      const adminArchives = await (adminService as unknown as {
        contractArchiveFilesForVersion(id: string, roles: string[], actorId: string): Promise<Array<{ canDownload: boolean; disabledReason: string | null }>>;
      }).contractArchiveFilesForVersion("v1", ["super_admin"], "u-admin");
      expect(adminArchives[0]).toMatchObject({
        canDownload: false,
        disabledReason: "当前角色无归档原件下载权限"
      });
    });

    it("reflects approved ContractSignedChange effective amounts across listRecent, lifecycleLedger, workbenchLedger, and exportLedger while ignoring pending/rejected changes", async () => {
      jest.useRealTimers();
      const now = new Date("2026-12-01T08:00:00.000Z");
      const contracts = [
        {
          id: "c-increase",
          projectId: "p1",
          code: "HT-INC-001",
          temporaryCode: null,
          name: "增项合同",
          counterparty: "甲供应商",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-staff",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-decrease",
          projectId: "p1",
          code: "HT-DEC-001",
          temporaryCode: null,
          name: "减项合同",
          counterparty: "乙供应商",
          contractTypeKey: "labor_subcontract",
          ownerUserId: "u-staff",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-pending",
          projectId: "p1",
          code: "HT-PND-001",
          temporaryCode: null,
          name: "未复核变更合同",
          counterparty: "丙供应商",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-staff",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-baseline",
          projectId: "p1",
          code: "HT-BASE-001",
          temporaryCode: null,
          name: "无变更合同",
          counterparty: "丁供应商",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-staff",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-framework",
          projectId: "p1",
          code: "HT-FW-001",
          temporaryCode: null,
          name: "框架不设总价合同",
          counterparty: "戊供应商",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-staff",
          voidedAt: null,
          updatedAt: now
        }
      ];
      const versions = [
        {
          id: "v-increase",
          contractId: "c-increase",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 10_000_000n,
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工一公司",
          draftRevision: 1,
          updatedAt: now
        },
        {
          id: "v-decrease",
          contractId: "c-decrease",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 20_000_000n,
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          numericProtocolVersion: 2,
          amountYuan: new Prisma.Decimal("200000.0000"),
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工一公司",
          draftRevision: 1,
          updatedAt: now
        },
        {
          id: "v-pending",
          contractId: "c-pending",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 15_000_000n,
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工一公司",
          draftRevision: 1,
          updatedAt: now
        },
        {
          id: "v-baseline",
          contractId: "c-baseline",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 5_000_000n,
          amountLimitType: "capped",
          pricingNature: "fixed_total",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工一公司",
          draftRevision: 1,
          updatedAt: now
        },
        {
          id: "v-framework",
          contractId: "c-framework",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 0n,
          amountLimitType: "unlimited",
          pricingNature: "framework",
          numericProtocolVersion: 2,
          amountYuan: null,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工一公司",
          draftRevision: 1,
          updatedAt: now
        }
      ];
      const prisma = {
        contract: { findMany: jest.fn().mockResolvedValue(contracts) },
        contractVersion: { findMany: jest.fn().mockResolvedValue(versions) },
        paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
        user: { findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "经办人" }]) },
        contractSignedChange: {
          findMany: jest.fn().mockResolvedValue([
            // Multiple approved changes on c-increase (out-of-order to verify latest sequenceNo wins)
            {
              contractId: "c-increase",
              baseVersionId: "v-increase",
              status: "approved",
              sequenceNo: 1,
              effectiveAmountYuan: new Prisma.Decimal("110000.0000")
            },
            {
              contractId: "c-increase",
              baseVersionId: "v-increase",
              status: "approved",
              sequenceNo: 2,
              effectiveAmountYuan: new Prisma.Decimal("125000.5000")
            },
            // Negative decrease on c-decrease
            {
              contractId: "c-decrease",
              baseVersionId: "v-decrease",
              status: "approved",
              sequenceNo: 1,
              effectiveAmountYuan: new Prisma.Decimal("180000.2500")
            },
            // Pending & rejected rows must NEVER alter amounts even if a mock ignores where
            {
              contractId: "c-pending",
              baseVersionId: "v-pending",
              status: "pending_review",
              sequenceNo: 1,
              effectiveAmountYuan: new Prisma.Decimal("999999.0000")
            },
            {
              contractId: "c-pending",
              baseVersionId: "v-pending",
              status: "rejected",
              sequenceNo: 2,
              effectiveAmountYuan: new Prisma.Decimal("1.0000")
            },
            // Unlimited framework contract approved change has null effectiveAmountYuan
            {
              contractId: "c-framework",
              baseVersionId: "v-framework",
              status: "approved",
              sequenceNo: 1,
              effectiveAmountYuan: null
            }
          ])
        }
      };
      const visibility = {
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p1", ["contract_staff"]]]))
      };
      const audit = { record: jest.fn().mockResolvedValue({ id: "audit-export" }) };
      const service = new ContractReadService(prisma as never, visibility as never, audit as never);

      const expectedAmounts = (rows: Array<Record<string, unknown>>) =>
        Object.fromEntries(rows.map((row) => [row.contractNo, { amount: row.amount, amountYuan: row.amountYuan }]));

      const expected = {
        "HT-INC-001": { amount: "¥125000.5000", amountYuan: "125000.5000" },
        "HT-DEC-001": { amount: "¥180000.2500", amountYuan: "180000.2500" },
        "HT-PND-001": { amount: "¥150,000.00", amountYuan: "150000.00" },
        "HT-BASE-001": { amount: "¥50,000.00", amountYuan: "50000.00" },
        "HT-FW-001": { amount: "无固定总价", amountYuan: null }
      };

      const recent = await service.listRecent(20, ["p1"], { actorUserId: "u-staff", numericProtocol: "2" });
      expect(expectedAmounts(recent.rows)).toEqual(expected);
      expect(prisma.contractSignedChange.findMany).toHaveBeenCalledTimes(1);

      const lifecycle = await service.lifecycleLedger("formal_ledger", 1, 20, ["p1"], "u-staff", "2", {
        query: { sortField: "amountYuan", sortDirection: "desc" }
      });
      expect(expectedAmounts(lifecycle.rows)).toEqual(expected);
      // Sorted by post-change effective amount descending: 180000.25 > 150000 > 125000.5 > 50000 > null
      expect(lifecycle.rows.map((row) => row.contractNo)).toEqual([
        "HT-DEC-001",
        "HT-PND-001",
        "HT-INC-001",
        "HT-BASE-001",
        "HT-FW-001"
      ]);

      const workbench = await service.workbenchLedger("effective", 1, 20, ["p1"], "u-staff", "2");
      expect(expectedAmounts(workbench.rows)).toEqual(expected);

      const exported = await service.exportLedger(["p1"], "u-staff", { scope: "formal_ledger" }, "2");
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
      const sheet = workbook.getWorksheet("合同台账")!;
      const exportedByCode = new Map<string, { amountYuan: unknown; amountDisplay: unknown }>();
      for (let rowIndex = 2; rowIndex <= 6; rowIndex += 1) {
        const row = sheet.getRow(rowIndex);
        exportedByCode.set(String(row.getCell(1).value), {
          amountYuan: row.getCell(8).value,
          amountDisplay: row.getCell(9).value
        });
      }
      expect(exportedByCode.get("HT-INC-001")).toEqual({ amountYuan: 125000.5, amountDisplay: "¥125000.5000" });
      expect(exportedByCode.get("HT-DEC-001")).toEqual({ amountYuan: 180000.25, amountDisplay: "¥180000.2500" });
      expect(exportedByCode.get("HT-PND-001")).toEqual({ amountYuan: 150000, amountDisplay: "¥150,000.00" });
      expect(exportedByCode.get("HT-BASE-001")).toEqual({ amountYuan: 50000, amountDisplay: "¥50,000.00" });
      expect(exportedByCode.get("HT-FW-001")).toEqual({ amountYuan: "无固定总价", amountDisplay: "无固定总价" });

      // Also verify injected ContractEffectiveTaxService batch path takes precedence over direct table read
      const readEffectiveContractChangeAmounts = jest.fn().mockResolvedValue(
        new Map([
          ["v-increase", { effectiveAmountYuan: new Prisma.Decimal("130000.0000") }],
          ["v-decrease", { effectiveAmountYuan: new Prisma.Decimal("0.0000") }]
        ])
      );
      const prismaWithoutTableAccess = {
        ...prisma,
        contractSignedChange: {
          findMany: jest.fn().mockRejectedValue(new Error("42501 permission denied"))
        }
      };
      const injectedService = new ContractReadService(
        prismaWithoutTableAccess as never,
        visibility as never,
        audit as never,
        undefined,
        { readEffectiveContractChangeAmounts } as never
      );
      const injectedLedger = await injectedService.lifecycleLedger("formal_ledger", 1, 20, ["p1"], "u-staff", "2");
      expect(readEffectiveContractChangeAmounts).toHaveBeenCalledTimes(1);
      expect(prismaWithoutTableAccess.contractSignedChange.findMany).not.toHaveBeenCalled();
      expect(expectedAmounts(injectedLedger.rows)).toMatchObject({
        "HT-INC-001": { amount: "¥130000.0000", amountYuan: "130000.0000" },
        "HT-DEC-001": { amount: "¥0.0000", amountYuan: "0.0000" },
        "HT-BASE-001": { amount: "¥50,000.00", amountYuan: "50000.00" }
      });
    });

    it("formats other, legacy generic_contract, and direct_payment labels via canonicalContractTypeLabel", () => {
      const service = new ContractReadService({} as never);
      const label = (service as unknown as {
        contractTypePricingLabel(
          contractTypeKey: string | null | undefined,
          pricingNature?: string | null,
          settlementMode?: string | null
        ): string;
      }).contractTypePricingLabel.bind(service);
      expect(label("other", "fixed_total")).toBe("其他合同 · 固定总价");
      expect(label("other", "fixed_total", "direct_payment")).toBe("直接付款合同 · 固定总价");
      expect(label("general_direct_payment", "fixed_total")).toBe("直接付款合同 · 固定总价");
      expect(label("generic_contract", "fixed_total")).toBe("其他合同 · 固定总价");
      expect(label("generic_contract", "fixed_total", "direct_payment")).toBe("直接付款合同 · 固定总价");
      expect(label(null, "fixed_total")).toBe("未明确类型 · 固定总价");
    });

    it("computes per-row canCreatePayment across global comprehensive roles, project-scoped project_manager, and contract states", async () => {
      const now = new Date("2026-12-08T10:00:00.000Z");
      const contracts = [
        { id: "c-eff-a", projectId: "p-a", code: "HT-A-001", temporaryCode: null, name: "项目A有效材料合同", counterparty: "乙方A", ownerUserId: "u-owner", voidedAt: null, source: "system", contractTypeKey: "material_purchase", updatedAt: now },
        { id: "c-eff-b", projectId: "p-b", code: "HT-B-001", temporaryCode: null, name: "项目B有效通用合同", counterparty: "乙方B", ownerUserId: "u-owner", voidedAt: null, source: "system", contractTypeKey: "generic_contract", updatedAt: now },
        { id: "c-pending-a", projectId: "p-a", code: "HT-A-002", temporaryCode: null, name: "项目A审批中合同", counterparty: "乙方A2", ownerUserId: "u-owner", voidedAt: null, source: "system", contractTypeKey: "material_purchase", updatedAt: now },
        { id: "c-upward-a", projectId: "p-a", code: "HT-A-003", temporaryCode: null, name: "项目A对上合同", counterparty: "业主", ownerUserId: "u-owner", voidedAt: null, source: "system", contractTypeKey: "material_purchase", updatedAt: now },
        { id: "c-hist-unconfirmed", projectId: "p-a", code: "HT-A-004", temporaryCode: null, name: "未确认历史合同", counterparty: "乙方H1", ownerUserId: "u-owner", voidedAt: null, source: "historical_takeover", contractTypeKey: "material_purchase", updatedAt: now },
        { id: "c-hist-confirmed", projectId: "p-a", code: "HT-A-005", temporaryCode: null, name: "已确认历史合同", counterparty: "乙方H2", ownerUserId: "u-owner", voidedAt: null, source: "historical_takeover", contractTypeKey: "material_purchase", updatedAt: now }
      ];
      const versions = [
        { id: "v-eff-a", contractId: "c-eff-a", versionNo: 1, status: "effective", amountCents: 100000n, signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftRevision: 1, changeType: "original", updatedAt: now },
        { id: "v-eff-b", contractId: "c-eff-b", versionNo: 1, status: "effective", amountCents: 200000n, signingSubjectType: "affiliate", affiliateNameSnapshot: "施工企业", draftRevision: 1, changeType: "original", updatedAt: now },
        { id: "v-pending-a", contractId: "c-pending-a", versionNo: 1, status: "in_approval", amountCents: 100000n, signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftRevision: 1, changeType: "original", updatedAt: now },
        { id: "v-upward-a", contractId: "c-upward-a", versionNo: 1, status: "effective", amountCents: 300000n, signingSubjectType: "upward", companyEntityNameSnapshot: "我方公司", draftRevision: 1, changeType: "original", updatedAt: now },
        { id: "v-hist-unconfirmed", contractId: "c-hist-unconfirmed", versionNo: 1, status: "effective", amountCents: 50000n, signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftRevision: 1, changeType: "original", updatedAt: now },
        { id: "v-hist-confirmed", contractId: "c-hist-confirmed", versionNo: 1, status: "effective", amountCents: 60000n, signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftRevision: 1, changeType: "original", updatedAt: now }
      ];
      const makePrisma = () => ({
        contract: { findMany: jest.fn().mockResolvedValue(contracts) },
        contractVersion: { findMany: jest.fn().mockResolvedValue(versions) },
        paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p-a", name: "项目A" }, { id: "p-b", name: "项目B" }]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([
            { id: "tk-1", contractVersionId: "v-hist-unconfirmed", contractId: "c-hist-unconfirmed", projectId: "p-a", takeoverStatus: "confirmed", historicalBalanceConfirmedAt: null },
            { id: "tk-2", contractVersionId: "v-hist-confirmed", contractId: "c-hist-confirmed", projectId: "p-a", takeoverStatus: "confirmed", historicalBalanceConfirmedAt: now }
          ])
        }
      });
      const flagsById = (rows: Array<Record<string, unknown>>) =>
        Object.fromEntries(rows.map((row) => [String(row.contractId), row.canCreatePayment]));

      // 1. comprehensive_staff (global across both projects)
      const compStaffService = new ContractReadService(makePrisma() as never, {
        effectiveRoleKeysByProject: async () => new Map([["p-a", ["comprehensive_staff"]], ["p-b", ["comprehensive_staff"]]])
      } as never);
      const compStaffLedger = await compStaffService.lifecycleLedger("formal_ledger", 1, 20, ["p-a", "p-b"], "u-comp-staff");
      expect(flagsById(compStaffLedger.rows)).toEqual({
        "c-eff-a": true,
        "c-eff-b": true,
        "c-pending-a": false,
        "c-upward-a": false,
        "c-hist-unconfirmed": false,
        "c-hist-confirmed": true
      });

      // 2. comprehensive_director (global across both projects)
      const compDirService = new ContractReadService(makePrisma() as never, {
        effectiveRoleKeysByProject: async () => new Map([["p-a", ["comprehensive_director"]], ["p-b", ["comprehensive_director"]]])
      } as never);
      const compDirLedger = await compDirService.lifecycleLedger("formal_ledger", 1, 20, ["p-a", "p-b"], "u-comp-dir");
      expect(flagsById(compDirLedger.rows)).toEqual({
        "c-eff-a": true,
        "c-eff-b": true,
        "c-pending-a": false,
        "c-upward-a": false,
        "c-hist-unconfirmed": false,
        "c-hist-confirmed": true
      });

      // 3. project_manager on Project A only (finance_staff on Project B -> cannot create payment on Project B)
      const pmService = new ContractReadService(makePrisma() as never, {
        effectiveRoleKeysByProject: async () => new Map([["p-a", ["project_manager"]], ["p-b", ["finance_staff"]]])
      } as never);
      const pmLedger = await pmService.lifecycleLedger("formal_ledger", 1, 20, ["p-a", "p-b"], "u-pm");
      expect(flagsById(pmLedger.rows)).toEqual({
        "c-eff-a": true,
        "c-eff-b": false,
        "c-pending-a": false,
        "c-upward-a": false,
        "c-hist-unconfirmed": false,
        "c-hist-confirmed": true
      });

      // 4. listCreateOptions also blocks upward contracts from payment creation
      const optionsPrisma = {
        contract: { findMany: jest.fn().mockResolvedValue([contracts[0], contracts[3]]) },
        contractVersion: { findMany: jest.fn().mockResolvedValue([versions[0], versions[3]]) },
        contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const options = await new ContractReadService(optionsPrisma as never).listCreateOptions("p-a");
      expect(options.find((o) => o.contractId === "c-eff-a")?.canCreatePayment).toBe(true);
      expect(options.find((o) => o.contractId === "c-upward-a")).toMatchObject({
        canCreatePayment: false,
        paymentUnavailableReason: "对上合同不从付款工作台发起我方付款"
      });
    });

    it("exposes projectId, contractId, and scoped canCreatePayment on contract detail", async () => {
      const makeService = (roleKeys: string[], versionStatus = "effective", signingSubjectType = "our_company") => {
        const prisma = contractDetailDatabaseFixture();
        prisma.contract.findFirst.mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "幕墙分包单位",
          contractTypeKey: "professional_subcontract"
        });
        prisma.contractVersion.findMany.mockResolvedValue([
          {
            id: "contract-version-2",
            contractId: "contract-1",
            versionNo: 2,
            status: versionStatus,
            changeType: "change",
            amountCents: 98650000n,
            signingSubjectType,
            companyEntityNameSnapshot: "我方公司",
            draftRevision: 5,
            documentContentRevision: 2,
            documentContentFingerprint: "d".repeat(64),
            updatedAt: new Date("2026-12-08T09:00:00.000Z")
          }
        ]);
        const projectOnly = roleKeys.every((role) => role === "project_manager");
        const scopes = projectOnly
          ? { globalRoleKeys: [], projectRoleKeys: roleKeys }
          : { globalRoleKeys: roleKeys, projectRoleKeys: [] };
        const visibility = {
          effectiveRoleKeys: jest.fn().mockResolvedValue(roleKeys),
          effectiveRoleScopes: jest.fn().mockResolvedValue(scopes),
          effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue(scopes)
        };
        return new ContractReadService(prisma as never, visibility as never);
      };

      const compStaffDetail = await makeService(["comprehensive_staff"]).getDetail("HT-2026-009", ["project-1"], "u-staff");
      expect(compStaffDetail).toMatchObject({
        contractId: "contract-1",
        projectId: "project-1",
        canCreatePayment: true
      });

      const compDirDetail = await makeService(["comprehensive_director"]).getDetail("HT-2026-009", ["project-1"], "u-dir");
      expect(compDirDetail.canCreatePayment).toBe(true);

      const pmDetail = await makeService(["project_manager"]).getDetail("HT-2026-009", ["project-1"], "u-pm");
      expect(pmDetail.canCreatePayment).toBe(true);

      const financeDetail = await makeService(["finance_staff"]).getDetail("HT-2026-009", ["project-1"], "u-fin");
      expect(financeDetail.canCreatePayment).toBe(false);

      const nonEffectiveDetail = await makeService(["comprehensive_staff"], "in_approval").getDetail("HT-2026-009", ["project-1"], "u-staff");
      expect(nonEffectiveDetail.canCreatePayment).toBe(false);

      const upwardDetail = await makeService(["comprehensive_staff"], "effective", "upward").getDetail("HT-2026-009", ["project-1"], "u-staff");
      expect(upwardDetail.canCreatePayment).toBe(false);
    });

    it("blocks payments/advances and resolves signingParty from historicalUpwardAuthority for Option A simple-upward takeovers (#682)", async () => {
      const now = new Date("2026-12-10T10:00:00.000Z");
      const upwardDraftData = {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: {
          companyEntityId: "company-1",
          companyEntityVersionId: "company-v1",
          companyName: "我方参与公司",
          affiliate: {
            assignmentId: "aff-1",
            businessPartyVersionId: "bp-v1",
            name: "施工企业甲"
          }
        }
      };
      const contract = {
        id: "c-simple-upward",
        projectId: "p-a",
        code: "DS-2026-001",
        temporaryCode: null,
        name: "对上简易历史接管合同",
        counterparty: "我方参与公司",
        ownerUserId: "u-owner",
        voidedAt: null,
        source: "historical_takeover",
        contractTypeKey: "professional_subcontract",
        updatedAt: now
      };
      const version = {
        id: "v-simple-upward",
        contractId: "c-simple-upward",
        versionNo: 1,
        status: "effective",
        amountCents: 50000000n,
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityVersionId: "company-v1",
        companyEntityNameSnapshot: "我方参与公司",
        affiliateNameSnapshot: null,
        settlementMode: "settlement_required",
        draftData: upwardDraftData,
        draftRevision: 1,
        changeType: "original",
        updatedAt: now
      };
      const takeover = {
        id: "tk-upward-1",
        contractVersionId: "v-simple-upward",
        contractId: "c-simple-upward",
        projectId: "p-a",
        takeoverLevel: "A",
        takeoverStatus: "confirmed",
        historicalBalanceConfirmedAt: now,
        balanceSourceSummary: "财务已核对"
      };

      const ledgerPrisma = {
        contract: { findMany: jest.fn().mockResolvedValue([contract]) },
        contractVersion: { findMany: jest.fn().mockResolvedValue([version]) },
        paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p-a", name: "项目A" }]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersionAuthorizationLink: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findMany: jest.fn().mockResolvedValue([takeover]) }
      };
      const service = new ContractReadService(ledgerPrisma as never, {
        effectiveRoleKeysByProject: async () => new Map([["p-a", ["comprehensive_staff"]]])
      } as never);

      const ledger = await service.lifecycleLedger("formal_ledger", 1, 20, ["p-a"], "u-staff");
      expect(ledger.rows[0]).toMatchObject({
        contractId: "c-simple-upward",
        contractRelationshipLabel: "对上（施工企业—我方）",
        signingParty: "施工企业甲",
        canCreatePayment: false
      });

      const optionsPrisma = {
        contract: { findMany: jest.fn().mockResolvedValue([contract]) },
        contractVersion: { findMany: jest.fn().mockResolvedValue([version]) },
        contractTakeover: { findMany: jest.fn().mockResolvedValue([takeover]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const options = await new ContractReadService(optionsPrisma as never).listCreateOptions("p-a");
      expect(options[0]).toMatchObject({
        contractId: "c-simple-upward",
        canCreatePayment: false,
        paymentUnavailableReason: "对上合同不从付款工作台发起我方付款"
      });
      expect(options[0].sourceLabel).toContain("对上（施工企业—我方 · 历史接管");
      expect(options[0].canApplyContractAdvance).toBeUndefined();
      expect(options[0].paymentSubjectType).toBeUndefined();

      const detailPrisma = contractDetailDatabaseFixture();
      detailPrisma.contract.findFirst.mockResolvedValue(contract);
      detailPrisma.contractVersion.findMany.mockResolvedValue([version]);
      const detailService = new ContractReadService(detailPrisma as never, {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["comprehensive_staff"]),
        effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["comprehensive_staff"], projectRoleKeys: [] }),
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({ globalRoleKeys: ["comprehensive_staff"], projectRoleKeys: [] })
      } as never);
      const detail = await detailService.getDetail("DS-2026-001", ["p-a"], "u-staff");
      expect(detail.canCreatePayment).toBe(false);
    });

    it("populates funds tab settlementRows from historical opening + confirmed SignedContractSettlement and computes conservativeAvailableCents accurately", async () => {
      const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
      const reviewedAt = new Date("2026-08-15T00:00:00.000Z");
      const prisma = {
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-hist-signed",
            projectId: "proj-1",
            code: "HT-2026-099",
            name: "精装分包合同",
            counterparty: "精装分包单位",
            source: "historical_takeover"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-99",
              contractId: "c-hist-signed",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              amountCents: 100_000_000n,
              updatedAt: confirmedAt
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-99", versionNo: 1, status: "effective" })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "scs-1",
              number: "YSJS-2026-009",
              amountYuan: new Prisma.Decimal("50000.0000"),
              confirmationNo: 1n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-99",
            contractId: "c-hist-signed",
            contractVersionId: "ver-99",
            paymentTermsVersionId: "terms-99",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: confirmedAt,
            historicalSettledCents: 12_000_000n, // ¥120,000.00
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 7_000_000n, // ¥70,000.00
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        }
      };

      const detail = await new ContractReadService(prisma as never).getDetail("HT-2026-099");
      expect(detail.settlementPayment.settlementRows).toEqual([
        expect.objectContaining({
          settlementNo: "HT-2026-099 · 历史期初",
          currentAmount: "¥120,000.00",
          cumulativeBeforeAmount: "¥0.00",
          cumulativeAfterAmount: "¥120,000.00",
          detailPath: "/历史合同接管?projectId=proj-1&takeoverId=tk-99"
        }),
        expect.objectContaining({
          settlementNo: "YSJS-2026-009",
          currentAmount: "¥50,000.00",
          cumulativeBeforeAmount: "¥120,000.00",
          cumulativeAfterAmount: "¥170,000.00",
          detailPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=scs-1"
        })
      ]);
      // 保守可申请余额 = (120k 历史期初 + 50k 已签结算) - 70k 历史已付 = ¥100,000.00
      expect(detail.settlementPayment.summary).toEqual(
        expect.arrayContaining([
          { label: "累计生效结算", value: "¥170,000.00", tone: "success" },
          { label: "系统内累计生效结算", value: "¥50,000.00", tone: "default" },
          { label: "历史累计生效结算", value: "¥120,000.00", tone: "success" },
          { label: "保守可申请余额", value: "¥100,000.00", tone: "warning" }
        ])
      );
    });

    it("allows comprehensive_staff to view confirmed SignedContractSettlement in funds tab and masks raw HT-OPEN-* in paymentRows while isolating super_admin", async () => {
      const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
      const reviewedAt = new Date("2026-08-15T00:00:00.000Z");
      const prisma = {
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-hist-admin",
            projectId: "proj-1",
            code: "HT-2026-108",
            name: "消防安装合同",
            counterparty: "消防分包单位",
            source: "historical_takeover"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-108",
              contractId: "c-hist-admin",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              amountCents: 100_000_000n,
              updatedAt: confirmedAt
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-108", versionNo: 1, status: "effective" })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "set-open-108",
              code: "HT-OPEN-tk-108",
              periodLabel: "历史期初",
              status: "effective",
              amountCents: 12_000_000n,
              payableAmountCents: 12_000_000n,
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-108",
              updatedAt: confirmedAt
            }
          ])
        },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "scs-108",
              number: "YSJS-2026-108",
              amountYuan: new Prisma.Decimal("20000.0000"),
              confirmationNo: 1n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pr-108",
              code: "FK-2026-108",
              settlementId: "set-open-108",
              sourceType: "settlement",
              status: "paid",
              requestedAmountCents: 1_000_000n,
              approvedAmountCents: 1_000_000n,
              paidAmountCents: 1_000_000n
            }
          ])
        },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-108",
            contractId: "c-hist-admin",
            contractVersionId: "ver-108",
            paymentTermsVersionId: "terms-108",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: confirmedAt,
            historicalSettledCents: 12_000_000n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        }
      };
      const visibility = {
        effectiveRoleKeysByProject: jest
          .fn()
          .mockResolvedValue(new Map([["proj-1", ["comprehensive_staff"]]])),
        effectiveRoleScopes: jest
          .fn()
          .mockResolvedValue({ globalRoleKeys: ["comprehensive_staff"], projectRoleKeys: [] })
      };

      const detail = await new ContractReadService(
        prisma as never,
        visibility as never
      ).getDetail("HT-2026-108", ["proj-1"], "u-staff");

      expect(detail.settlementPayment.settlementRows.map((r) => r.settlementNo)).toEqual([
        "HT-2026-108 · 历史期初",
        "YSJS-2026-108"
      ]);
      // Even when a PaymentRequest links to the opening settlement, never expose raw HT-OPEN-*
      const paymentRow = detail.settlementPayment.paymentRows.find((r) => r.paymentNo === "FK-2026-108");
      if (paymentRow) {
        expect(paymentRow.settlementNo).toBe("HT-2026-108 · 历史期初");
      }
    });

    it("applies SignedContractSettlement retention/deductions to payable summary and exposes invoice totals & counterpartyName for Wave 2", async () => {
      const reviewedAt = new Date("2026-09-15T00:00:00.000Z");
      const prisma = {
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-w2-detail",
            projectId: "proj-1",
            code: "HT-2026-W2",
            name: "幕墙专业分包合同",
            counterparty: "成都幕墙工程有限公司",
            source: "normal"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-w2",
              contractId: "c-w2-detail",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              amountCents: 200_000_00n,
              updatedAt: reviewedAt
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-w2", versionNo: 1, status: "effective" })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "scs-w2",
              number: "YSJS-2026-W2",
              settlementCategory: "final",
              grossAmountYuan: new Prisma.Decimal("105000.0000"),
              deductionAmountYuan: new Prisma.Decimal("5000.0000"),
              amountYuan: new Prisma.Decimal("100000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("8000.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("92000.0000"),
              confirmationNo: 1n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pr-w2",
              code: "FK-2026-W2",
              settlementId: null,
              sourceType: "signed_settlement",
              status: "paid",
              requestedAmountCents: 50_000_00n,
              approvedAmountCents: 50_000_00n,
              paidAmountCents: 50_000_00n,
              updatedAt: reviewedAt
            }
          ])
        },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "exec-w2",
              paymentRequestId: "pr-w2",
              amountCents: 50_000_00n,
              paidAt: reviewedAt,
              voucherFileId: null
            }
          ])
        },
        registeredPaymentVoucher: { findUnique: jest.fn().mockResolvedValue(null) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([
            { id: "tk-w2", contractId: "c-w2-detail", historicalInvoicedCents: 15_000_00n }
          ])
        },
        contractInvoiceReceipt: {
          findMany: jest.fn().mockResolvedValue([
            { contractId: "c-w2-detail", entryKind: "receipt", amountCents: 30_000_00n }
          ])
        },
        invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const detail = await new ContractReadService(prisma as never).getDetail("HT-2026-W2");
      expect(detail.counterpartyName).toBe("成都幕墙工程有限公司");
      expect(detail.settlementPayment.settledTotalCents).toBe("10000000");
      expect(detail.settlementPayment.paidTotalCents).toBe("5000000");
      expect(detail.settlementPayment.invoicedTotalCents).toBe("4500000");
      expect(detail.settlementPayment.settlementRows).toEqual([
        expect.objectContaining({
          settlementNo: "YSJS-2026-W2",
          period: "已签最终结算",
          currentAmount: "¥100,000.00",
          deductionAmount: "¥5,000.00",
          retentionWithheldAmount: "¥8,000.00",
          payableAmount: "¥92,000.00"
        })
      ]);
      // 保守可申请余额 = 92,000 (deducting 8,000 retention!) - 50,000 paid = 42,000.00
      expect(detail.settlementPayment.summary).toEqual(
        expect.arrayContaining([
          { label: "累计生效结算", value: "¥100,000.00", tone: "success" },
          { label: "质保金扣留", value: "¥8,000.00", tone: "warning" },
          { label: "应付款总额", value: "¥92,000.00", tone: "default" },
          { label: "结算扣款", value: "¥5,000.00", tone: "default" },
          { label: "累计已收票", value: "¥45,000.00", tone: "default" },
          { label: "保守可申请余额", value: "¥42,000.00", tone: "warning" }
        ])
      );
    });
  });

  describe("lifecycleLedger 4-view server-side filtering", () => {
    function buildFourViewFixture() {
      const contracts = [
        {
          id: "c-formal-p1",
          code: "HT-2026-F1",
          temporaryCode: null,
          name: "钢材正式合同",
          projectId: "p1",
          counterparty: "晋宁德和建材",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-10T02:00:00.000Z")
        },
        {
          id: "c-formal-p2",
          code: "HT-2026-F2",
          temporaryCode: null,
          name: "商混正式合同",
          projectId: "p2",
          counterparty: "云南檀筑经贸",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-20T02:00:00.000Z")
        },
        {
          id: "c-draft-p1",
          code: null,
          temporaryCode: "DRAFT-P1",
          name: "模板草稿合同",
          projectId: "p1",
          counterparty: "顺达模板",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-11T02:00:00.000Z")
        },
        {
          id: "c-draft-p2",
          code: null,
          temporaryCode: "DRAFT-P2",
          name: "劳务草稿合同",
          projectId: "p2",
          counterparty: "建安劳务",
          contractTypeKey: "labor_subcontract",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-21T02:00:00.000Z")
        },
        {
          id: "c-draft-other",
          code: null,
          temporaryCode: "DRAFT-OTHER",
          name: "他人草稿合同",
          projectId: "p1",
          counterparty: "隐私相对方",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-other",
          voidedAt: null,
          updatedAt: new Date("2026-07-12T02:00:00.000Z")
        },
        {
          id: "c-returned-p1",
          code: null,
          temporaryCode: "RET-P1",
          name: "退回重改幕墙合同",
          projectId: "p1",
          counterparty: "鑫达幕墙",
          contractTypeKey: "professional_subcontract",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-15T02:00:00.000Z")
        },
        {
          id: "c-ended-p1",
          code: null,
          temporaryCode: "END-P1",
          name: "已放弃钢构合同",
          projectId: "p1",
          counterparty: "宏盛钢构",
          contractTypeKey: "professional_subcontract",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-18T02:00:00.000Z")
        },
        {
          id: "c-ended-p2",
          code: null,
          temporaryCode: "END-P2",
          name: "已放弃租赁合同",
          projectId: "p2",
          counterparty: "恒通租赁",
          contractTypeKey: "equipment_lease",
          ownerUserId: "u-owner",
          voidedAt: null,
          updatedAt: new Date("2026-07-25T02:00:00.000Z")
        }
      ];
      const baseVersion = (
        id: string,
        contractId: string,
        status: string,
        updatedAt: Date,
        extra: Record<string, unknown> = {}
      ) => ({
        id,
        contractId,
        versionNo: 1,
        changeType: "original",
        status,
        amountCents: 100_000n,
        amountYuan: new Prisma.Decimal("1000.0000"),
        numericProtocolVersion: 2,
        signingSubjectType: "our_company",
        companyEntityNameSnapshot: "云南建工",
        affiliateNameSnapshot: null,
        draftRevision: 1,
        firstSubmittedAt: status === "draft" ? null : updatedAt,
        effectiveAt: status === "effective" ? updatedAt : null,
        abandonedAt: status === "abandoned" ? updatedAt : null,
        abandonedByUserId: status === "abandoned" ? "u-owner" : null,
        abandonReason: status === "abandoned" ? "业主取消" : null,
        updatedAt,
        draftData: {},
        ...extra
      });
      const versions = [
        baseVersion("v-formal-p1", "c-formal-p1", "effective", contracts[0].updatedAt),
        baseVersion("v-formal-p2", "c-formal-p2", "effective", contracts[1].updatedAt),
        baseVersion("v-draft-p1", "c-draft-p1", "draft", contracts[2].updatedAt),
        baseVersion("v-draft-p2", "c-draft-p2", "draft", contracts[3].updatedAt),
        baseVersion("v-draft-other", "c-draft-other", "draft", contracts[4].updatedAt),
        baseVersion("v-returned-p1", "c-returned-p1", "draft", contracts[5].updatedAt, {
          firstSubmittedAt: new Date("2026-07-14T02:00:00.000Z")
        }),
        baseVersion("v-ended-p1", "c-ended-p1", "abandoned", contracts[6].updatedAt),
        baseVersion("v-ended-p2", "c-ended-p2", "abandoned", contracts[7].updatedAt)
      ];
      const prisma = {
        contract: {
          findMany: jest.fn(({ where }: { where: { projectId: { in: string[] } } }) =>
            Promise.resolve(contracts.filter((c) => where.projectId.in.includes(c.projectId)))
          )
        },
        contractVersion: {
          findMany: jest.fn(({ where }: { where: { contractId: { in: string[] } } }) =>
            Promise.resolve(versions.filter((v) => where.contractId.in.includes(v.contractId)))
          )
        },
        paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
        project: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p1", name: "西山项目" },
            { id: "p2", name: "草海项目" }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-owner", name: "王经办" },
            { id: "u-other", name: "赵他人" }
          ])
        },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
        contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeoverRecord: { findMany: jest.fn().mockResolvedValue([]) },
        contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
      };
      return { prisma };
    }

    it("filters formal_ledger, my_drafts, returned_for_revision, and ended on the server while keeping full summary counts and visibility boundaries", async () => {
      const { prisma } = buildFourViewFixture();
      const visibility = {
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
          new Map([
            ["p1", ["contract_staff"]],
            ["p2", ["contract_staff"]]
          ])
        )
      };
      const service = new ContractReadService(prisma as never, visibility as never);

      // 1. my_drafts: filter by projectId + keyword (case-insensitive) + exact status enum
      const draftsFiltered = await service.lifecycleLedger(
        "my_drafts",
        1,
        20,
        ["p1", "p2"],
        "u-owner",
        "2",
        {
          query: {
            projectId: "p2",
            keyword: "draft-p2",
            status: "draft",
            sortDirection: "desc"
          }
        }
      );
      expect(draftsFiltered.rows.map((r) => r.contractNo)).toEqual(["DRAFT-P2"]);
      expect(draftsFiltered.meta).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
      expect(draftsFiltered.summary.my_drafts).toBe(2);
      expect(draftsFiltered.filteredSummary?.my_drafts).toBe(1);
      expect(draftsFiltered.filteredSummary?.formal_ledger).toBe(0);

      // Other user's private draft is never leaked even when targeted by keyword
      const privateDraftProbe = await service.lifecycleLedger(
        "my_drafts",
        1,
        20,
        ["p1", "p2"],
        "u-owner",
        "2",
        { query: { keyword: "DRAFT-OTHER", sortDirection: "desc" } }
      );
      expect(privateDraftProbe.rows).toEqual([]);

      // 2. returned_for_revision: filter by exact status enum & initiatorName keyword + B15 subtitle accuracy
      const returnedFiltered = await service.lifecycleLedger(
        "returned_for_revision",
        1,
        20,
        ["p1", "p2"],
        "u-owner",
        "2",
        {
          query: {
            status: "draft",
            keyword: "王经办",
            sortDirection: "desc"
          }
        }
      );
      expect(returnedFiltered.rows.map((r) => r.contractNo)).toEqual(["RET-P1"]);
      expect(returnedFiltered.rows[0]).toMatchObject({
        currentHandlerSubtitle: "已退回待修改"
      });
      expect(returnedFiltered.meta.total).toBe(1);
      expect(returnedFiltered.summary.returned_for_revision).toBe(1);
      expect(returnedFiltered.filteredSummary?.returned_for_revision).toBe(1);

      // 3. ended: filter by dateFrom/dateTo + sort + pagination + B15 terminal handler empty
      const endedDateFiltered = await service.lifecycleLedger(
        "ended",
        1,
        20,
        ["p1", "p2"],
        "u-owner",
        "2",
        {
          query: {
            dateFrom: "2026-07-20",
            dateTo: "2026-07-31",
            status: "abandoned",
            sortDirection: "desc"
          }
        }
      );
      expect(endedDateFiltered.rows.map((r) => r.contractNo)).toEqual(["END-P2"]);
      expect(endedDateFiltered.rows[0]).toMatchObject({
        currentHandlerNames: [],
        currentHandlerSubtitle: "已放弃（已结束）"
      });
      expect(endedDateFiltered.summary.ended).toBe(2);
      expect(endedDateFiltered.filteredSummary?.ended).toBe(1);

      // 4. formal_ledger: filter by legacy Chinese status label AND exact status code, plus invisible projectId fails closed
      const formalByCode = await service.lifecycleLedger(
        "formal_ledger",
        1,
        20,
        ["p1", "p2"],
        "u-owner",
        "2",
        { query: { status: "effective", sortField: "contractNo", sortDirection: "asc" } }
      );
      expect(formalByCode.rows.map((r) => r.contractNo)).toEqual(["HT-2026-F1", "HT-2026-F2"]);

      const invisibleProject = await service.lifecycleLedger(
        "formal_ledger",
        1,
        20,
        ["p1"],
        "u-owner",
        "2",
        { query: { projectId: "p2", sortDirection: "desc" } }
      );
      expect(invisibleProject.rows).toEqual([]);
      expect(invisibleProject.meta.total).toBe(0);
    });

    it("isolates pure employee from formal_ledger contracts regardless of projectId or keyword filter", async () => {
      const { prisma } = buildFourViewFixture();
      const visibility = {
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
          new Map([
            ["p1", ["employee"]],
            ["p2", ["employee"]]
          ])
        )
      };
      const service = new ContractReadService(prisma as never, visibility as never);

      const filtered = await service.lifecycleLedger(
        "formal_ledger",
        1,
        20,
        ["p1", "p2"],
        "u-emp",
        "2",
        { query: { projectId: "p2", keyword: "商混", sortDirection: "desc" } }
      );

      expect(filtered.rows).toHaveLength(0);
    });

    it("enforces visibleProjectIds and project action role in listCreateOptions and per-project export role in exportLedger (P1-1, P1-8)", async () => {
      jest.useRealTimers();
      const visibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["project-a"]),
        effectiveRoleKeys: jest.fn(async (_userId: string, projectId: string) =>
          projectId === "project-a" ? ["employee"] : []
        ),
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
          new Map([
            ["project-a", ["contract_staff"]],
            ["project-b", ["project_manager"]]
          ])
        )
      };
      const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
      const prisma = { contract: { findMany: jest.fn().mockResolvedValue([]) } };
      const service = new ContractReadService(prisma as never, visibility as never, audit as never);

      await expect(
        service.listCreateOptions("project-b", {
          actorUserId: "user-1",
          requiredAction: "settlement.create"
        })
      ).rejects.toThrow("当前账号无权查看该项目的合同业务选单");

      await expect(
        service.listCreateOptions("project-a", {
          actorUserId: "user-1",
          requiredAction: "settlement.create"
        })
      ).rejects.toThrow("当前账号缺少查看该项目业务选单所需的岗位权限");

      const listRecentSpy = jest.spyOn(service, "listRecent").mockResolvedValue({
        rows: [],
        summary: { total: 0, inApproval: 0, pendingSeal: 0, pendingArchive: 0, effective: 0 }
      });
      await service.exportLedger(["project-a", "project-b"], "user-1");
      expect(listRecentSpy).toHaveBeenCalledWith(undefined, ["project-a"], {
        unbounded: true,
        actorUserId: "user-1"
      });
    });

    it("unifies cumulativePaidCents & opening payment row with net historical advance and nets execution refunds/corrections", async () => {
      const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
      const prisma = {
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-net-1",
            projectId: "proj-1",
            code: "HT-NET-001",
            name: "净实付校验合同",
            counterparty: "供应商甲",
            source: "historical_takeover"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-net-1",
              contractId: "c-net-1",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              amountCents: 100_000_000n,
              updatedAt: confirmedAt
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-1", versionNo: 1, status: "effective" })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "set-1",
              code: "JS-NET-001",
              periodLabel: "第1期",
              status: "effective",
              amountCents: 20_000_000n,
              payableAmountCents: 20_000_000n,
              sourceType: "system",
              sourceTakeoverId: null,
              updatedAt: confirmedAt
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pr-1",
              code: "FK-NET-001",
              settlementId: "set-1",
              sourceType: "settlement",
              status: "partially_paid",
              requestedAmountCents: 10_000_000n,
              approvedAmountCents: 10_000_000n,
              paidAmountCents: 7_000_000n,
              remainingWithdrawnCents: 0n,
              updatedAt: confirmedAt
            }
          ])
        },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "exec-1",
              paymentRequestId: "pr-1",
              amountCents: 10_000_000n,
              paidAt: confirmedAt,
              voucherFileId: "v-1"
            }
          ])
        },
        paymentExecutionRefund: {
          findMany: jest.fn().mockResolvedValue([
            { paymentExecutionId: "exec-1", paymentRequestId: "pr-1", amountCents: 2_000_000n }
          ])
        },
        paymentExecutionCorrection: {
          findMany: jest.fn().mockResolvedValue([
            { paymentExecutionId: "exec-1", paymentRequestId: "pr-1", amountDeltaCents: -1_000_000n }
          ])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-net-1",
            contractId: "c-net-1",
            contractVersionId: "ver-net-1",
            paymentTermsVersionId: "terms-1",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: confirmedAt,
            historicalSettledCents: 20_000_000n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 5_000_000n,
            historicalProxyPaidCents: 1_500_000n,
            historicalAdvancePaidCents: 4_000_000n,
            historicalAdvanceDeductedCents: 1_000_000n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        }
      };

      const detail = await new ContractReadService(prisma as never).getDetail("HT-NET-001");
      // exec net = 100k - 20k refund - 10k correction = 70k
      // P0-5: historical opening displayed = 50k paid + 40k full advance + 15k proxy = 105k
      // cumulativePaidCents = 70k + 105k = 175k
      expect(detail.settlementPayment.paymentRows[0]).toMatchObject({
        id: "historical-opening-paid-tk-net-1",
        paidAmount: "¥105,000.00"
      });
      expect(detail.settlementPayment.paymentRows[1]).toMatchObject({
        paymentNo: "FK-NET-001",
        paidAmount: "¥70,000.00"
      });
      expect(detail.settlementPayment.summary).toEqual(
        expect.arrayContaining([
          { label: "系统内已实付", value: "¥70,000.00", tone: "success" },
          { label: "历史已实付", value: "¥50,000.00", tone: "success" },
          { label: "累计已支付", value: "¥175,000.00", tone: "success" }
        ])
      );
    });

    it("deducts projectProxyPayment in listCreateOptions and aligns contractAmountYuan with formatContractAmount for uncapped/unlimited", async () => {
      const prisma = {
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-1",
              projectId: "p-1",
              code: "HT-PROXY-1",
              name: "代付扣额测试",
              counterparty: "供应商",
              contractTypeKey: "material_purchase",
              source: "system"
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-1",
              contractId: "c-1",
              versionNo: 1,
              status: "effective",
              amountCents: 100_000n,
              signingSubjectType: "our_company",
              settlementMode: "settlement_required",
              amountLimitType: "capped",
              numericProtocolVersion: 1,
              draftData: null
            }
          ])
        },
        contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "s-1",
              contractId: "c-1",
              code: "JS-1",
              periodLabel: "第1期",
              status: "effective",
              amountCents: 10_000n,
              payableAmountCents: 10_000n,
              paidAmountCents: 0n
            }
          ])
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([
            { settlementId: "s-1", amountCents: 10_000n }
          ])
        }
      };

      const service = new ContractReadService(prisma as never);
      const options = await service.listCreateOptions("p-1");
      expect(options[0].settlements[0].canCreatePayment).toBe(false);
      expect(options[0].settlements[0].unavailableReason).toContain("已全部申请完毕");

      const internals = service as unknown as {
        contractAmountYuan: (v: Record<string, unknown>) => string | null;
        formatContractAmount: (v: Record<string, unknown>) => string;
      };
      for (const variant of [
        { amountCents: 0n, amountLimitType: "uncapped", pricingNature: "fixed_total" },
        { amountCents: 0n, amountLimitType: "unlimited", pricingNature: "unit_price" }
      ]) {
        expect(internals.formatContractAmount(variant)).toBe("无固定总价");
        expect(internals.contractAmountYuan(variant)).toBeNull();
      }
    });

    it("populates real owner applicantName in contract detail, removes remind_approval, and omits non-approver noise from disabledReasons", async () => {
      const updatedAt = new Date("2026-12-24T04:00:00.000Z");
      const prisma = {
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "con-real-1",
            projectId: "proj-1",
            source: "system",
            code: "HT-2026-300",
            temporaryCode: null,
            name: "消防工程分包合同",
            counterparty: "安泰消防工程有限公司",
            ownerUserId: "u-owner-1",
            contractTypeKey: "subcontract",
            voidedAt: null,
            createdAt: updatedAt,
            updatedAt
          })
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "星城三期项目" })
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cv-real-1",
              contractId: "con-real-1",
              versionNo: 1,
              changeType: "initial",
              status: "in_approval",
              amountCents: 1_200_000n,
              amountLimitType: "fixed",
              invoiceType: "vat_special",
              defaultTaxRatePercent: "9",
              numericProtocolVersion: 1,
              draftRevision: 1,
              documentContentRevision: 1,
              documentContentFingerprint: "fp-1",
              draftData: null,
              createdAt: updatedAt,
              updatedAt
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ptv-1",
            versionNo: 1,
            status: "effective",
            contractId: "con-real-1",
            contractVersionId: "cv-real-1",
            originalText: "按进度付款"
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
        contractV2ArchiveReview: { findMany: jest.fn().mockResolvedValue([]) },
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-con-1",
            businessType: "contract_version",
            businessId: "cv-real-1",
            flowType: "contract.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            applicantUserId: "u-owner-1",
            frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }],
            createdAt: updatedAt,
            updatedAt
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "inst-con-1",
              businessType: "contract_version",
              businessId: "cv-real-1",
              flowType: "contract.approve",
              status: "in_progress",
              currentNodeIndex: 0,
              applicantUserId: "u-owner-1",
              frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }],
              createdAt: updatedAt,
              updatedAt
            }
          ])
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "u-owner-1", name: "王合同" }),
          findMany: jest.fn().mockResolvedValue([{ id: "u-owner-1", name: "王合同" }])
        }
      };
      const visibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
      };
      const service = new ContractReadService(prisma as never, visibility as never);
      const detail = await service.getDetail("con-real-1", undefined, "u-owner-1");

      expect(detail.applicantName).toBe("王合同");
      expect(detail.baseInfo).toContainEqual({ label: "创建人", value: "王合同" });
      expect(detail.availableActions.some((a) => a.key === "remind_approval")).toBe(false);
      expect(detail.disabledReasons).toEqual([]);
    });

    it("blocks upward contracts (V2 upward, #682 Option A, and v2 changed historical upward via takeover root fallback) from both payment and settlement in listCreateOptions and excludes bridged supplement carriers", async () => {
      const now = new Date("2026-12-25T10:00:00.000Z");
      const optionAUpwardDraft = {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: {
          companyEntityId: "company-1",
          companyEntityVersionId: "company-v1",
          companyName: "我方参与公司",
          affiliate: {
            assignmentId: "aff-1",
            businessPartyVersionId: "bp-v1",
            name: "施工企业甲"
          }
        }
      };
      const contracts = [
        {
          id: "c-v2-upward",
          projectId: "p-1",
          code: "HT-DS-V2",
          temporaryCode: null,
          name: "原生对上合同",
          counterparty: "施工企业甲",
          contractTypeKey: "professional_subcontract",
          source: "system",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-opt-a",
          projectId: "p-1",
          code: "HT-DS-OPTA",
          temporaryCode: null,
          name: "历史接管对上 Option A",
          counterparty: "我方参与公司",
          contractTypeKey: "professional_subcontract",
          source: "historical_takeover",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-hist-v2",
          projectId: "p-1",
          code: "HT-DS-HIST-V2",
          temporaryCode: null,
          name: "历史接管对上变更v2",
          counterparty: "我方参与公司",
          contractTypeKey: "professional_subcontract",
          source: "historical_takeover",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-bridged-carrier",
          projectId: "p-1",
          code: "HT-SUPP-CARRIER",
          temporaryCode: null,
          name: "已归并补充协议载体壳合同",
          counterparty: "供应商乙",
          contractTypeKey: "change_supplement",
          source: "system",
          voidedAt: null,
          updatedAt: now
        },
        {
          id: "c-downstream",
          projectId: "p-1",
          code: "HT-DOWN-1",
          temporaryCode: null,
          name: "正常下游采购合同",
          counterparty: "供应商丙",
          contractTypeKey: "material_purchase",
          source: "system",
          voidedAt: null,
          updatedAt: now
        }
      ];

      const versions = [
        {
          id: "v-v2-upward",
          contractId: "c-v2-upward",
          versionNo: 1,
          status: "effective",
          amountCents: 100_000n,
          signingSubjectType: "upward",
          settlementMode: "settlement_required",
          draftData: null
        },
        {
          id: "v-opt-a-1",
          contractId: "c-opt-a",
          versionNo: 1,
          status: "effective",
          amountCents: 200_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: optionAUpwardDraft
        },
        // v2 effective version whose draftData was stripped of upward markers by legacy change flow
        {
          id: "v-hist-v2-2",
          contractId: "c-hist-v2",
          versionNo: 2,
          status: "effective",
          amountCents: 300_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: { changeReason: "补充工程量" }
        },
        {
          id: "v-hist-v2-1",
          contractId: "c-hist-v2",
          versionNo: 1,
          status: "superseded",
          amountCents: 250_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: optionAUpwardDraft
        },
        {
          id: "v-bridged-1",
          contractId: "c-bridged-carrier",
          versionNo: 1,
          status: "effective",
          amountCents: 50_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: {
            simpleOriginalContractConvergence: {
              originalContractId: "c-downstream",
              originalVersionId: "v-downstream-1",
              signedChangeId: "sc-1"
            }
          }
        },
        {
          id: "v-downstream-1",
          contractId: "c-downstream",
          versionNo: 1,
          status: "effective",
          amountCents: 500_000n,
          signingSubjectType: "our_company",
          settlementMode: "settlement_required",
          draftData: null
        }
      ];

      const takeovers = [
        {
          contractId: "c-opt-a",
          contractVersionId: "v-opt-a-1",
          takeoverLevel: "A",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: now,
          balanceSourceSummary: "财务已核对"
        },
        {
          contractId: "c-hist-v2",
          contractVersionId: "v-hist-v2-1",
          takeoverLevel: "A",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: now,
          balanceSourceSummary: "财务已核对"
        }
      ];

      const prisma = {
        contract: { findMany: jest.fn().mockResolvedValue(contracts) },
        contractVersion: {
          findMany: jest.fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
            if (args?.where?.id?.in) {
              return versions.filter((v) => args.where!.id!.in!.includes(v.id));
            }
            return versions;
          })
        },
        contractTakeover: { findMany: jest.fn().mockResolvedValue(takeovers) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const options = await new ContractReadService(prisma as never).listCreateOptions("p-1");

      // Bridged supplement carrier shell contract must be completely excluded
      expect(options.find((o) => o.contractId === "c-bridged-carrier")).toBeUndefined();
      expect(options.map((o) => o.contractId)).toEqual([
        "c-v2-upward",
        "c-opt-a",
        "c-hist-v2",
        "c-downstream"
      ]);

      for (const upwardId of ["c-v2-upward", "c-opt-a", "c-hist-v2"]) {
        const option = options.find((o) => o.contractId === upwardId);
        expect(option).toMatchObject({
          contractId: upwardId,
          canCreatePayment: false,
          paymentUnavailableReason: "对上合同不从付款工作台发起我方付款",
          canCreateSettlement: false,
          settlementUnavailableReason: "对上合同不从下游结算入口发起"
        });
        expect(option?.paymentSubjectType).toBeUndefined();
        expect(option?.canApplyContractAdvance).toBeUndefined();
      }

      expect(options.find((o) => o.contractId === "c-downstream")).toMatchObject({
        canCreatePayment: true,
        canCreateSettlement: true,
        paymentSubjectType: "our_company"
      });
    });

    it("disables historically fully-paid HT-OPEN-* opening settlements with 0 online payment requests and avoids double-deducting online paid/partially-paid requests", async () => {
      const now = new Date("2026-12-25T10:00:00.000Z");
      const prisma = {
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-hist-1",
              projectId: "p-1",
              code: "HT-HIST-OPEN",
              temporaryCode: null,
              name: "历史期初结算合同",
              counterparty: "供应商甲",
              contractTypeKey: "material_purchase",
              source: "historical_takeover",
              voidedAt: null,
              updatedAt: now
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-hist-1",
              contractId: "c-hist-1",
              versionNo: 1,
              status: "effective",
              amountCents: 1_000_000n,
              signingSubjectType: "our_company",
              settlementMode: "settlement_required",
              draftData: { historicalTakeover: true }
            }
          ])
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([
            {
              contractId: "c-hist-1",
              contractVersionId: "v-hist-1",
              takeoverLevel: "A",
              takeoverStatus: "confirmed",
              historicalBalanceConfirmedAt: now,
              balanceSourceSummary: "财务已核对"
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            // Case 1: HT-OPEN-* historically 100% paid, 0 online PaymentRequests, status stays "effective"
            {
              id: "s-open-full",
              contractId: "c-hist-1",
              code: "HT-OPEN-tk-full",
              periodLabel: "历史期初",
              status: "effective",
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-full",
              amountCents: 100_000n,
              payableAmountCents: 100_000n,
              paidAmountCents: 100_000n
            },
            // Case 2: HT-OPEN-* historically 30k paid + online PR #1 (40k paid) + online PR #2 (20k approved, 10k paid -> partially_paid)
            // settlement.paidAmountCents = 30k + 40k + 10k = 80k; outstanding = 0 + (20k - 10k) = 10k; occupied = 90k; remaining = 10k > 0 => MUST stay enabled (no double deduction!)
            {
              id: "s-open-mixed-remaining",
              contractId: "c-hist-1",
              code: "HT-OPEN-tk-mixed-1",
              periodLabel: "历史期初",
              status: "partially_paid",
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-mixed-1",
              amountCents: 100_000n,
              payableAmountCents: 100_000n,
              paidAmountCents: 80_000n
            },
            // Case 3: HT-OPEN-* historically 30k paid + online PR #1 (40k paid) + online PR #2 (30k approval_pending, 0 paid)
            // settlement.paidAmountCents = 70k; outstanding = 30k; occupied = 100k; remaining = 0 => MUST be disabled
            {
              id: "s-open-mixed-exhausted",
              contractId: "c-hist-1",
              code: "HT-OPEN-tk-mixed-2",
              periodLabel: "历史期初",
              status: "partially_paid",
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-mixed-2",
              amountCents: 100_000n,
              payableAmountCents: 100_000n,
              paidAmountCents: 70_000n
            },
            // Case 4: HT-OPEN-* historically 30k paid + online PR #1 (70k partially_paid: 20k paid, 50k remainder withdrawn)
            // settlement.paidAmountCents = 50k; outstanding = 0 (remainder withdrawn); remaining = 50k > 0 => enabled
            {
              id: "s-open-withdrawn-remainder",
              contractId: "c-hist-1",
              code: "HT-OPEN-tk-withdrawn",
              periodLabel: "历史期初",
              status: "partially_paid",
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-withdrawn",
              amountCents: 100_000n,
              payableAmountCents: 100_000n,
              paidAmountCents: 50_000n
            },
            // Case 5: HT-OPEN-* historically 60k paid + 40k contract_due allocation => remaining = 0 => disabled
            {
              id: "s-open-alloc-exhausted",
              contractId: "c-hist-1",
              code: "HT-OPEN-tk-alloc",
              periodLabel: "历史期初",
              status: "effective",
              sourceType: "historical_takeover",
              sourceTakeoverId: "tk-alloc",
              amountCents: 100_000n,
              payableAmountCents: 100_000n,
              paidAmountCents: 60_000n
            }
          ])
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            // Case 2 requests
            {
              settlementId: "s-open-mixed-remaining",
              status: "paid",
              requestedAmountCents: 40_000n,
              approvedAmountCents: 40_000n,
              paidAmountCents: 40_000n,
              remainingWithdrawnCents: null
            },
            {
              settlementId: "s-open-mixed-remaining",
              status: "partially_paid",
              requestedAmountCents: 20_000n,
              approvedAmountCents: 20_000n,
              paidAmountCents: 10_000n,
              remainingWithdrawnCents: null
            },
            // Case 3 requests
            {
              settlementId: "s-open-mixed-exhausted",
              status: "paid",
              requestedAmountCents: 40_000n,
              approvedAmountCents: 40_000n,
              paidAmountCents: 40_000n,
              remainingWithdrawnCents: null
            },
            {
              settlementId: "s-open-mixed-exhausted",
              status: "approval_pending",
              requestedAmountCents: 30_000n,
              approvedAmountCents: null,
              paidAmountCents: 0n,
              remainingWithdrawnCents: null
            },
            // Case 4 request (remainder withdrawn)
            {
              settlementId: "s-open-withdrawn-remainder",
              status: "partially_paid",
              requestedAmountCents: 70_000n,
              approvedAmountCents: 70_000n,
              paidAmountCents: 20_000n,
              remainingWithdrawnCents: 50_000n
            }
          ])
        },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: {
          findMany: jest.fn().mockResolvedValue([
            { settlementId: "s-open-alloc-exhausted", amountCents: 40_000n }
          ])
        }
      };

      const [option] = await new ContractReadService(prisma as never).listCreateOptions("p-1");
      const byId = new Map(option.settlements.map((s) => [s.settlementId, s]));

      expect(byId.get("s-open-full")).toMatchObject({
        canCreatePayment: false,
        unavailableReason: "该结算历史已全额付清，剩余可付为 0"
      });
      expect(byId.get("s-open-mixed-remaining")).toMatchObject({
        canCreatePayment: true,
        unavailableReason: null
      });
      expect(byId.get("s-open-mixed-exhausted")).toMatchObject({
        canCreatePayment: false,
        unavailableReason: "本期可付金额已全部申请完毕"
      });
      expect(byId.get("s-open-withdrawn-remainder")).toMatchObject({
        canCreatePayment: true,
        unavailableReason: null
      });
      expect(byId.get("s-open-alloc-exhausted")).toMatchObject({
        canCreatePayment: false,
        unavailableReason: "本期可付金额已全部申请完毕"
      });
    });

    it("P0-5 & P0-6: preserves same-number SignedContractSettlement red-offset (+100k/-100k = 0), dedups legacy mirror, and closes legacy advance deduction + retention accurately", async () => {
      const confirmedAt = new Date("2026-11-01T00:00:00.000Z");
      const reviewedAt = new Date("2026-12-20T00:00:00.000Z");
      const prisma = {
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-p056",
            projectId: "proj-1",
            code: "HT-P056-001",
            name: "红冲与预付抵扣回归合同",
            counterparty: "测试乙方",
            source: "historical_takeover"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-p056",
              contractId: "c-p056",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              amountCents: 100_000_000n,
              updatedAt: confirmedAt
            }
          ])
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-p056", versionNo: 1, status: "effective" })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              // 旧结算 S1：毛额 100,000，扣留质保金 10,000，抵扣历史预付 90,000 => stored payable = 0
              id: "set-leg-1",
              code: "JS-LEG-001",
              periodLabel: "2026-11",
              status: "effective",
              amountCents: 100_000n,
              payableAmountCents: 0n,
              sourceType: "system",
              sourceTakeoverId: null,
              updatedAt: reviewedAt
            },
            {
              // 已驳回的旧结算与正常已签结算 YSJS-2026-002 同号 => 非生效旧结算不得遮蔽已确认的已签结算
              id: "set-leg-rejected",
              code: "YSJS-2026-002",
              periodLabel: "2026-11 驳回稿",
              status: "approval_rejected",
              amountCents: 200_000n,
              payableAmountCents: 200_000n,
              sourceType: "system",
              sourceTakeoverId: null,
              updatedAt: reviewedAt
            }
          ])
        },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              // 双轨镜像（与旧结算 JS-LEG-001 同号）=> 必须去重防双算
              id: "scs-mirror",
              number: "JS-LEG-001",
              amountYuan: new Prisma.Decimal("1000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("100.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("900.0000"),
              confirmationNo: 1n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            },
            {
              // 同号正向已签结算 +100,000 元
              id: "scs-pos",
              number: "YSJS-SAME-001",
              amountYuan: new Prisma.Decimal("100000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("100000.0000"),
              confirmationNo: 2n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            },
            {
              // 同号负向红冲已签结算 -100,000 元 => 绝不可被去重吞没！净结算 = 0
              id: "scs-neg",
              number: "YSJS-SAME-001",
              amountYuan: new Prisma.Decimal("-100000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("-100000.0000"),
              confirmationNo: 3n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            },
            {
              // 正常新增已签结算 +2,000 元（质保金 200 元，应付 1,800 元）
              id: "scs-net",
              number: "YSJS-2026-002",
              amountYuan: new Prisma.Decimal("2000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("200.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("1800.0000"),
              confirmationNo: 4n,
              reviewedAt,
              createdAt: reviewedAt,
              updatedAt: reviewedAt
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-p056",
            contractId: "c-p056",
            contractVersionId: "ver-p056",
            paymentTermsVersionId: "terms-p056",
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: confirmedAt,
            historicalSettledCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 100_000n,
            historicalAdvanceDeductedCents: 90_000n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        },
        contractTakeoverBalanceEntry: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([{ id: "ded-p056", settlementId: "set-leg-1", amountCents: 90_000n }])
            .mockResolvedValueOnce([])
        }
      };

      const detail = await new ContractReadService(prisma as never).getDetail("HT-P056-001");
      // 展示行：JS-LEG-001、YSJS-2026-002(旧驳回稿)、scs-pos (+10万)、scs-neg (-10万)、scs-net (+2000)，双轨镜像 scs-mirror 已剔除
      expect(detail.settlementPayment.settlementRows.map((row) => row.id)).toEqual([
        "JS-LEG-001",
        "YSJS-2026-002",
        "scs-pos",
        "scs-neg",
        "scs-net"
      ]);
      // 累计生效结算 = 1,000 (S1) + 100,000 - 100,000 + 2,000 = ¥3,000.00
      // 质保金扣留 = 100 (S1) + 200 (scs-net) = ¥300.00（绝不把 900 预付抵扣错算成质保金）
      // 应付款总额 = 3,000 - 300 = ¥2,700.00
      // 累计已支付 = ¥1,000.00（历史预付全额，绝不因抵扣 900 而蒸发为 100）
      // 保守可申请余额 = 2,700 - 1,000 = ¥1,700.00（既不蒸发二次付款，也不双扣成 ¥800）
      expect(detail.settlementPayment.summary).toEqual(
        expect.arrayContaining([
          { label: "累计生效结算", value: "¥3,000.00", tone: "success" },
          { label: "质保金扣留", value: "¥300.00", tone: "warning" },
          { label: "应付款总额", value: "¥2,700.00", tone: "default" },
          { label: "累计已支付", value: "¥1,000.00", tone: "success" },
          { label: "保守可申请余额", value: "¥1,700.00", tone: "warning" }
        ])
      );
      expect(detail.settlementPayment.paymentRows[0]).toMatchObject({
        id: "historical-opening-paid-tk-p056",
        paidAmount: "¥1,000.00"
      });
    });

    it("emits contractTypeKey, settlementMode, settlementBlockMessage fix for legacy other+direct_payment, listCreateOptions settlementMode, and directPaymentCostReminder with refund/correction/historical-takeover/work-completion parity", async () => {
      const effectiveAt = new Date("2026-06-01T00:00:00.000Z");
      const paidAt = new Date("2026-06-10T00:00:00.000Z");

      // 1) Legacy other + direct_payment: settlementBlockMessage must treat as direct payment,
      //    and system contract with net paid (1000 - 200 refund - 100 correction = 700) vs 200 confirmed completion => 500 unconfirmed.
      const systemPrisma = {
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-dir-1",
            projectId: "proj-1",
            source: "system",
            code: "HT-DIR-001",
            temporaryCode: null,
            name: "历史其他直付服务合同",
            counterparty: "检测机构",
            contractTypeKey: "other",
            ownerUserId: "staff-1",
            voidedAt: null,
            settlementClosedAt: null,
            finalSettlementId: null,
            updatedAt: effectiveAt
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-dir-1",
              projectId: "proj-1",
              source: "system",
              code: "HT-DIR-001",
              temporaryCode: null,
              name: "历史其他直付服务合同",
              counterparty: "检测机构",
              contractTypeKey: "other",
              ownerUserId: "staff-1",
              voidedAt: null,
              settlementClosedAt: null,
              finalSettlementId: null
            }
          ])
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "项目甲", isActive: true }) },
        user: { findUnique: jest.fn().mockResolvedValue({ name: "合同员甲", isActive: true }) },
        contractSealTask: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractV2ArchiveReview: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-dir-1",
              contractId: "c-dir-1",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              effectiveAt,
              numericProtocolVersion: 2,
              signingSubjectType: "our_company",
              settlementMode: "direct_payment",
              settlementModeConfirmedAt: effectiveAt,
              settlementModeConfirmedByUserId: "dir-1",
              amountCents: 200_000n,
              amountYuan: new Prisma.Decimal("2000.0000"),
              amountLimitType: "capped",
              draftRevision: 1,
              documentContentRevision: 1,
              documentContentFingerprint: "fp-dir-1",
              draftData: {},
              updatedAt: effectiveAt
            }
          ])
        },
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ptv-1",
            contractId: "c-dir-1",
            contractVersionId: "v-dir-1",
            versionNo: 1,
            status: "effective",
            originalText: "按验收直付"
          })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pr-dir-1",
              settlementId: null,
              sourceType: "contract_due",
              code: "FK-DIR-001",
              status: "paid",
              requestedAmountCents: 100_000n,
              approvedAmountCents: 100_000n,
              paidAmountCents: 100_000n,
              updatedAt: paidAt
            }
          ])
        },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pe-dir-1",
              paymentRequestId: "pr-dir-1",
              amountCents: 100_000n,
              paidAt,
              voucherFileId: null
            }
          ])
        },
        registeredPaymentVoucher: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        paymentExecutionRefund: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentExecutionId: "pe-dir-1",
              paymentRequestId: "pr-dir-1",
              amountCents: 20_000n
            }
          ])
        },
        paymentExecutionCorrection: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentExecutionId: "pe-dir-1",
              paymentRequestId: "pr-dir-1",
              amountDeltaCents: -10_000n
            }
          ])
        },
        contractWorkCompletion: {
          findMany: jest.fn().mockResolvedValue([
            { amountYuan: new Prisma.Decimal("200.0000") }
          ])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        }
      };

      const financeVisibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]),
        effectiveRoleScopes: jest.fn().mockResolvedValue({
          globalRoleKeys: ["finance_director"],
          projectRoleKeys: []
        })
      };
      const service = new ContractReadService(systemPrisma as never, financeVisibility as never);
      const detail = await service.getDetail("c-dir-1", ["proj-1"], "u-fin", undefined, "2");
      expect(detail.contractTypeKey).toBe("other");
      expect(detail.settlementMode).toBe("direct_payment");
      expect(detail.settlementBlockMessage).toBe("直接付款合同按合同约定申请付款，不办理结算");
      expect(detail.directPaymentCostReminder).toMatchObject({
        paidCents: "70000",
        confirmedWorkCompletionCents: "20000",
        unconfirmedPaidCents: "50000",
        canRegisterWorkCompletion: false
      });

      // listCreateOptions also emits settlementMode
      const options = await service.listCreateOptions("proj-1");
      expect(options[0]).toMatchObject({
        contractId: "c-dir-1",
        contractTypeKey: "other",
        settlementMode: "direct_payment"
      });

      // Once confirmed work completions cover net paid (700.0000), reminder auto-clears to null
      systemPrisma.contractWorkCompletion.findMany.mockResolvedValueOnce([
        { amountYuan: new Prisma.Decimal("700.0000") }
      ]);
      const clearedDetail = await service.getDetail("c-dir-1", ["proj-1"], "u-fin", undefined, "2");
      expect(clearedDetail.directPaymentCostReminder).toBeNull();

      // 2) Historical takeover direct-payment contract with ONLY pre-takeover historicalPaidCents
      //    and zero post-takeover payments MUST NOT trigger reminder (zero false positive!)
      const takeoverPrisma = {
        ...systemPrisma,
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-tk-dir",
            projectId: "proj-1",
            source: "historical_takeover",
            code: "HT-TK-DIR-001",
            temporaryCode: null,
            name: "历史接管直付合同",
            counterparty: "老供应商",
            contractTypeKey: "general_direct_payment",
            ownerUserId: "staff-1",
            voidedAt: null,
            settlementClosedAt: null,
            finalSettlementId: null,
            updatedAt: effectiveAt
          })
        },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        contractWorkCompletion: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue({
            id: "tk-dir",
            contractId: "c-tk-dir",
            contractVersionId: "v-dir-1",
            paymentTermsVersionId: "ptv-1",
            takeoverLevel: "NONE",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: effectiveAt,
            historicalSettledCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 500_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          })
        }
      };
      const takeoverService = new ContractReadService(
        takeoverPrisma as never,
        financeVisibility as never
      );
      const takeoverDetail = await takeoverService.getDetail("c-tk-dir", ["proj-1"], "u-fin", undefined, "2");
      expect(takeoverDetail.directPaymentCostReminder).toBeNull();
    });

    it("aggregates confirmed ContractWorkCompletion across all versions (v1 + v2) for directPaymentCostReminder so formal change to v2 does not drop v1 confirmed cost", async () => {
      const effectiveAt = new Date("2026-06-01T00:00:00.000Z");
      const v2EffectiveAt = new Date("2026-07-01T00:00:00.000Z");
      const paidAt = new Date("2026-06-10T00:00:00.000Z");

      const findManyWorkCompletions = jest.fn().mockImplementation(
        async (args: { where?: { contractVersionId?: string | { in?: string[] }; status?: string } }) => {
          const idFilter = args?.where?.contractVersionId;
          const requestedIds =
            typeof idFilter === "string"
              ? [idFilter]
              : Array.isArray(idFilter?.in)
                ? idFilter.in
                : [];
          const allRows = [
            { contractVersionId: "v-dir-v1", amountYuan: new Prisma.Decimal("600.0000") },
            { contractVersionId: "v-dir-v2", amountYuan: new Prisma.Decimal("400.0000") }
          ];
          return allRows
            .filter((row) => requestedIds.includes(row.contractVersionId))
            .map(({ amountYuan }) => ({ amountYuan }));
        }
      );

      const multiVersionPrisma = {
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-dir-mv",
            projectId: "proj-1",
            source: "system",
            code: "HT-DIR-MV-001",
            temporaryCode: null,
            name: "变更升版直付合同",
            counterparty: "检测机构",
            contractTypeKey: "general_direct_payment",
            ownerUserId: "staff-1",
            voidedAt: null,
            settlementClosedAt: null,
            finalSettlementId: null,
            updatedAt: v2EffectiveAt
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "项目甲", isActive: true }) },
        user: { findUnique: jest.fn().mockResolvedValue({ name: "合同员甲", isActive: true }) },
        contractSealTask: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractV2ArchiveReview: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-dir-v2",
              contractId: "c-dir-mv",
              versionNo: 2,
              changeType: "change",
              status: "effective",
              effectiveAt: v2EffectiveAt,
              numericProtocolVersion: 2,
              signingSubjectType: "our_company",
              settlementMode: "direct_payment",
              settlementModeConfirmedAt: v2EffectiveAt,
              settlementModeConfirmedByUserId: "dir-1",
              amountCents: 300_000n,
              amountYuan: new Prisma.Decimal("3000.0000"),
              amountLimitType: "capped",
              draftRevision: 1,
              documentContentRevision: 1,
              documentContentFingerprint: "fp-dir-v2",
              draftData: {},
              updatedAt: v2EffectiveAt
            },
            {
              id: "v-dir-v1",
              contractId: "c-dir-mv",
              versionNo: 1,
              changeType: "original",
              status: "effective",
              effectiveAt,
              numericProtocolVersion: 2,
              signingSubjectType: "our_company",
              settlementMode: "direct_payment",
              settlementModeConfirmedAt: effectiveAt,
              settlementModeConfirmedByUserId: "dir-1",
              amountCents: 200_000n,
              amountYuan: new Prisma.Decimal("2000.0000"),
              amountLimitType: "capped",
              draftRevision: 1,
              documentContentRevision: 1,
              documentContentFingerprint: "fp-dir-v1",
              draftData: {},
              updatedAt: effectiveAt
            }
          ])
        },
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ptv-v2",
            contractId: "c-dir-mv",
            contractVersionId: "v-dir-v2",
            versionNo: 1,
            status: "effective",
            originalText: "按验收直付"
          })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pr-mv-1",
              settlementId: null,
              sourceType: "contract_due",
              code: "FK-MV-001",
              status: "paid",
              requestedAmountCents: 100_000n,
              approvedAmountCents: 100_000n,
              paidAmountCents: 100_000n,
              updatedAt: paidAt
            }
          ])
        },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pe-mv-1",
              paymentRequestId: "pr-mv-1",
              amountCents: 100_000n,
              paidAt,
              voucherFileId: null
            }
          ])
        },
        registeredPaymentVoucher: { findUnique: jest.fn().mockResolvedValue(null) },
        paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        contractWorkCompletion: { findMany: findManyWorkCompletions },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        }
      };

      const financeVisibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]),
        effectiveRoleScopes: jest.fn().mockResolvedValue({
          globalRoleKeys: ["finance_director"],
          projectRoleKeys: []
        })
      };
      const service = new ContractReadService(multiVersionPrisma as never, financeVisibility as never);

      // Paid 1000元; v1 confirmed 600元 + v2 confirmed 400元 = 1000元 -> reminder MUST be null!
      const detailCleared = await service.getDetail("c-dir-mv", ["proj-1"], "u-fin", undefined, "2");
      expect(findManyWorkCompletions).toHaveBeenCalledWith({
        where: {
          contractVersionId: { in: ["v-dir-v2", "v-dir-v1"] },
          status: "confirmed"
        },
        select: { amountYuan: true }
      });
      expect(detailCleared.directPaymentCostReminder).toBeNull();

      // If paid 1500元, v1 (600) + v2 (400) = 1000 confirmed -> unconfirmed MUST be 500 (not 1100!)
      multiVersionPrisma.paymentRequest.findMany.mockResolvedValueOnce([
        {
          id: "pr-mv-1",
          settlementId: null,
          sourceType: "contract_due",
          code: "FK-MV-001",
          status: "paid",
          requestedAmountCents: 150_000n,
          approvedAmountCents: 150_000n,
          paidAmountCents: 150_000n,
          updatedAt: paidAt
        }
      ]);
      multiVersionPrisma.paymentExecution.findMany.mockResolvedValueOnce([
        {
          id: "pe-mv-1",
          paymentRequestId: "pr-mv-1",
          amountCents: 150_000n,
          paidAt,
          voucherFileId: null
        }
      ]);
      const detailPartial = await service.getDetail("c-dir-mv", ["proj-1"], "u-fin", undefined, "2");
      expect(detailPartial.directPaymentCostReminder).toMatchObject({
        paidCents: "150000",
        confirmedWorkCompletionCents: "100000",
        unconfirmedPaidCents: "50000"
      });
    });

    it("P1-E: reads V2 amountYuan for remaining contract quota, prevents short-closed refund from inflating approvedPending, and includes contract-level proxy payments", async () => {
      const now = new Date("2026-12-20T00:00:00.000Z");
      const prisma = {
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-p1e",
            projectId: "proj-p1e",
            code: "HT-P1E-V2",
            temporaryCode: null,
            name: "V2直签分包合同",
            counterparty: "测试劳务队",
            contractTypeKey: "labor_subcontract",
            source: "system",
            ownerUserId: "u-owner",
            voidedAt: null,
            createdAt: now,
            updatedAt: now
          })
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-p1e",
              contractId: "c-p1e",
              versionNo: 1,
              status: "effective",
              numericProtocolVersion: 2,
              amountCents: 0n,
              amountYuan: new Prisma.Decimal("500000.0000"),
              amountLimitType: "capped",
              pricingNature: "fixed_total",
              signingSubjectType: "our_company",
              contractGovernanceVersion: 1,
              taxFactStatus: "confirmed",
              invoiceType: "vat_special",
              defaultTaxRatePercent: new Prisma.Decimal("9"),
              draftData: {},
              draftRevision: 1,
              createdAt: now,
              updatedAt: now
            }
          ])
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-p1e", name: "示范项目" }) },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-p1e", versionNo: 1, status: "effective" })
        },
        paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
        contractDraftSubmissionRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        contractSealTask: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "scs-p1e",
              number: "YSJS-P1E-01",
              amountYuan: new Prisma.Decimal("200000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("0.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("200000.0000"),
              confirmationNo: 1n,
              reviewedAt: now,
              createdAt: now,
              updatedAt: now
            }
          ])
        },
        settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              // Approved ¥100,000, paid ¥60,000, short-closed withdrawn ¥40,000, then refunded ¥20,000 -> net paid ¥40,000, approvedPending MUST be ¥0!
              id: "pr-short-ref",
              settlementId: null,
              sourceType: "signed_settlement",
              code: "FK-SHORT-REF-1",
              status: "partially_paid",
              requestedAmountCents: 100_000_00n,
              approvedAmountCents: 100_000_00n,
              paidAmountCents: 40_000_00n,
              remainingWithdrawnCents: 40_000_00n,
              updatedAt: now
            }
          ])
        },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "exec-short-1",
              paymentRequestId: "pr-short-ref",
              amountCents: 60_000_00n,
              paidAt: now,
              voucherFileId: null
            }
          ])
        },
        paymentExecutionRefund: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentExecutionId: "exec-short-1",
              paymentRequestId: "pr-short-ref",
              amountCents: 20_000_00n
            }
          ])
        },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentVoucher: { findUnique: jest.fn().mockResolvedValue(null) },
        projectProxyPayment: {
          // Contract-level proxy payment (settlementId: null) MUST be included even when legacy settlements is empty!
          findMany: jest.fn().mockResolvedValue([
            { settlementId: null, amountCents: 15_000_00n }
          ])
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) }
      };

      const detail = await new ContractReadService(prisma as never).getDetail(
        "HT-P1E-V2",
        undefined,
        undefined,
        undefined,
        "2"
      );
      expect(detail.settlementPayment.summary).toEqual(
        expect.arrayContaining([
          { label: "累计生效结算", value: "¥200,000.00", tone: "success" },
          { label: "已批待付", value: "¥0.00", tone: "warning" },
          { label: "已实付", value: "¥40,000.00", tone: "success" },
          { label: "总包代付", value: "¥15,000.00", tone: "success" },
          { label: "累计已支付", value: "¥55,000.00", tone: "success" },
          { label: "最新合同剩余额度", value: "¥300,000.00", tone: "primary" }
        ])
      );
      expect(prisma.projectProxyPayment.findMany).toHaveBeenCalledWith({
        where: {
          voidedAt: null,
          OR: [{ contractId: "c-p1e" }]
        },
        select: { settlementId: true, amountCents: true }
      });
    });
  });
});
