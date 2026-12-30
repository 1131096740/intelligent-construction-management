import * as ExcelJS from "exceljs";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS
} from "@jiangkong/shared-domain";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { ContractController } from "./contract.controller";
import { ContractWorkbenchUnifiedService } from "./contract-workbench-unified.service";
import {
  ContractWorkbenchUnifiedExportQueryDto,
  ContractWorkbenchUnifiedQueryDto
} from "./dto/contract-workbench-unified.dto";

describe("ContractWorkbenchUnifiedService (方案 B 第 1 期)", () => {
  const t1 = new Date("2026-12-01T02:00:00.000Z");
  const t2 = new Date("2026-12-05T02:00:00.000Z");
  const t3 = new Date("2026-12-10T02:00:00.000Z");
  const t4 = new Date("2026-12-15T02:00:00.000Z");

  function buildHarness(options?: {
    actorRolesByProject?: Map<string, string[]>;
    globalRoleKeys?: string[];
    visibleProjectIds?: string[];
    projects?: Array<{ id: string; name: string; contractingMode?: string | null }>;
    contracts?: Array<Record<string, unknown>>;
    versions?: Array<Record<string, unknown>>;
    takeovers?: Array<Record<string, unknown>>;
    v2ArchiveReviews?: Array<Record<string, unknown>>;
    approvalInstances?: Array<Record<string, unknown>>;
    approvalActionLogs?: Array<Record<string, unknown>>;
    retentionHolds?: Array<Record<string, unknown>>;
    externalApps?: Array<Record<string, unknown>>;
    affiliateFacts?: Array<Record<string, unknown>>;
    upwardContracts?: Array<Record<string, unknown>>;
    upwardRevisions?: Array<Record<string, unknown>>;
    ownerContracts?: Array<Record<string, unknown>>;
    ownerSupplements?: Array<Record<string, unknown>>;
    signedChanges?: Array<Record<string, unknown>>;
    ledgerResult?: {
      rows: Array<Record<string, unknown>>;
      totals: Array<{ relationship: string; count: number; knownAmountCents: string; unknownAmountCount: number; label: string }>;
    };
  }) {
    const projects = options?.projects ?? [
      { id: "p-aff", name: "联营示范项目", contractingMode: "affiliated" },
      { id: "p-self", name: "自营总包项目", contractingMode: "self_operated" }
    ];
    const visibleProjectIds = options?.visibleProjectIds ?? projects.map((p) => p.id);
    const actorRolesByProject =
      options?.actorRolesByProject ??
      new Map(projects.map((p) => [p.id, ["contract_director"]]));

    const contracts = options?.contracts ?? [];
    const versions = options?.versions ?? [];
    const takeovers = options?.takeovers ?? [];
    const v2ArchiveReviews = options?.v2ArchiveReviews ?? [];
    const approvalInstances = options?.approvalInstances ?? [];
    const approvalActionLogs = options?.approvalActionLogs ?? [];
    const retentionHolds = options?.retentionHolds ?? [];
    const externalApps = options?.externalApps ?? [];
    const affiliateFacts = options?.affiliateFacts ?? [];
    const upwardContracts = options?.upwardContracts ?? [];
    const upwardRevisions = options?.upwardRevisions ?? [];
    const ownerContracts = options?.ownerContracts ?? [];
    const ownerSupplements = options?.ownerSupplements ?? [];
    const signedChanges = options?.signedChanges ?? [];

    const prisma = {
      project: {
        findMany: jest.fn(({ where }: { where?: { id?: { in?: string[] } } }) =>
          Promise.resolve(
            where?.id?.in
              ? projects.filter((p) => where.id!.in!.includes(p.id))
              : projects
          )
        )
      },
      contract: {
        findMany: jest.fn(({ where }: { where?: { projectId?: { in?: string[] } } }) =>
          Promise.resolve(
            where?.projectId?.in
              ? contracts.filter((c) => where.projectId!.in!.includes(String(c.projectId)))
              : contracts
          )
        )
      },
      contractVersion: {
        findMany: jest.fn(({ where }: { where?: { contractId?: { in?: string[] } } }) =>
          Promise.resolve(
            where?.contractId?.in
              ? versions.filter((v) => where.contractId!.in!.includes(String(v.contractId)))
              : versions
          )
        )
      },
      contractTakeover: {
        findMany: jest.fn(({ where }: { where?: { contractId?: { in?: string[] } } }) =>
          Promise.resolve(
            where?.contractId?.in
              ? takeovers.filter((t) => where.contractId!.in!.includes(String(t.contractId)))
              : takeovers
          )
        )
      },
      contractV2ArchiveReview: {
        findMany: jest.fn(
          ({ where }: { where?: { contractVersionId?: { in?: string[] }; status?: string } }) =>
            Promise.resolve(
              v2ArchiveReviews.filter(
                (r) =>
                  (!where?.contractVersionId?.in ||
                    where.contractVersionId.in.includes(String(r.contractVersionId))) &&
                  (!where?.status || r.status === where.status)
              )
            )
        )
      },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractEndedApplicationRetentionHold: {
        findMany: jest.fn(
          ({ where }: { where?: { contractVersionId?: { in?: string[] }; releasedAt?: null } }) =>
            Promise.resolve(
              retentionHolds.filter(
                (h) =>
                  (!where?.contractVersionId?.in ||
                    where.contractVersionId.in.includes(String(h.contractVersionId))) &&
                  (where?.releasedAt === undefined || h.releasedAt === null)
              )
            )
        )
      },
      externalContractApplication: {
        findMany: jest.fn(
          ({ where }: { where?: { projectId?: { in?: string[] }; status?: { not?: string } } }) =>
            Promise.resolve(
              externalApps.filter(
                (a) =>
                  (!where?.projectId?.in || where.projectId.in.includes(String(a.projectId))) &&
                  (!where?.status?.not || a.status !== where.status.not)
              )
            )
        )
      },
      projectAffiliateContractFact: {
        findMany: jest.fn(
          ({ where }: { where?: { projectId?: { in?: string[] }; status?: string } }) =>
            Promise.resolve(
              affiliateFacts.filter(
                (f) =>
                  (!where?.projectId?.in || where.projectId.in.includes(String(f.projectId))) &&
                  (!where?.status || f.status === where.status) &&
                  f.voidedAt == null
              )
            )
        )
      },
      projectAffiliateCompanyContract: {
        findMany: jest.fn(
          ({
            where
          }: {
            where?: { projectId?: { in?: string[] }; id?: { in?: string[] }; status?: string };
          }) =>
            Promise.resolve(
              upwardContracts.filter(
                (u) =>
                  (!where?.projectId?.in || where.projectId.in.includes(String(u.projectId))) &&
                  (!where?.id?.in || where.id.in.includes(String(u.id))) &&
                  (!where?.status || u.status === where.status)
              )
            )
        )
      },
      upwardContractAmountRevision: {
        findMany: jest.fn(
          ({
            where
          }: {
            where?: { projectId?: { in?: string[] }; status?: string | { not?: string } };
          }) =>
            Promise.resolve(
              upwardRevisions.filter(
                (r) =>
                  (!where?.projectId?.in || where.projectId.in.includes(String(r.projectId))) &&
                  (!where?.status ||
                    (typeof where.status === "string"
                      ? r.status === where.status
                      : !where.status.not || r.status !== where.status.not))
              )
            )
        )
      },
      projectOwnerContract: {
        findMany: jest.fn(({ where }: { where?: { projectId?: { in?: string[] } } }) =>
          Promise.resolve(
            ownerContracts.filter(
              (o) =>
                (!where?.projectId?.in || where.projectId.in.includes(String(o.projectId))) &&
                (o.voidedAt != null || !["effective", "confirmed"].includes(String(o.status)))
            )
          )
        )
      },
      projectOwnerContractSupplement: {
        findMany: jest.fn(({ where }: { where?: { projectId?: { in?: string[] } } }) =>
          Promise.resolve(
            ownerSupplements.filter(
              (s) =>
                (!where?.projectId?.in || where.projectId.in.includes(String(s.projectId))) &&
                (s.voidedAt != null || !["effective", "confirmed"].includes(String(s.status)))
            )
          )
        )
      },
      contractSignedChange: {
        findMany: jest.fn(
          ({ where }: { where?: { contractId?: { in?: string[] }; status?: { not?: string } } }) =>
            Promise.resolve(
              signedChanges.filter(
                (sc) =>
                  (!where?.contractId?.in || where.contractId.in.includes(String(sc.contractId))) &&
                  (!where?.status?.not || sc.status !== where.status.not)
              )
            )
        )
      },
      approvalInstance: {
        findMany: jest.fn(
          ({
            where
          }: {
            where?: {
              id?: { in?: string[] };
              businessType?: string;
              businessId?: { in?: string[] };
              status?: string;
            };
          }) =>
            Promise.resolve(
              approvalInstances.filter(
                (i) =>
                  (!where?.id?.in || where.id.in.includes(String(i.id))) &&
                  (!where?.businessType || i.businessType === where.businessType) &&
                  (!where?.businessId?.in || where.businessId.in.includes(String(i.businessId))) &&
                  (!where?.status || i.status === where.status)
              )
            )
        )
      },
      approvalActionLog: {
        findMany: jest.fn(
          ({
            where
          }: {
            where?: { approvalInstanceId?: { in?: string[] }; action?: { in?: string[] } };
          }) =>
            Promise.resolve(
              approvalActionLogs.filter(
                (l) =>
                  (!where?.approvalInstanceId?.in ||
                    where.approvalInstanceId.in.includes(String(l.approvalInstanceId))) &&
                  (!where?.action?.in || where.action.in.includes(String(l.action)))
              )
            )
        )
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-staff", name: "张合同员" },
          { id: "u-dir", name: "李合同主管" },
          { id: "u-comp", name: "王综合主管" },
          { id: "u-other", name: "赵他人" }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue(
          (options?.globalRoleKeys ?? []).map((key, idx) => ({ id: `pos-global-${idx}`, key }))
        )
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(
          (options?.globalRoleKeys ?? []).map((_key, idx) => ({ positionId: `pos-global-${idx}` }))
        )
      },
      projectRosterMember: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(visibleProjectIds),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(actorRolesByProject)
    };

    const relationshipLedger = {
      list: jest.fn().mockResolvedValue(
        options?.ledgerResult ?? {
          readAt: t4.toISOString(),
          asOf: "2026-12-15",
          rows: [
            { id: "eff-in-1", relationship: "inside" },
            { id: "eff-out-1", relationship: "outside" },
            { id: "eff-up-1", relationship: "upward" },
            { id: "eff-ow-1", relationship: "owner" },
            { id: "eff-un-1", relationship: "unclassified" }
          ],
          totals: [
            { relationship: "inside", label: "表内", count: 1, knownAmountCents: "100", unknownAmountCount: 0 },
            { relationship: "outside", label: "表外", count: 1, knownAmountCents: "100", unknownAmountCount: 0 },
            { relationship: "upward", label: "对上", count: 1, knownAmountCents: "100", unknownAmountCount: 0 },
            { relationship: "owner", label: "业主", count: 1, knownAmountCents: "100", unknownAmountCount: 0 },
            { relationship: "unclassified", label: "待确认分类", count: 1, knownAmountCents: "100", unknownAmountCount: 0 }
          ],
          notice: ""
        }
      )
    };

    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue(undefined)
    };

    const service = new ContractWorkbenchUnifiedService(
      prisma as never,
      visibility as never,
      relationshipLedger as never,
      audit as never,
      downloadAnomalyMonitor as never
    );

    return { service, prisma, visibility, relationshipLedger, audit, downloadAnomalyMonitor };
  }

  it("aggregates all 6 sources cleanly: 1A excludes effective, B10 v1+v2 & unsubmitted v2 draft, B13 4 supplements & withdrawn external, B14 V2 archive review, B15 rejected ended, B7 unlimited", async () => {
    const { service } = buildHarness({
      actorRolesByProject: new Map([
        ["p-aff", ["contract_director"]],
        ["p-self", ["contract_director"]]
      ]),
      contracts: [
        // 1) v1 effective (excluded by 1A) + v2 in_approval (enters in_progress)
        {
          id: "c-multi",
          projectId: "p-aff",
          source: "system",
          code: "HT-2026-001",
          temporaryCode: null,
          name: "主体钢筋采购合同",
          counterparty: "钢材供应商",
          companyEntityName: "我方建工",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-staff",
          voidedAt: null,
          createdAt: t1,
          updatedAt: t3
        },
        // 2) v1 effective + v2 unsubmitted draft (B10 -> my_drafts, NOT returned_for_revision, canDeleteDraft=false)
        {
          id: "c-v2-draft",
          projectId: "p-aff",
          source: "system",
          code: "HT-2026-002",
          temporaryCode: null,
          name: "商混供应合同",
          counterparty: "商混厂",
          companyEntityName: "我方建工",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-dir",
          voidedAt: null,
          createdAt: t1,
          updatedAt: t3
        },
        // 3) V2 seal_approved_pending_archive WITH ContractV2ArchiveReview(pending_confirm) (B14 -> pending_archive_confirm!)
        {
          id: "c-v2-arch",
          projectId: "p-aff",
          source: "system",
          code: "HT-2026-003",
          temporaryCode: null,
          name: "幕墙敞口框架合同",
          counterparty: "幕墙公司",
          companyEntityName: "我方建工",
          contractTypeKey: "professional_subcontract",
          ownerUserId: "u-staff",
          voidedAt: null,
          createdAt: t2,
          updatedAt: t4
        },
        // 4) Pristine v1 draft owned by u-dir -> my_drafts with canDeleteDraft=true
        {
          id: "c-pristine",
          projectId: "p-self",
          source: "system",
          code: null,
          temporaryCode: "TMP-001",
          name: "自营模板草稿",
          counterparty: "模板厂",
          companyEntityName: "我方建工",
          contractTypeKey: "material_purchase",
          ownerUserId: "u-dir",
          voidedAt: null,
          createdAt: t2,
          updatedAt: t2
        },
        // 5) Permanently rejected v1 -> ended with empty currentHandlerLabel & retention hold (B15)
        {
          id: "c-rej",
          projectId: "p-aff",
          source: "system",
          code: null,
          temporaryCode: "TMP-REJ",
          name: "已驳回分包合同",
          counterparty: "分包商",
          companyEntityName: "我方建工",
          contractTypeKey: "labor_subcontract",
          ownerUserId: "u-staff",
          voidedAt: null,
          createdAt: t1,
          updatedAt: t2
        },
        // 6) Outside historical takeover pending_cashier (classified as outside, NOT inside!)
        {
          id: "c-tk-out",
          projectId: "p-aff",
          source: "historical_takeover",
          code: "TK-OUT-01",
          temporaryCode: null,
          name: "历史表外接管合同",
          counterparty: "班组甲",
          companyEntityName: null,
          contractTypeKey: "labor_subcontract",
          ownerUserId: "u-staff",
          voidedAt: null,
          createdAt: t1,
          updatedAt: t3
        }
      ],
      versions: [
        {
          id: "v-multi-1",
          contractId: "c-multi",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 100_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 2,
          amountYuan: new Prisma.Decimal("100000.0000"),
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: t1,
          draftRevision: 1,
          draftData: {},
          createdAt: t1,
          updatedAt: t1
        },
        {
          id: "v-multi-2",
          contractId: "c-multi",
          versionNo: 2,
          changeType: "change",
          status: "in_approval",
          amountCents: 120_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 2,
          amountYuan: new Prisma.Decimal("120000.1234"),
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: t3,
          draftRevision: 2,
          draftData: {},
          createdAt: t3,
          updatedAt: t3
        },
        {
          id: "v-draft2-1",
          contractId: "c-v2-draft",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 50_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: t1,
          draftRevision: 1,
          draftData: {},
          createdAt: t1,
          updatedAt: t1
        },
        {
          id: "v-draft2-2",
          contractId: "c-v2-draft",
          versionNo: 2,
          changeType: "change",
          status: "draft",
          amountCents: 60_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: null,
          draftRevision: 1,
          draftData: {},
          createdAt: t3,
          updatedAt: t3
        },
        {
          id: "v-v2-arch",
          contractId: "c-v2-arch",
          versionNo: 1,
          changeType: "original",
          status: "seal_approved_pending_archive",
          amountCents: 0n,
          amountLimitType: "capped",
          numericProtocolVersion: 2,
          amountYuan: null,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: t2,
          draftRevision: 1,
          draftData: {},
          createdAt: t2,
          updatedAt: t4
        },
        {
          id: "v-pristine",
          contractId: "c-pristine",
          versionNo: 1,
          changeType: "original",
          status: "draft",
          amountCents: 30_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: null,
          draftRevision: 3,
          draftData: {},
          createdAt: t2,
          updatedAt: t2
        },
        {
          id: "v-rej",
          contractId: "c-rej",
          versionNo: 1,
          changeType: "original",
          status: "approval_rejected",
          amountCents: 40_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 1,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "我方建工",
          firstSubmittedAt: t1,
          endedAt: t2,
          draftRevision: 1,
          draftData: {},
          createdAt: t1,
          updatedAt: t2
        },
        {
          id: "v-tk-out",
          contractId: "c-tk-out",
          versionNo: 1,
          changeType: "historical_takeover",
          status: "draft",
          amountCents: 80_000_00n,
          amountLimitType: "capped",
          numericProtocolVersion: 1,
          signingSubjectType: "affiliate",
          affiliateAssignmentId: "aff-1",
          affiliateBusinessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "联合施工企业",
          firstSubmittedAt: null,
          draftRevision: 1,
          draftData: {},
          createdAt: t1,
          updatedAt: t3
        }
      ],
      takeovers: [
        {
          id: "tk-out-1",
          contractId: "c-tk-out",
          contractVersionId: "v-tk-out",
          projectId: "p-aff",
          takeoverStatus: "pending_cashier",
          createdByUserId: "u-staff",
          createdAt: t1,
          updatedAt: t3
        }
      ],
      v2ArchiveReviews: [
        { contractVersionId: "v-v2-arch", status: "pending_confirm" }
      ],
      retentionHolds: [
        { contractVersionId: "v-rej", releasedAt: null }
      ],
      externalApps: [
        // Withdrawn external app (status="draft" + approval="withdrawn") -> returned_for_revision (B13)
        {
          id: "ext-wd",
          applicationCode: "EXT-WD-01",
          paperContractNumber: null,
          applicationType: "outside",
          projectId: "p-aff",
          contractName: "表外撤回合同",
          affiliateNameSnapshot: "联合施工企业",
          counterpartyName: "材料乙",
          amountNature: "fixed",
          amountCents: 20_000_00n,
          status: "draft",
          applicantUserId: "u-dir",
          approvalInstanceId: "ai-ext-wd",
          createdAt: t2,
          updatedAt: t3
        },
        // Effective external app -> MUST be excluded (1A)
        {
          id: "ext-eff",
          applicationCode: "EXT-EFF-01",
          applicationType: "upward",
          projectId: "p-aff",
          contractName: "已生效对上合同",
          affiliateNameSnapshot: "联合施工企业",
          counterpartyName: "我方建工",
          amountNature: "fixed",
          amountCents: 90_000_00n,
          status: "effective",
          applicantUserId: "u-dir",
          approvalInstanceId: null,
          createdAt: t1,
          updatedAt: t1
        },
        // Rejected external app -> ended
        {
          id: "ext-rej",
          applicationCode: "EXT-REJ-01",
          applicationType: "upward",
          projectId: "p-aff",
          contractName: "驳回对上申请",
          affiliateNameSnapshot: "联合施工企业",
          counterpartyName: "我方建工",
          amountNature: "uncapped",
          amountCents: null,
          status: "rejected",
          applicantUserId: "u-staff",
          approvalInstanceId: "ai-ext-rej",
          createdAt: t1,
          updatedAt: t2
        }
      ],
      approvalInstances: [
        { id: "ai-ext-wd", businessType: "external_contract_application", businessId: "ext-wd", status: "withdrawn" },
        { id: "ai-ext-rej", businessType: "external_contract_application", businessId: "ext-rej", status: "rejected" },
        { id: "ai-rej", businessType: "contract_version", businessId: "v-rej", status: "rejected" }
      ],
      approvalActionLogs: [
        { approvalInstanceId: "ai-ext-wd", action: "withdraw", comment: "金额填写有误撤回" },
        { approvalInstanceId: "ai-rej", action: "reject", comment: "单价超出预算" }
      ],
      affiliateFacts: [
        // Original pending_confirm + supplement pending_confirm (B13)
        {
          id: "af-orig",
          projectId: "p-aff",
          entryKind: "original",
          effectDirection: "increase",
          externalContractReference: "BW-001",
          affiliateNameSnapshot: "联合施工企业",
          counterpartyName: "租赁站",
          amountCents: 50_000_00n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          voidedAt: null,
          createdAt: t2,
          updatedAt: t2
        },
        {
          id: "af-sup",
          projectId: "p-aff",
          entryKind: "correction",
          effectDirection: "increase",
          externalContractReference: "BW-001",
          affiliateNameSnapshot: "联合施工企业",
          counterpartyName: "租赁站",
          amountCents: 5_000_00n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          voidedAt: null,
          createdAt: t3,
          updatedAt: t3
        }
      ],
      upwardContracts: [
        {
          id: "up-pending",
          projectId: "p-aff",
          contractReference: "DS-001",
          contractName: "对上总包协议",
          affiliateNameSnapshot: "联合施工企业",
          companyEntityNameSnapshot: "我方建工",
          amountCents: 500_000_00n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          createdAt: t2,
          updatedAt: t2
        },
        {
          id: "up-parent",
          projectId: "p-aff",
          contractReference: "DS-CONF",
          contractName: "已确认对上合同",
          affiliateNameSnapshot: "联合施工企业",
          companyEntityNameSnapshot: "我方建工",
          amountCents: 600_000_00n,
          status: "confirmed",
          recordedByUserId: "u-staff",
          createdAt: t1,
          updatedAt: t1
        }
      ],
      upwardRevisions: [
        {
          id: "up-rev-1",
          projectId: "p-aff",
          contractId: "up-parent",
          amountNature: "fixed",
          amountCents: 650_000_00n,
          reason: "调增对上合同额",
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          createdAt: t3
        }
      ],
      ownerContracts: [
        {
          id: "ow-pending",
          projectId: "p-self",
          contractCode: "YZ-001",
          contractName: "自营业主总包合同",
          ownerName: "市建设局",
          generalContractorNameSnapshot: "我方建工",
          affiliateNameSnapshot: null,
          amountCents: 1_000_000_00n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          voidedAt: null,
          withdrawnAt: null,
          createdAt: t3,
          updatedAt: t3
        },
        {
          id: "ow-eff",
          projectId: "p-self",
          contractCode: "YZ-EFF",
          contractName: "已生效业主合同",
          ownerName: "市建设局",
          generalContractorNameSnapshot: "我方建工",
          amountCents: 2_000_000_00n,
          status: "effective",
          recordedByUserId: "u-staff",
          voidedAt: null,
          withdrawnAt: null,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      ownerSupplements: [
        {
          id: "ows-pending",
          projectId: "p-self",
          ownerContractId: "ow-eff",
          supplementCode: "YZ-SUP-1",
          supplementName: "业主增项补充协议",
          changeDirection: "increase",
          amountDeltaCents: 80_000_00n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          voidedAt: null,
          withdrawnAt: null,
          createdAt: t4,
          updatedAt: t4,
          ownerContract: {
            contractCode: "YZ-EFF",
            contractName: "已生效业主合同",
            ownerName: "市建设局",
            generalContractorNameSnapshot: "我方建工",
            affiliateNameSnapshot: null
          }
        }
      ],
      signedChanges: [
        {
          id: "sc-pending",
          contractId: "c-multi",
          baseVersionId: "v-multi-1",
          sequenceNo: 1,
          status: "pending_review",
          summary: "钢筋增量补充",
          amountDeltaYuan: new Prisma.Decimal("15000.5000"),
          submittedByUserId: "u-staff",
          reviewedAt: null,
          reviewReason: null,
          createdAt: t4
        },
        {
          id: "sc-approved",
          contractId: "c-multi",
          baseVersionId: "v-multi-1",
          sequenceNo: 2,
          status: "approved",
          summary: "已复核补充",
          amountDeltaYuan: new Prisma.Decimal("1000.0000"),
          submittedByUserId: "u-staff",
          reviewedAt: t4,
          reviewReason: null,
          createdAt: t3
        }
      ]
    });

    const inProgress = await service.listUnified("u-dir", { view: "in_progress", pageSize: 50 });
    const myDrafts = await service.listUnified("u-dir", { view: "my_drafts", pageSize: 50 });
    const returned = await service.listUnified("u-dir", { view: "returned_for_revision", pageSize: 50 });
    const ended = await service.listUnified("u-dir", { view: "ended", pageSize: 50 });

    // 1A: effective rows NEVER appear in any workbench bucket
    const allRowKeys = [
      ...inProgress.items,
      ...myDrafts.items,
      ...returned.items,
      ...ended.items
    ].map((r) => r.rowKey);
    expect(allRowKeys).not.toContain("contract_version:v-multi-1");
    expect(allRowKeys).not.toContain("contract_version:v-draft2-1");
    expect(allRowKeys).not.toContain("external_application:ext-eff");
    expect(allRowKeys).not.toContain("owner_contract:ow-eff");
    expect(allRowKeys).not.toContain("contract_signed_change:sc-approved");
    // Every workbench row has canInitiatePayment === false
    expect(inProgress.items.every((r) => r.canInitiatePayment === false)).toBe(true);

    // in_progress contains: v-multi-2, v-v2-arch, v-tk-out, af-orig, af-sup, up-pending, up-rev-1, ow-pending, ows-pending, sc-pending = 10
    expect(inProgress.viewCounts.in_progress).toBe(10);
    expect(
      inProgress.stageCounts.in_approval +
        inProgress.stageCounts.pending_seal +
        inProgress.stageCounts.pending_archive_upload +
        inProgress.stageCounts.pending_archive_confirm_or_confirm
    ).toBe(inProgress.viewCounts.in_progress);
    expect(inProgress.stageCounts.returned_for_revision).toBe(inProgress.viewCounts.returned_for_revision);

    // B10: v-multi-2 carries real Contract.id (NOT versionId!) and 4-decimal precision
    const v2Change = inProgress.items.find((r) => r.entityId === "v-multi-2");
    expect(v2Change).toMatchObject({
      contractId: "c-multi",
      versionNo: 2,
      isSupplementOrChange: true,
      sourceMode: "supplement_change",
      stage: "in_approval",
      amountYuan: "120000.1234",
      amountDisplay: "¥120,000.1234"
    });

    // B14 & B7: V2 archive review overlays to pending_archive_confirm for contract_director + empty V2 amount shows "无固定总价"
    const v2Arch = inProgress.items.find((r) => r.entityId === "v-v2-arch");
    expect(v2Arch).toMatchObject({
      contractId: "c-v2-arch",
      status: "pending_archive_confirm",
      stage: "pending_archive_confirm",
      amountYuan: null,
      amountDisplay: "无固定总价",
      primaryActionLabel: "去归档确认",
      isMyTurn: true
    });

    // Outside historical takeover is classified as outside, NEVER inside!
    const tkOut = inProgress.items.find((r) => r.entityId === "v-tk-out");
    expect(tkOut).toMatchObject({
      relationship: "outside",
      sourceMode: "legacy_takeover",
      stage: "pending_confirm"
    });

    // 4 classes of in-progress supplements/revisions all visible (B13)
    expect(inProgress.items.find((r) => r.entityId === "af-sup")).toMatchObject({
      recordKind: "affiliate_contract_fact",
      isSupplementOrChange: true,
      sourceMode: "supplement_change"
    });
    expect(inProgress.items.find((r) => r.entityId === "up-rev-1")).toMatchObject({
      recordKind: "upward_amount_revision",
      relationship: "upward",
      isSupplementOrChange: true,
      code: "DS-CONF"
    });
    expect(inProgress.items.find((r) => r.entityId === "ows-pending")).toMatchObject({
      recordKind: "owner_contract_supplement",
      relationship: "owner",
      isSupplementOrChange: true
    });
    expect(inProgress.items.find((r) => r.entityId === "sc-pending")).toMatchObject({
      recordKind: "contract_signed_change",
      contractId: "c-multi",
      isSupplementOrChange: true,
      amountDisplay: "+¥15,000.50"
    });

    // B10 & B17/B20: unsubmitted v2 draft enters my_drafts (canDeleteDraft=false), pristine v1 draft enters my_drafts (canDeleteDraft=true)
    expect(myDrafts.items.map((r) => r.entityId).sort()).toEqual(["v-draft2-2", "v-pristine"]);
    expect(myDrafts.items.find((r) => r.entityId === "v-draft2-2")?.canDeleteDraft).toBe(false);
    expect(myDrafts.items.find((r) => r.entityId === "v-pristine")?.canDeleteDraft).toBe(true);

    // B13: withdrawn ExternalContractApplication (status="draft" + approval="withdrawn") enters returned_for_revision
    expect(returned.items.map((r) => r.entityId)).toEqual(["ext-wd"]);
    expect(returned.items[0]).toMatchObject({
      statusLabel: "已撤回待修改",
      returnReason: "金额填写有误撤回"
    });

    // B15: ended rows have empty currentHandlerLabel, isMyTurn=false, retentionProtected & canToggleRetention accurate
    expect(ended.items.map((r) => r.entityId).sort()).toEqual(["ext-rej", "v-rej"]);
    const rejContract = ended.items.find((r) => r.entityId === "v-rej");
    expect(rejContract).toMatchObject({
      currentHandlerLabel: "",
      isMyTurn: false,
      returnReason: "单价超出预算",
      retentionProtected: true,
      canToggleRetention: true,
      primaryActionLabel: "查看详情"
    });
    expect(ended.items.find((r) => r.entityId === "ext-rej")).toMatchObject({
      currentHandlerLabel: "",
      amountDisplay: "无固定总价"
    });

    // Cross counts consistency
    const cross = await service.getLedgerCrossCounts("u-dir");
    expect(cross).toEqual({
      effectiveTotal: 5,
      effectiveByCategory: { inside: 1, outside: 1, upward: 1, owner: 1 },
      unclassifiedCount: 1,
      inProgressTotal: 10,
      inProgressByCategory: { inside: 3, outside: 3, upward: 2, owner: 2 },
      inProgressUnclassifiedCount: 0
    });
    expect(inProgress.effectiveCrossCount).toEqual({
      effectiveTotal: 5,
      effectiveByCategory: { inside: 1, outside: 1, upward: 1, owner: 1 },
      unclassifiedCount: 1
    });
  });

  it("B19 role-gated primaryActionLabel & targetPath: read-only roles never receive action labels like 去确认盖章/去上传双签件/去归档确认 and never get 403 takeover routes", async () => {
    const { service } = buildHarness({
      actorRolesByProject: new Map([["p-aff", ["project_manager"]]]),
      visibleProjectIds: ["p-aff"],
      projects: [{ id: "p-aff", name: "联营项目", contractingMode: "affiliated" }],
      contracts: [
        { id: "c-seal", projectId: "p-aff", source: "system", code: "HT-S", name: "待盖章合同", counterparty: "乙1", ownerUserId: "u-staff", voidedAt: null, createdAt: t1, updatedAt: t1 },
        { id: "c-up", projectId: "p-aff", source: "system", code: "HT-U", name: "待传件合同", counterparty: "乙2", ownerUserId: "u-staff", voidedAt: null, createdAt: t1, updatedAt: t1 },
        { id: "c-cf", projectId: "p-aff", source: "system", code: "HT-C", name: "待归档合同", counterparty: "乙3", ownerUserId: "u-staff", voidedAt: null, createdAt: t1, updatedAt: t1 },
        { id: "c-tk", projectId: "p-aff", source: "historical_takeover", code: "TK-1", name: "待核对历史接管", counterparty: "乙4", ownerUserId: "u-staff", voidedAt: null, createdAt: t1, updatedAt: t1 }
      ],
      versions: [
        { id: "v-seal", contractId: "c-seal", versionNo: 1, changeType: "original", status: "approved_pending_seal", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t1, updatedAt: t1 },
        { id: "v-up", contractId: "c-up", versionNo: 1, changeType: "original", status: "seal_approved_pending_archive", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t1, updatedAt: t1 },
        { id: "v-cf", contractId: "c-cf", versionNo: 1, changeType: "original", status: "pending_archive_confirm", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t1, updatedAt: t1 },
        { id: "v-tk", contractId: "c-tk", versionNo: 1, changeType: "historical_takeover", status: "draft", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t1, updatedAt: t1 }
      ],
      takeovers: [
        { id: "tk-1", contractId: "c-tk", contractVersionId: "v-tk", projectId: "p-aff", takeoverStatus: "pending_review", createdByUserId: "u-staff", createdAt: t1, updatedAt: t1 }
      ]
    });

    const result = await service.listUnified("u-pm", { view: "in_progress" });
    expect(result.items).toHaveLength(4);
    for (const row of result.items) {
      expect(row.primaryActionLabel).toBe("查看详情");
      expect(row.isMyTurn).toBe(false);
    }
    // project_manager has no /历史合同接管 permission -> safe fallback to /合同管理/:contractId?versionId=:versionId
    expect(result.items.find((r) => r.entityId === "v-tk")?.targetPath).toBe("/合同管理/c-tk?versionId=v-tk");
  });

  it("B19 affiliate signed record pending_confirm rows omit 403 targetPath for non-overview roles (e.g. budget_staff/material_staff)", async () => {
    const fixture = {
      visibleProjectIds: ["p-aff"],
      projects: [{ id: "p-aff", name: "联营项目", contractingMode: "affiliated" }],
      affiliateFacts: [
        {
          id: "af-pending-1",
          projectId: "p-aff",
          externalContractReference: "BW-PENDING-1",
          entryKind: "original",
          effectDirection: "increase",
          affiliateNameSnapshot: "联营施工企业",
          counterpartyName: "钢材供应商",
          amountCents: 100000n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          voidedAt: null,
          createdAt: t1,
          updatedAt: t2
        }
      ],
      upwardContracts: [
        {
          id: "up-pending-1",
          projectId: "p-aff",
          contractReference: "DS-PENDING-1",
          contractName: "对上总包合同",
          affiliateNameSnapshot: "联营施工企业",
          companyEntityNameSnapshot: "我方公司",
          amountCents: 200000n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          createdAt: t1,
          updatedAt: t2
        }
      ],
      upwardRevisions: [
        {
          id: "rev-pending-1",
          projectId: "p-aff",
          contractId: "up-pending-1",
          reason: "增量修订",
          amountCents: 50000n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          createdAt: t2
        }
      ]
    };

    // budget_staff lacks PROJECT_OVERVIEW_READ_ROLE_KEYS & contract_staff -> must NOT receive 403 /合同工作台/已签补录 URL
    const budgetHarness = buildHarness({
      ...fixture,
      actorRolesByProject: new Map([["p-aff", ["budget_staff"]]])
    });
    const budgetRes = await budgetHarness.service.listUnified("u-budget", { view: "in_progress" });
    expect(budgetRes.items).toHaveLength(3);
    for (const row of budgetRes.items) {
      expect(row.targetPath).toBe("");
      expect(row.primaryActionLabel).toBe("查看摘要");
    }

    // contract_staff CAN read /合同工作台/已签补录
    const staffHarness = buildHarness({
      ...fixture,
      actorRolesByProject: new Map([["p-aff", ["contract_staff"]]])
    });
    const staffRes = await staffHarness.service.listUnified("u-staff", { view: "in_progress" });
    expect(staffRes.items.find((r) => r.entityId === "af-pending-1")).toMatchObject({
      targetPath: "/合同工作台/已签补录?type=outside&projectId=p-aff",
      primaryActionLabel: "查看详情"
    });
    expect(staffRes.items.find((r) => r.entityId === "up-pending-1")).toMatchObject({
      targetPath: "/合同工作台/已签补录?type=upward&projectId=p-aff",
      primaryActionLabel: "查看详情"
    });
  });

  it("appends ?versionId= to ContractVersion detail/workbench links for v1+v2 and ended versions", async () => {
    const { service } = buildHarness({
      actorRolesByProject: new Map([["p-aff", ["contract_staff"]]]),
      visibleProjectIds: ["p-aff"],
      projects: [{ id: "p-aff", name: "联营项目", contractingMode: "affiliated" }],
      contracts: [
        { id: "c-multi", projectId: "p-aff", source: "system", code: "HT-M", name: "多版本合同", counterparty: "乙方", ownerUserId: "u-staff", voidedAt: null, createdAt: t1, updatedAt: t3 },
        { id: "c-end", projectId: "p-aff", source: "system", code: "HT-E", name: "已放弃合同", counterparty: "乙方", ownerUserId: "u-staff", voidedAt: null, createdAt: t1, updatedAt: t2 }
      ],
      versions: [
        { id: "v-m-1", contractId: "c-multi", versionNo: 1, changeType: "original", status: "effective", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t1, updatedAt: t1 },
        { id: "v-m-2", contractId: "c-multi", versionNo: 2, changeType: "change", status: "draft", amountCents: 150n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t2, updatedAt: t3 },
        { id: "v-e-1", contractId: "c-end", versionNo: 1, changeType: "original", status: "abandoned", abandonReason: "取消", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv1", draftData: {}, createdAt: t1, updatedAt: t2 }
      ]
    });

    const drafts = await service.listUnified("u-staff", { view: "my_drafts" });
    expect(drafts.items.find((r) => r.entityId === "v-m-2")?.targetPath).toBe("/合同工作台/c-multi?versionId=v-m-2");

    const ended = await service.listUnified("u-staff", { view: "ended" });
    expect(ended.items.find((r) => r.entityId === "v-e-1")?.targetPath).toBe("/合同管理/c-end?versionId=v-e-1");
  });

  it("enforces self-operated project rule, dateFrom/dateTo on createdAt, pagination, and unpaged export (>100 rows without truncation)", async () => {
    const manyContracts = Array.from({ length: 105 }, (_, i) => ({
      id: `c-${i}`,
      projectId: "p-self",
      source: "system",
      code: `HT-${String(i).padStart(3, "0")}`,
      name: `自营合同-${i}`,
      counterparty: "供应商",
      companyEntityName: "我方建工",
      ownerUserId: "u-staff",
      voidedAt: null,
      createdAt: i < 5 ? t1 : t3,
      updatedAt: t4
    }));
    const manyVersions = manyContracts.map((c, i) => ({
      id: `v-${i}`,
      contractId: c.id,
      versionNo: 1,
      changeType: "original",
      status: "in_approval",
      amountCents: BigInt((i + 1) * 10000),
      signingSubjectType: "our_company",
      companyEntityVersionId: "cv-1",
      draftData: {},
      createdAt: c.createdAt,
      updatedAt: t4
    }));

    const { service, prisma, audit, downloadAnomalyMonitor } = buildHarness({
      projects: [{ id: "p-self", name: "自营总包项目", contractingMode: "self_operated" }],
      visibleProjectIds: ["p-self"],
      actorRolesByProject: new Map([["p-self", ["contract_staff"]]]),
      contracts: manyContracts,
      versions: manyVersions,
      externalApps: [
        {
          id: "ext-should-skip",
          applicationCode: "EXT-SKIP",
          applicationType: "outside",
          projectId: "p-self",
          contractName: "不应出现在自营项目",
          affiliateNameSnapshot: "外",
          counterpartyName: "乙",
          amountNature: "fixed",
          amountCents: 100n,
          status: "in_approval",
          applicantUserId: "u-staff",
          createdAt: t3,
          updatedAt: t3
        }
      ]
    });

    // Self-operated skips externalContractApplication query altogether
    const page1 = await service.listUnified("u-staff", {
      view: "in_progress",
      projectId: "p-self",
      dateFrom: "2026-12-09",
      dateTo: "2026-12-11",
      page: 1,
      pageSize: 20
    });
    expect(prisma.externalContractApplication.findMany).not.toHaveBeenCalled();
    expect(page1.meta).toEqual({ page: 1, pageSize: 20, total: 100, totalPages: 5 });
    expect(page1.viewCounts.in_progress).toBe(100);

    // Export exports ALL 105 rows (NOT truncated at 100!)
    const exported = await service.exportUnified("u-staff", ["p-self"], {
      view: "in_progress",
      projectId: "p-self"
    });
    expect(exported.exportedRows).toBe(105);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
    const sheet = wb.getWorksheet("合同工作台-办理中")!;
    expect(sheet.rowCount).toBe(106); // 1 header + 105 rows
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: "contract.workbench_unified.export",
        metadata: expect.objectContaining({ view: "in_progress", exportedRows: 105 })
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalled();

    // Forbidden project rejected
    await expect(
      service.listUnified("u-staff", { projectId: "p-other" })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("enforces controller position guards (excludes employee/super_admin) and DTO validation", async () => {
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, ContractController.prototype.workbenchUnified)
    ).toEqual(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, ContractController.prototype.ledgerCrossCounts)
    ).toEqual(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, ContractController.prototype.exportWorkbenchUnified)
    ).toEqual(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);

    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(
        {
          view: "in_progress",
          relationship: "inside",
          stage: "pending_archive_confirm_or_confirm",
          sourceMode: "supplement_change",
          page: "2",
          pageSize: "20"
        },
        { type: "query", metatype: ContractWorkbenchUnifiedQueryDto }
      )
    ).resolves.toMatchObject({ view: "in_progress", stage: "pending_archive_confirm_or_confirm" });

    await expect(
      pipe.transform({ view: "bogus" }, { type: "query", metatype: ContractWorkbenchUnifiedQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      pipe.transform({ unknownField: "x" }, { type: "query", metatype: ContractWorkbenchUnifiedQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);

    // Export DTO accepts frontend visible column keys while still forbidding unknown fields
    await expect(
      pipe.transform(
        {
          view: "in_progress",
          columns: "relationship,sourceMode,code,name,amountDisplay,statusLabel"
        },
        { type: "query", metatype: ContractWorkbenchUnifiedExportQueryDto }
      )
    ).resolves.toMatchObject({
      view: "in_progress",
      columns: "relationship,sourceMode,code,name,amountDisplay,statusLabel"
    });

    await expect(
      pipe.transform(
        { view: "in_progress", columns: ["code", "name"] },
        { type: "query", metatype: ContractWorkbenchUnifiedExportQueryDto }
      )
    ).resolves.toMatchObject({ view: "in_progress", columns: ["code", "name"] });

    await expect(
      pipe.transform({ unknownField: "x" }, { type: "query", metatype: ContractWorkbenchUnifiedExportQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("supports projectName sorting and frontend visible column selection on export", async () => {
    const { service } = buildHarness({
      projects: [
        { id: "p-b", name: "乙项目", contractingMode: "self_operated" },
        { id: "p-a", name: "甲项目", contractingMode: "self_operated" }
      ],
      visibleProjectIds: ["p-b", "p-a"],
      contracts: [
        { id: "c-b", projectId: "p-b", source: "system", code: "HT-B", name: "乙合同", counterparty: "乙方B", ownerUserId: "u-dir", voidedAt: null, createdAt: t1, updatedAt: t2 },
        { id: "c-a", projectId: "p-a", source: "system", code: "HT-A", name: "甲合同", counterparty: "乙方A", ownerUserId: "u-dir", voidedAt: null, createdAt: t1, updatedAt: t1 }
      ],
      versions: [
        { id: "v-b", contractId: "c-b", versionNo: 1, changeType: "original", status: "in_approval", amountCents: 10000n, signingSubjectType: "our_company", companyEntityVersionId: "cv-1", draftData: {}, createdAt: t1, updatedAt: t2 },
        { id: "v-a", contractId: "c-a", versionNo: 1, changeType: "original", status: "in_approval", amountCents: 20000n, signingSubjectType: "our_company", companyEntityVersionId: "cv-1", draftData: {}, createdAt: t1, updatedAt: t1 }
      ]
    });

    const asc = await service.listUnified("u-dir", { view: "in_progress", sort: "projectName:asc" });
    const desc = await service.listUnified("u-dir", { view: "in_progress", sort: "projectName:desc" });
    expect(asc.items.map((r) => r.projectName)).toEqual(["甲项目", "乙项目"]);
    expect(desc.items.map((r) => r.projectName)).toEqual(["乙项目", "甲项目"]);

    const exported = await service.exportUnified("u-dir", ["p-a", "p-b"], {
      view: "in_progress",
      columns: "relationship,code,name,amountDisplay"
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
    const sheet = wb.getWorksheet("合同工作台-办理中")!;
    const headers = (sheet.getRow(1).values as unknown[]).slice(1);
    expect(headers).toEqual(["合同分类", "业务编号", "合同/业务名称", "所属项目", "金额（元）", "金额说明"]);
  });

  it("enforces draft privacy boundaries across roles and supports stage/relationship/keyword/sort filters", async () => {
    const sharedFixture = {
      projects: [{ id: "p-aff", name: "联营示范项目", contractingMode: "affiliated" }],
      visibleProjectIds: ["p-aff"],
      contracts: [
        { id: "c-other-draft", projectId: "p-aff", source: "system", code: null, temporaryCode: "TMP-OTHER", name: "他人草稿", counterparty: "乙A", ownerUserId: "u-other", voidedAt: null, createdAt: t1, updatedAt: t1 },
        { id: "c-own-draft", projectId: "p-aff", source: "system", code: null, temporaryCode: "TMP-OWN", name: "本人草稿", counterparty: "乙B", ownerUserId: "u-staff", voidedAt: null, createdAt: t2, updatedAt: t2 }
      ],
      versions: [
        { id: "v-other", contractId: "c-other-draft", versionNo: 1, changeType: "original", status: "draft", amountCents: 100n, signingSubjectType: "our_company", companyEntityVersionId: "cv-1", draftData: {}, createdAt: t1, updatedAt: t1 },
        { id: "v-own", contractId: "c-own-draft", versionNo: 1, changeType: "original", status: "draft", amountCents: 200n, signingSubjectType: "our_company", companyEntityVersionId: "cv-1", draftData: {}, createdAt: t2, updatedAt: t2 }
      ],
      externalApps: [
        {
          id: "ext-other-draft",
          applicationCode: "EXT-OTHER",
          applicationType: "outside",
          projectId: "p-aff",
          contractName: "他人表外草稿",
          affiliateNameSnapshot: "施工企业",
          counterpartyName: "乙C",
          amountNature: "fixed",
          amountCents: 300n,
          status: "draft",
          applicantUserId: "u-other",
          approvalInstanceId: null,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      ownerContracts: [
        {
          id: "ow-other-draft",
          projectId: "p-aff",
          contractCode: "YZ-OTHER",
          contractName: "他人业主草稿",
          ownerName: "业主",
          affiliateNameSnapshot: "施工企业",
          amountCents: 400n,
          status: "draft",
          recordedByUserId: "u-other",
          voidedAt: null,
          withdrawnAt: null,
          createdAt: t1,
          updatedAt: t1
        }
      ]
    };

    // contract_staff sees ONLY own draft
    const staffHarness = buildHarness({
      ...sharedFixture,
      actorRolesByProject: new Map([["p-aff", ["contract_staff"]]])
    });
    const staffDrafts = await staffHarness.service.listUnified("u-staff", { view: "my_drafts" });
    expect(staffDrafts.items.map((r) => r.entityId)).toEqual(["v-own"]);

    // Project-scoped contract_director (no global role) supervising another user's draft gets read-only /合同管理/:id?versionId= and canDeleteDraft=false (B17)
    const dirHarness = buildHarness({
      ...sharedFixture,
      actorRolesByProject: new Map([["p-aff", ["contract_director"]]])
    });
    const dirDrafts = await dirHarness.service.listUnified("u-dir", {
      view: "my_drafts",
      sort: "amount:desc"
    });
    // R2 P1-2: contract_director supervises ONLY ordinary Contract drafts ("v-own", "v-other"),
    // NOT other users' ExternalContractApplication ("ext-other-draft") or ProjectOwnerContract ("ow-other-draft") drafts.
    expect(dirDrafts.items.map((r) => r.entityId)).toEqual([
      "v-own",
      "v-other"
    ]);
    expect(dirDrafts.items.find((r) => r.entityId === "v-other")).toMatchObject({
      targetPath: "/合同管理/c-other-draft?versionId=v-other",
      primaryActionLabel: "查看详情",
      canDeleteDraft: false
    });

    // Global contract_director supervising another user's pristine draft gets canDeleteDraft=true AND workbench targetPath with versionId (B17)
    const globalDirHarness = buildHarness({
      ...sharedFixture,
      globalRoleKeys: ["contract_director"],
      actorRolesByProject: new Map([["p-aff", ["contract_director"]]])
    });
    const globalDirDrafts = await globalDirHarness.service.listUnified("u-dir", {
      view: "my_drafts",
      sort: "amount:desc"
    });
    expect(globalDirDrafts.items.find((r) => r.entityId === "v-other")).toMatchObject({
      targetPath: "/合同工作台/c-other-draft?versionId=v-other",
      primaryActionLabel: "查看详情",
      canDeleteDraft: true
    });
  });

  it("P1-3 + P1-9 + P1-10: restricts returned items across sources ②/⑤A/⑤B/⑥/④B, preserves Wave 3 upwardRevision & cancelled signedChange, and balances inProgressUnclassifiedCount", async () => {
    const t1 = new Date("2026-12-01T02:00:00.000Z");
    const fixture = {
      projects: [{ id: "p-aff", name: "联营项目", contractingMode: "affiliated" }],
      contracts: [
        {
          id: "c-uncls",
          projectId: "p-aff",
          code: "HT-UNCLS",
          temporaryCode: null,
          name: "待分类合同",
          counterparty: "乙方",
          ownerUserId: "u-staff",
          contractTypeKey: "subcontract",
          source: "new",
          voidedAt: null,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      versions: [
        {
          id: "v-uncls-1",
          contractId: "c-uncls",
          versionNo: 1,
          changeType: "original",
          status: "in_approval",
          signingSubjectType: "unknown_legacy",
          amountCents: 10000n,
          amountLimitType: "fixed",
          numericProtocolVersion: 1,
          draftRevision: 1,
          firstSubmittedAt: t1,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      externalApps: [
        {
          id: "ext-ret-other",
          projectId: "p-aff",
          applicationCode: "BW-RET-1",
          applicationType: "outside",
          contractName: "他人退回表外申请",
          affiliateNameSnapshot: "施工企业",
          counterpartyName: "供应商",
          amountNature: "fixed",
          amountCents: 5000n,
          status: "returned_for_revision",
          applicantUserId: "u-other",
          approvalInstanceId: null,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      ownerContracts: [
        {
          id: "ow-ret-other",
          projectId: "p-aff",
          contractCode: "YZ-RET-1",
          contractName: "他人退回业主合同",
          ownerName: "业主",
          affiliateNameSnapshot: "施工企业",
          amountCents: 8000n,
          status: "returned",
          recordedByUserId: "u-other",
          voidedAt: null,
          withdrawnAt: null,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      ownerSupplements: [
        {
          id: "ows-ret-other",
          projectId: "p-aff",
          ownerContractId: "ow-ret-other",
          supplementCode: "YZ-SUP-RET",
          supplementName: "他人退回业主补协",
          changeDirection: "increase",
          amountDeltaCents: 2000n,
          status: "withdrawn",
          recordedByUserId: "u-other",
          voidedAt: null,
          withdrawnAt: t1,
          createdAt: t1,
          updatedAt: t1
        }
      ],
      upwardRevisions: [
        {
          id: "uprev-draft-other",
          projectId: "p-aff",
          contractId: "up-parent-1",
          amountCents: 12000n,
          reason: "对上修订草稿",
          status: "draft",
          recordedByUserId: "u-other",
          createdAt: t1
        },
        {
          id: "uprev-ret-other",
          projectId: "p-aff",
          contractId: "up-parent-1",
          amountCents: 13000n,
          reason: "对上修订退回",
          status: "returned",
          recordedByUserId: "u-other",
          createdAt: t1
        },
        {
          id: "uprev-cancelled",
          projectId: "p-aff",
          contractId: "up-parent-1",
          amountCents: 14000n,
          reason: "对上修订已取消",
          status: "cancelled",
          recordedByUserId: "u-other",
          createdAt: t1
        }
      ],
      signedChanges: [
        {
          id: "sc-draft-other",
          contractId: "c-uncls",
          baseVersionId: "v-uncls-1",
          sequenceNo: 2,
          amountDeltaYuan: "300.0000",
          status: "draft",
          submittedByUserId: "u-other",
          reviewReason: null,
          reviewedAt: null,
          createdAt: t1
        },
        {
          id: "sc-cancelled",
          contractId: "c-uncls",
          baseVersionId: "v-uncls-1",
          sequenceNo: 1,
          amountDeltaYuan: "500.0000",
          status: "cancelled",
          submittedByUserId: "u-other",
          reviewReason: "已取消",
          reviewedAt: t1,
          createdAt: t1
        }
      ]
    };

    // Ordinary non-owner (engineering_foreman) MUST NOT see any of u-other's draft/returned rows across ②/⑤A/⑤B/④B/⑥
    const foremanHarness = buildHarness({
      ...fixture,
      actorRolesByProject: new Map([["p-aff", ["engineering_foreman"]]])
    });
    const foremanReturned = await foremanHarness.service.listUnified("u-foreman", {
      view: "returned_for_revision"
    });
    expect(foremanReturned.items).toHaveLength(0);
    const foremanDrafts = await foremanHarness.service.listUnified("u-foreman", {
      view: "my_drafts"
    });
    expect(foremanDrafts.items).toHaveLength(0);
    // Ended items (cancelled signedChange + cancelled upwardRevision) ARE visible in ended!
    const foremanEnded = await foremanHarness.service.listUnified("u-foreman", { view: "ended" });
    expect(foremanEnded.items.map((r) => r.entityId).sort()).toEqual([
      "sc-cancelled",
      "uprev-cancelled"
    ]);

    // R2 P1-2: contract_director only supervises ordinary Contract drafts; non-Contract drafts/returned rows
    // (ExternalContractApplication, ProjectOwnerContract, ProjectOwnerContractSupplement, UpwardContractAmountRevision, ContractSignedChange)
    // remain strictly private to the creator/applicant so workbench rows never lead to 403 detail views.
    const dirHarness = buildHarness({
      ...fixture,
      actorRolesByProject: new Map([["p-aff", ["contract_director"]]])
    });
    const dirReturned = await dirHarness.service.listUnified("u-dir", {
      view: "returned_for_revision"
    });
    expect(dirReturned.items).toHaveLength(0);
    const dirDrafts = await dirHarness.service.listUnified("u-dir", { view: "my_drafts" });
    expect(dirDrafts.items).toHaveLength(0);

    // Owner u-other CAN see all of their own draft & returned rows across ②/⑤A/⑤B/④B/⑥
    const ownerHarness = buildHarness({
      ...fixture,
      actorRolesByProject: new Map([["p-aff", ["contract_staff"]]])
    });
    const ownerReturned = await ownerHarness.service.listUnified("u-other", {
      view: "returned_for_revision"
    });
    expect(ownerReturned.items.map((r) => r.entityId).sort()).toEqual([
      "ext-ret-other",
      "ow-ret-other",
      "ows-ret-other",
      "uprev-ret-other"
    ]);
    const ownerDrafts = await ownerHarness.service.listUnified("u-other", { view: "my_drafts" });
    expect(ownerDrafts.items.map((r) => r.entityId).sort()).toEqual([
      "sc-draft-other",
      "uprev-draft-other"
    ]);

    // P1-9: getLedgerCrossCounts includes inProgressUnclassifiedCount conserving inProgressTotal
    const cross = await dirHarness.service.getLedgerCrossCounts("u-dir", "p-aff");
    expect(cross.inProgressTotal).toBe(1);
    expect(cross.inProgressUnclassifiedCount).toBe(1);
    expect(
      cross.inProgressByCategory.inside +
        cross.inProgressByCategory.outside +
        cross.inProgressByCategory.upward +
        cross.inProgressByCategory.owner +
        (cross.inProgressUnclassifiedCount ?? 0)
    ).toBe(cross.inProgressTotal);
  });

  it("P1-G: routes pending owner contract supplement with voided parent ownerContract to ended instead of in_progress", async () => {
    const t1 = new Date("2026-12-01T02:00:00.000Z");
    const harness = buildHarness({
      projects: [{ id: "p-aff", name: "联营项目", contractingMode: "affiliated" }],
      actorRolesByProject: new Map([["p-aff", ["contract_director"]]]),
      ownerSupplements: [
        {
          id: "ows-orphan-1",
          projectId: "p-aff",
          ownerContractId: "ow-voided-1",
          supplementCode: "YZ-SUP-ORPHAN",
          supplementName: "孤儿补充协议",
          changeDirection: "increase",
          amountDeltaCents: 50000n,
          status: "pending_confirm",
          recordedByUserId: "u-staff",
          voidedAt: null,
          withdrawnAt: null,
          createdAt: t1,
          updatedAt: t1,
          ownerContract: {
            contractCode: "YZ-VOID-1",
            contractName: "已作废业主主合同",
            ownerName: "业主甲",
            affiliateNameSnapshot: "施工企业",
            status: "voided",
            voidedAt: t1
          }
        }
      ]
    });

    const inProgress = await harness.service.listUnified("u-dir", { view: "in_progress" });
    expect(inProgress.items).toHaveLength(0);

    const ended = await harness.service.listUnified("u-dir", { view: "ended" });
    expect(ended.items).toHaveLength(1);
    expect(ended.items[0]).toMatchObject({
      entityId: "ows-orphan-1",
      isMyTurn: false,
      primaryActionLabel: "查看详情"
    });
  });
});
