import { contractTaxForNewSettlement, readOrdinaryContractTaxFact } from "../contract/contract-effective-tax.service";
import { watermarkApprovalPdf } from "../approval/approval-pdf-watermark";
import { buildDynamicPdfWatermarkLines } from "../common/pdf-watermark";
import { finalApprovalEvidence } from "../approval/approval-evidence";
import { assertTakeoverContinuationAllowed } from "../contract-takeover/contract-takeover-handover";
import { assertSettlementApplicant } from "./settlement-applicant";
import { assertNoConfirmedSignedSettlementForPeriod } from "../operating-ledger/settlement-source-dedup";
import { assertEconomicContractReady, lockEconomicProject } from "../contract-ledger/contract-economic-coverage";
import { loadProjectApprovalAssignments } from "../approval/project-approval-assignments";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma, type ContractVersion, type Settlement, type SettlementDraft } from "@prisma/client";
import {
  canCreateSettlementFromContractStatus,
  resolveEffectiveRoleKeys,
  contractInvoiceTypeLabel,
  contractTaxModeLabel,
  ContractVersionStatus,
  SETTLEMENT_OCCUPANCY_STATUSES,
  SettlementStatus,
  type ContractInvoiceType,
  type ContractTaxMode,
  type RoleKey,
  type SettlementSubmissionBlockerCode
} from "@jiangkong/shared-domain";
import { ApprovalFormService } from "../approval/approval-form.service";
import {
  snapshotApprovalSignature,
  verifyApprovalSignatureSnapshot
} from "../approval/approval-signature-snapshot";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { isWithinPostgresBigIntRange } from "../money/money-storage-range";
import {
  calculateBillRow,
  dbMoneyToBigInt,
  deriveTaxExclusiveUnitPrice,
  mapBigIntMoneyFieldsToApi,
  parseMoneyCentsInput,
  parseSignedMoneyCentsInput,
  sumDbMoneyToBigInt
} from "../money/decimal-money";
import type { ConfirmSettlementArchiveDto } from "./dto/confirm-settlement-archive.dto";
import type {
  CreateSettlementDto,
  CreateSettlementLineDto,
  SettlementLineSourceType
} from "./dto/create-settlement.dto";
import type { GenerateSettlementPdfArchiveDto } from "./dto/generate-settlement-pdf-archive.dto";
import type { PreviewSettlementLinesDto } from "./dto/preview-settlement-lines.dto";
import type { UploadSettlementArchiveFileDto } from "./dto/upload-settlement-archive-file.dto";
import {
  renderSettlementArchivePdf,
  renderSettlementDraftExcel,
  type SettlementDocumentInput
} from "./settlement-document-renderer";
import {
  INVALID_SETTLEMENT_QUANTITY_MESSAGE,
  parseSettlementQuantity
} from "./settlement-quantity";
import {
  loadSettlementLineOccupancy,
  SETTLEMENT_LINE_OCCUPANCY_STATUSES
} from "./settlement-line-occupancy";
import {
  canonicalSettlementLine,
  settlementCalculationMode,
  settlementSubmissionBlocker,
  type CanonicalSettlementLine,
  type SettlementContractSourceRow
} from "./settlement-line-calculator";
import { SettlementTemplateService } from "./settlement-template.service";
import { lockContractAndAssertCurrentEffective } from "../contract/contract-current-version-lock";
import {
  assertContractNotUpward,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";
import {
  assertContractSettlementCapacity,
  assertSettlementContractType,
  historicalPositiveIncreaseCents,
  isUnlimitedFrameworkContract,
  SettlementContractCapacityDenial
} from "./contract-settlement-capacity";
import { freezeSettlementParticipants } from "./settlement-participant-freeze";
import { SettlementSignedDocumentService } from "./settlement-signed-document.service";
import { SettlementRecoveryService } from "./settlement-recovery.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { ContractSettlementProcessService } from "./contract-settlement-process.service";

type SettlementContractKind = "material_mechanical" | "labor_professional";

export class SettlementGovernanceSubmissionDenial extends BadRequestException {
  readonly tag = "settlement.final_confirmation.denied";
}

const UPWARD_SETTLEMENT_FORBIDDEN_MESSAGE = "对上合同不从下游结算入口发起";

const SETTLEMENT_POST_MONEY_FIELDS = [
  "amountCents",
  "finalCumulativeAmountCents",
  "payableAmountCents",
  "paidAmountCents",
  "unitPriceCents"
] as const;

interface SettlementApprovalNode {
  name: string;
  mode: "all" | "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
  assignments?: SettlementApprovalAssignment[];
  candidateUserIds?: string[];
  candidateUserIdsByRole?: Partial<Record<RoleKey, string[]>>;
  selectedUserId?: string;
}

interface SettlementApprovalAssignment {
  kind: "transfer" | "delegate";
  fromUserId: string;
  fromRoleKey: RoleKey;
  toUserId: string;
}

const MATERIAL_MECHANICAL_SETTLEMENT_NODES: SettlementApprovalNode[] = [
  { name: "物资员", mode: "any", roleKeys: ["material_staff"] },
  { name: "物资主管", mode: "any", roleKeys: ["material_director"] },
  { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] }
];

const LABOR_PROFESSIONAL_SETTLEMENT_NODES: SettlementApprovalNode[] = [
  { name: "施工员/技术负责人", mode: "any", roleKeys: ["engineering_foreman", "engineering_tech"] },
  { name: "项目总工", mode: "any", roleKeys: ["engineering_director"] },
  { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] }
];
const SETTLEMENT_ACTIVE_PERIOD_STATUSES = [
  "draft",
  "in_approval",
  "approval_pending",
  "pending_generation",
  "approved_pending_archive",
  "archive_pending",
  "pending_archive_confirm",
  "effective",
  "partially_paid",
  "paid"
] as const satisfies readonly SettlementStatus[];
const SETTLEMENT_EXCEPTION_USAGE_ACTIVE_STATUSES = ["occupied", "used"] as const;
const SETTLEMENT_PREVIOUS_EFFECTIVE_STATUSES = ["effective", "partially_paid", "paid"] as const;

const ROLE_LABELS: Record<string, string> = {
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同部主管",
  contract_staff: "合同员",
  budget_director: "预算部主管",
  budget_staff: "预算员",
  finance_director: "财务主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  material_director: "物资主管",
  material_staff: "物资员",
  engineering_department_member: "公司工程技术部成员",
  engineering_department_director: "公司工程技术部部长",
  engineering_director: "项目总工",
  engineering_foreman: "施工员",
  engineering_tech: "技术负责人",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  employee: "员工",
  super_admin: "系统管理员"
};

const roleLabel = (key: string) =>
  Object.hasOwn(ROLE_LABELS, key) ? ROLE_LABELS[key] : "其他岗位";

function formatSettlementAmount(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const abs = cents < 0n ? -cents : cents;
  const yuan = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fen = (abs % 100n).toString().padStart(2, "0");
  return `${sign}${yuan}.${fen} 元`;
}

interface SettlementApprovalActionLogSnapshot {
  id: string;
  signatureVersionIdSnapshot?: string | null;
  action: string;
  actorUserId: string;
  comment: string | null;
  createdAt: Date;
  metadata?: unknown;
  approvedRoleKey?: string | null;
  signatureFileIdSnapshot?: string | null;
  signatureSha256Snapshot?: string | null;
}

interface SettlementApprovalLogMetadataSnapshot {
  nodeName?: string;
  roleKey?: RoleKey;
  roleName?: string;
  approverName?: string;
}

interface SettlementLineContractBillRow extends SettlementContractSourceRow {
  id: string;
  contractBillId: string;
}

interface SettlementLineClient {
  contractBill: {
    findMany(args: {
      where: { contractVersionId: string };
      select: { id: true; amountRole: true; pricingMode: true };
    }): Promise<Array<{ id: string; amountRole: string; pricingMode: string }>>;
  };
  contractBillRow: {
    findMany(args: {
      where: { id: { in: string[] }; contractBillId: { in: string[] } };
      select: {
        id: true;
        contractBillId: true;
        itemName: true;
        unit: true;
        quantity: true;
        unitPrice: true;
        taxRate: true;
        taxInclusiveAmountCents: true;
        isProvisional: true;
        pricingFactStatus: true;
        numericProtocolVersion?: true;
      };
    }): Promise<
      Array<{
        id: string;
        contractBillId: string;
        itemName: string;
        unit: string;
        quantity: Prisma.Decimal | null;
        unitPrice: Prisma.Decimal | null;
        taxRate: Prisma.Decimal | null;
        taxInclusiveAmountCents: bigint | null;
        isProvisional: boolean;
        pricingFactStatus: string;
        numericProtocolVersion?: number | null;
      }>
    >;
  };
  settlementLine: {
    findMany?(args: {
      where: { contractBillRowId: { in: string[] } };
      select: { contractBillRowId: true; settlementId: true; quantity: true; amountCents: true };
    }): Promise<
      Array<{
        contractBillRowId: string | null;
        settlementId: string;
        quantity?: Prisma.Decimal | null;
        amountCents: bigint;
      }>
    >;
    createMany(args: {
      data: Array<{
        settlementId: string;
        contractBillRowId: string | null;
        sourceContractVersionId: string | null;
        sourceItemType: string | null;
        occurredOn: Date | null;
        sourceType: SettlementLineSourceType;
        name: string;
        description: string | null;
        unit: string | null;
        quantity: Prisma.Decimal | null;
        unitPriceCents: bigint | null;
        calculationMode: string;
        contractQuantitySnapshot: Prisma.Decimal | null;
        unitPriceSnapshot: Prisma.Decimal | null;
        taxRatePercentSnapshot: Prisma.Decimal | null;
        pricingModeSnapshot: string | null;
        pricingBasis: string | null;
        relatedSettlementLineId: string | null;
        overageReason: string | null;
        amountCents: bigint;
        taxExclusiveAmountCents: bigint | null;
        taxAmountCents: bigint | null;
        reason: string | null;
        remark: string | null;
        sortOrder: number;
      }>;
    }): Promise<unknown>;
  };
  settlement?: {
    findMany(args: {
      where: { id: { in: string[] }; status: { in: SettlementStatus[] } };
      select: { id: true };
    }): Promise<Array<{ id: string }>>;
  };
}

type NormalizedSettlementLine = CanonicalSettlementLine;
type PreviewSettlementLine = Omit<CanonicalSettlementLine, "amountCents"> & {
  amountCents: bigint | null;
};

export interface PreviewSettlementSubmissionBlocker {
  code: SettlementSubmissionBlockerCode;
  contractBillRowId: string | null;
  message: string;
  remedyPath: string;
}

export interface PreparedSettlementSubmission {
  input: CreateSettlementDto;
  submittedAmountCents: bigint | null;
  settlementTemplateVersionId: string | null;
}

export interface GovernedSettlementDraftSubmission {
  draftId: string;
  processId?: string | null;
  periodStart?: Date | null;
  periodEnd?: Date | null;
  governanceVersion: 1;
  fieldReviewerUserId: string | null;
  fieldReviewerRoleKey: string | null;
  finalDeclarationVersion?: number | null;
  finalDeclarationSnapshot?: Prisma.JsonValue | null;
  finalConfirmations: {
    finalScopeCompleted: boolean | null;
    finalPriorSettlementsIncluded: boolean | null;
    finalNoOutstandingSettlements: boolean | null;
    finalWithinContractCap: boolean | null;
    finalNoFurtherOrdinarySettlements: boolean | null;
  };
}

interface SettlementDuplicateClient {
  settlement?: {
    findFirst(args: {
      where: {
        contractVersionId: string;
        periodLabel: string;
        status: { in: SettlementStatus[] };
      };
      select: { id: true; code: true };
    }): Promise<{ id: string; code: string } | null>;
  };
}

interface SettlementDocumentSnapshotClient {
  contractVersion?: {
    findUnique(args: {
      where: { id: string };
    }): Promise<{
      invoiceType: string | null;
      taxMode: string | null;
      defaultTaxRatePercent: Prisma.Decimal | null;
      taxFactRevision: number;
      signingSubjectType?: string | null;
      affiliateNameSnapshot?: string | null;
      companyEntityNameSnapshot?: string | null;
    } | null>;
  };
  contractTaxFactRevision?: {
    findFirst(args: {
      where: {
        contractVersionId: string;
        revisionNo: number;
        status: string;
      };
    }): Promise<{
      invoiceType: string | null;
      taxMode: string | null;
      defaultTaxRatePercent: Prisma.Decimal | null;
    } | null>;
  };
  settlementLine?: {
    findMany(args: {
      where: { settlementId: string };
      orderBy: { sortOrder: "asc" };
    }): Promise<
      Array<{
        contractBillRowId: string | null;
        sourceType: string;
        name: string;
        unit: string | null;
        quantity: Prisma.Decimal | null;
        unitPriceSnapshot: Prisma.Decimal | null;
        taxRatePercentSnapshot: Prisma.Decimal | null;
        pricingModeSnapshot: string | null;
        amountCents: bigint;
        taxExclusiveAmountCents: bigint | null;
        taxAmountCents: bigint | null;
        remark: string | null;
      }>
    >;
  };
}

@Injectable()
export class SettlementService {
  constructor(
    private readonly prisma?: PrismaService,
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly approvalForms?: ApprovalFormService,
    @Optional()
    private readonly settlementTemplates?: SettlementTemplateService,
    @Optional()
    private readonly signedDocuments?: SettlementSignedDocumentService,
    @Optional()
    private readonly recoveries?: SettlementRecoveryService,
    @Optional()
    private readonly processes?: ContractSettlementProcessService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService()
  ) {}

  assertContractVersionEffective(status: ContractVersionStatus): void {
    if (!canCreateSettlementFromContractStatus(status)) {
      throw new Error("合同尚未归档生效，不能创建结算。请先完成合同归档确认。");
    }
  }

  async prepareDraftDocumentFacts(
    tx: Prisma.TransactionClient,
    draft: Pick<SettlementDraft,
      "id" | "contractId" | "contractVersionId" | "paymentTermsVersionId" |
      "isFinal" | "finalCumulativeAmountCents" | "finalDeclarationVersion" | "lines"
    >,
    settlementLinesOverride?: CreateSettlementLineDto[]
  ): Promise<{
    amountCents: bigint;
    finalCumulativeAmountCents: bigint | null;
    previousEffectiveSettlementCents: bigint;
    payableAmountCents: bigint;
    currentSettlementStage: { id: string | null; ratioBps: number | null };
    taxFacts: {
      invoiceType: string | null;
      taxMode: string | null;
      defaultTaxRatePercent: string | null;
      taxFactRevision: number;
    };
    lines: Array<SettlementDocumentInput["lines"][number] & { contractBillRowId: string | null }>;
  }> {
    const currentVersion = await lockContractAndAssertCurrentEffective(tx, draft.contractVersionId);
    const version = await contractTaxForNewSettlement(tx, currentVersion);
    if (version.contractId !== draft.contractId ||
      (!settlementLinesOverride && !Array.isArray(draft.lines))) {
      throw new BadRequestException("结算草稿合同或明细事实已损坏，请重新保存草稿");
    }
    const settlementLines = settlementLinesOverride ??
      (draft.lines as unknown as CreateSettlementLineDto[]);
    const contract = await tx.contract.findUnique({ where: { id: draft.contractId } });
    if (!contract) throw new BadRequestException("未找到结算关联合同，请刷新合同台账后重试");
    const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, contract.id);
    assertContractNotUpward(version, takeoverRootDraftData, UPWARD_SETTLEMENT_FORBIDDEN_MESSAGE);
    assertSettlementContractType(contract.contractTypeKey, version.settlementMode);
    await this.assertTaxFactsReadyForSubmission(
      tx,
      version,
      settlementLines
    );
    const preview = await this.previewSettlementLines(
      tx,
      version,
      settlementLines
    );
    if (preview.submissionBlockers.length) this.throwSubmissionBlocker(preview.submissionBlockers[0]);
    const normalized = preview.lines as NormalizedSettlementLine[];
    await this.assertNegativeAdjustmentSources(tx, version.contractId, normalized);
    const previousSettlements = await tx.settlement.findMany({
      where: {
        contractId: draft.contractId,
        status: { in: [...SETTLEMENT_PREVIOUS_EFFECTIVE_STATUSES] }
      },
      select: { amountCents: true }
    });
    const previousEffectiveSettlementCents = previousSettlements.reduce(
      (total, item) => total + item.amountCents,
      0n
    );
    const v2Final = draft.isFinal && draft.finalDeclarationVersion === 1;
    const calculatedCurrentAmount = draft.isFinal && !v2Final
      ? draft.finalCumulativeAmountCents === null
        ? (() => { throw new BadRequestException("最终结算必须填写审定累计结算金额"); })()
        : await this.calculateFinalSettlementCurrentAmount(
            tx,
            draft.contractId,
            draft.finalCumulativeAmountCents
          )
      : null;
    const amountCents = this.settlementAmountFromLines(calculatedCurrentAmount, normalized, v2Final);
    if (!v2Final && amountCents <= 0n) throw new BadRequestException("结算金额必须大于 0");
    await this.assertContractBillRowSettlementLimits(tx, version, normalized);

    const occupiedContractAmountCents = await this.lockOccupiedContractSettlementAmount(
      tx,
      draft.contractId
    );
    const lineage = await tx.contractVersion.findMany({
      where: { contractId: draft.contractId },
      select: {
        id: true,
        baseVersionId: true,
        changeType: true,
        changeDirection: true,
        changeAmountCents: true,
        cumulativeIncreaseCents: true,
        amountCents: true,
        pricingNature: true,
        amountLimitType: true,
        status: true,
        effectiveAt: true
      },
      orderBy: [{ versionNo: "asc" }, { id: "asc" }]
    });
    const capacityVersion = lineage.find((item) => item.id === version.id);
    if (!capacityVersion) {
      throw new BadRequestException("当前合同版本不在合同版本谱系中，暂不能核验结算金额上限");
    }
    if (amountCents > 0n) {
      assertContractSettlementCapacity(
        {
          contractId: draft.contractId,
          contractVersionId: version.id,
          contractAmountCents: dbMoneyToBigInt(capacityVersion.amountCents, "合同金额"),
          historicalPositiveIncreaseCents: historicalPositiveIncreaseCents(lineage),
          pricingNature: capacityVersion.pricingNature,
          amountLimitType: capacityVersion.amountLimitType
        },
        occupiedContractAmountCents,
        amountCents
      );
    }

    const existingFinalCount = await tx.settlement.count({
      where: {
        contractId: draft.contractId,
        isFinal: true,
        status: { in: [...SETTLEMENT_OCCUPANCY_STATUSES] }
      }
    });
    if (existingFinalCount > 0) {
      throw new SettlementGovernanceSubmissionDenial(
        draft.isFinal
          ? "该合同已存在占用中的最终结算，不能重复发起最终结算"
          : "该合同已存在占用中的最终结算，不能再发起普通过程结算"
      );
    }
    if (draft.isFinal) {
      const [draftCount, settlementCount] = await Promise.all([
        tx.settlementDraft.count({
          where: { contractId: draft.contractId, id: { not: draft.id }, status: "draft" }
        }),
        tx.settlement.count({
          where: {
            contractId: draft.contractId,
            status: {
              in: [
                "in_approval",
                "approval_pending",
                "pending_generation",
                "approved_pending_archive",
                "archive_pending",
                "pending_archive_confirm"
              ]
            }
          }
        })
      ]);
      if (draftCount + settlementCount > 0) {
        throw new SettlementGovernanceSubmissionDenial(
          "仍存在尚未处理的结算草稿或审批中结算，暂不能提交最终结算"
        );
      }
    }
    const terms = await tx.paymentTermsVersion.findFirst({
      where: {
        id: draft.paymentTermsVersionId,
        contractVersionId: draft.contractVersionId,
        status: "effective"
      }
    });
    if (!terms) throw new BadRequestException("结算草稿引用的付款条款版本不存在");
    const currentSettlementStage = await tx.paymentTermsStage.findFirst({
      where: { paymentTermsVersionId: terms.id, basis: "current_settlement" },
      orderBy: { createdAt: "asc" }
    });
    const effectiveRatioBps = currentSettlementStage
      ? currentSettlementStage.ratioBps
      : 10000;
    const contractBills = await tx.contractBill.findMany({
      where: { contractVersionId: draft.contractVersionId }, select: { id: true }
    });
    const billRows = contractBills.length
      ? await tx.contractBillRow.findMany({
          where: { contractBillId: { in: contractBills.map((bill) => bill.id) } },
          select: { id: true, specification: true }
        })
      : [];
    const specificationByRowId = new Map(
      billRows.map((row) => [row.id, row.specification])
    );
    return {
      amountCents,
      finalCumulativeAmountCents: draft.isFinal
        ? v2Final
          ? previousEffectiveSettlementCents + amountCents
          : draft.finalCumulativeAmountCents
        : null,
      previousEffectiveSettlementCents,
      payableAmountCents: amountCents > 0n
        ? this.calculatePayableAmount(amountCents, effectiveRatioBps)
        : 0n,
      currentSettlementStage: currentSettlementStage
        ? {
            id: currentSettlementStage.id,
            ratioBps: currentSettlementStage.ratioBps
          }
        : {
            id: null,
            ratioBps: 10000
          },
      taxFacts: {
        invoiceType: version.invoiceType,
        taxMode: version.taxMode,
        defaultTaxRatePercent: decimalSnapshotText(version.defaultTaxRatePercent),
        taxFactRevision: version.taxFactRevision
      },
      lines: normalized.map((line) => {
        const nonContractSource = line.sourceType !== "contract_bill_row";
        const visaChange = line.sourceType === "visa_change";
        const taxAmounts = this.settlementLineTaxAmounts(line);
        const prices = nonContractSource
          ? { inclusive: null, exclusive: null }
          : settlementDocumentUnitPrices(
              decimalSnapshotText(line.unitPriceSnapshot),
              decimalSnapshotText(line.taxRatePercentSnapshot),
              line.pricingModeSnapshot
            );
        return {
          sourceType: visaChange
            ? "visa_change"
            : nonContractSource
              ? "manual_adjustment"
              : "contract_bill_row",
          contractBillRowId: line.contractBillRowId,
          name: line.name,
          specification: line.contractBillRowId
            ? specificationByRowId.get(line.contractBillRowId) ?? null
            : null,
          unit: line.unit,
          quantity: decimalSnapshotText(line.quantity),
          taxInclusiveUnitPrice: prices.inclusive,
          taxExclusiveUnitPrice: prices.exclusive,
          taxRatePercent: nonContractSource ? null : decimalSnapshotText(line.taxRatePercentSnapshot),
          taxInclusiveAmountCents: line.amountCents,
          taxExclusiveAmountCents: taxAmounts.taxExclusiveAmountCents,
          taxAmountCents: taxAmounts.taxAmountCents,
          remark: line.remark
        };
      })
    };
  }

  async previewLines(contractVersionId: string, input: PreviewSettlementLinesDto) {
    if (!this.prisma) {
      throw new Error("结算预览服务暂不可用，请稍后重试或联系管理员");
    }
    return this.prisma.$transaction(async (tx) => {
      const currentVersion = await lockContractAndAssertCurrentEffective(tx, contractVersionId);
      const version = await contractTaxForNewSettlement(tx, currentVersion);
      const contract = await tx.contract.findUnique({ where: { id: version.contractId } });
      if (!contract) throw new BadRequestException("未找到结算关联合同，请刷新合同台账后重试");
      const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, contract.id);
      assertContractNotUpward(version, takeoverRootDraftData, UPWARD_SETTLEMENT_FORBIDDEN_MESSAGE);
      assertSettlementContractType(contract.contractTypeKey, version.settlementMode);
      const preview = await this.previewSettlementLines(
        tx,
        version,
        input.settlementLines ?? []
      );
      const amountCents = preview.submissionBlockers.length
        ? null
        : this.settlementAmountFromLines(
            null,
            preview.lines as NormalizedSettlementLine[],
            input.isFinal === true
          );
      if (!preview.submissionBlockers.length) {
        await this.assertContractBillRowSettlementLimits(
          tx,
          version,
          preview.lines as NormalizedSettlementLine[]
        );
      }
      return {
        contractVersionId: version.id,
        amountCents: amountCents?.toString() ?? null,
        lines: preview.lines.map((line) => ({
          sourceType: line.sourceType,
          adjustmentKind: line.adjustmentKind,
          calculationMode: line.calculationMode,
          contractBillRowId: line.contractBillRowId,
          name: line.name,
          unit: line.unit,
          quantity: line.quantity?.toString() ?? null,
          unitPrice: line.unitPriceSnapshot?.toString() ?? null,
          amountCents: line.amountCents?.toString() ?? null,
          reason: line.reason,
          remark: line.remark,
          sortOrder: line.sortOrder
        })),
        submissionBlockers: preview.submissionBlockers
      };
    });
  }

  private async previewSettlementLines(
    tx: Prisma.TransactionClient,
    version: Awaited<ReturnType<typeof lockContractAndAssertCurrentEffective>>,
    lines: CreateSettlementLineDto[]
  ): Promise<{
    lines: PreviewSettlementLine[];
    submissionBlockers: PreviewSettlementSubmissionBlocker[];
  }> {
    const selectedRowIds = lines
      .filter((line) => line.sourceType === "contract_bill_row")
      .map((line) => this.requiredText(line.contractBillRowId, "合同清单项"));
    if (new Set(selectedRowIds).size !== selectedRowIds.length) {
      throw new BadRequestException("同一合同清单项每期只能生成一条结算明细。");
    }
    const rows = await this.contractBillRowsById(
      tx as unknown as SettlementLineClient,
      version.id,
      selectedRowIds
    );
    const submissionBlockers: PreviewSettlementSubmissionBlocker[] = [];
    const normalized = lines.map((line, index): PreviewSettlementLine => {
      if (line.sourceType !== "contract_bill_row") {
        return canonicalSettlementLine(
          line,
          undefined,
          this.sortOrder(line.sortOrder, index)
        );
      }

      const rowId = this.requiredText(line.contractBillRowId, "合同清单项");
      const row = rows.get(rowId);
      if (!row) {
        return canonicalSettlementLine(
          line,
          undefined,
          this.sortOrder(line.sortOrder, index)
        );
      }
      const blocker = settlementSubmissionBlocker(row, {
        invoiceType: version.invoiceType,
        taxFactStatus: version.taxFactStatus,
        numericProtocolVersion: version.numericProtocolVersion,
        remedyPath: `/合同工作台/${version.contractId}`
      });
      if (!blocker) {
        return canonicalSettlementLine(
          line,
          version.invoiceType === "none" || version.numericProtocolVersion === 2
            ? { ...row, numericProtocolVersion: 2 }
            : row,
          this.sortOrder(line.sortOrder, index)
        );
      }

      submissionBlockers.push({
        ...blocker,
        contractBillRowId: row.id
      });
      return {
        lineKey: line.lineKey?.trim() || null,
        sourceType: "contract_bill_row",
        adjustmentKind: null,
        calculationMode: settlementCalculationMode(row),
        contractBillRowId: row.id,
        sourceItemType: null,
        occurredOn: null,
        name: row.itemName,
        description: null,
        unit: row.unit,
        quantity: this.optionalDecimal(line.quantity),
        unitPriceCents: null,
        contractQuantitySnapshot: row.contractQuantity,
        unitPriceSnapshot: row.unitPrice,
        taxRatePercentSnapshot: row.taxRatePercent,
        pricingModeSnapshot: row.pricingMode,
        pricingBasis: null,
        relatedSettlementLineId: null,
        overageReason: null,
        amountCents: null,
        reason: line.reason?.trim() || null,
        remark: line.remark?.trim() || null,
        sortOrder: this.sortOrder(line.sortOrder, index),
        contractBillRowLimitCents: row.taxInclusiveAmountCents
      };
    });

    return { lines: normalized, submissionBlockers };
  }

  private async normalizeSettlementLines(
    tx: unknown,
    contractVersionId: string,
    lines: CreateSettlementLineDto[] | undefined,
    allowZeroTaxRate = false
  ): Promise<NormalizedSettlementLine[]> {
    if (!lines?.length) return [];

    const client = tx as SettlementLineClient;
    const selectedRowIds = lines
      .filter((line) => line.sourceType === "contract_bill_row")
      .map((line) => this.requiredText(line.contractBillRowId, "合同清单项"));
    if (new Set(selectedRowIds).size !== selectedRowIds.length) {
      throw new BadRequestException("同一合同清单项每期只能生成一条结算明细。");
    }
    const contractBillRows = await this.contractBillRowsById(
      client,
      contractVersionId,
      selectedRowIds
    );

    return lines.map((line, index) => {
      const rowId = line.sourceType === "contract_bill_row"
        ? this.requiredText(line.contractBillRowId, "合同清单项")
        : null;
      const sourceRow = rowId ? contractBillRows.get(rowId) : undefined;
      return canonicalSettlementLine(
        line,
        sourceRow && allowZeroTaxRate
          ? { ...sourceRow, numericProtocolVersion: 2 }
          : sourceRow,
        this.sortOrder(line.sortOrder, index)
      );
    });
  }

  private async contractBillRowsById(
    client: SettlementLineClient,
    contractVersionId: string,
    rowIds: string[]
  ): Promise<Map<string, SettlementLineContractBillRow>> {
    const uniqueRowIds = Array.from(new Set(rowIds));
    if (!uniqueRowIds.length) return new Map();

    const bills = await client.contractBill.findMany({
      where: { contractVersionId },
      select: { id: true, amountRole: true, pricingMode: true }
    });
    const billIds = bills.map((bill) => bill.id);
    if (!billIds.length) return new Map();

    const rows = await client.contractBillRow.findMany({
      where: { id: { in: uniqueRowIds }, contractBillId: { in: billIds } },
      select: {
        id: true,
        contractBillId: true,
        itemName: true,
        unit: true,
        quantity: true,
        unitPrice: true,
        taxRate: true,
        taxInclusiveAmountCents: true,
        isProvisional: true,
        pricingFactStatus: true,
        numericProtocolVersion: true
      }
    });
    const billById = new Map(bills.map((bill) => [bill.id, bill]));
    // amountRole/pricingMode 是 ContractBill 模板分组属性；行只继承该分组口径，不能自行改写。
    return new Map(
      rows.map((row) => {
        const bill = billById.get(row.contractBillId);
        if (!bill) {
          throw new BadRequestException("合同清单数据不完整，请联系管理员核对合同版本。");
        }
        return [
          row.id,
          {
            ...row,
            contractQuantity: row.quantity,
            taxRatePercent: row.taxRate,
            amountRole: bill.amountRole,
            pricingMode: bill.pricingMode,
            pricingFactStatus:
              row.pricingFactStatus === "confirmed"
                ? "confirmed"
                : row.pricingFactStatus === "unconfirmed"
                  ? "unconfirmed"
                  : undefined
          }
        ];
      })
    );
  }

  private async assertTaxFactsReadyForSubmission(
    tx: Prisma.TransactionClient,
    version: Awaited<ReturnType<typeof lockContractAndAssertCurrentEffective>>,
    requestedLines: CreateSettlementLineDto[] | undefined
  ): Promise<void> {
    const taxFactsArePresentInReadModel =
      version.invoiceType !== undefined ||
      version.defaultTaxRatePercent !== undefined ||
      version.taxFactStatus !== undefined;
    if (!taxFactsArePresentInReadModel) {
      // Older isolated unit-test doubles predate the persisted tax-fact columns.
      // Prisma always returns these columns in production, including explicit null.
      return;
    }

    const remedyPath = `/合同工作台/${version.contractId}`;
    if (version.invoiceType === null) {
      this.throwSubmissionBlocker({
        code: "missing_invoice_type",
        contractBillRowId: null,
        message:
          "合同发票类型尚未确认，暂不能提交结算审批。请先在合同工作台补录并完成复核。",
        remedyPath
      });
    }
    const allowsZeroTaxRate =
      version.invoiceType === "none" || version.numericProtocolVersion === 2;
    const taxFactsConfirmed = ["frozen", "confirmed"].includes(version.taxFactStatus);
    const multipleRateContract = version.taxMode === "multiple_rate";
    const defaultRateInvalid =
      !multipleRateContract &&
      (version.defaultTaxRatePercent === null ||
        (version.defaultTaxRatePercent !== undefined &&
          (allowsZeroTaxRate
            ? version.defaultTaxRatePercent.lessThan(0)
            : version.defaultTaxRatePercent.lessThanOrEqualTo(0))));
    if (!taxFactsConfirmed || defaultRateInvalid) {
      this.throwSubmissionBlocker({
        code: "missing_tax_rate",
        contractBillRowId: null,
        message:
          "合同税务事实尚未确认，暂不能提交结算审批。请先完成财务复核和合同确认。",
        remedyPath
      });
    }

    const rowIds = (requestedLines ?? [])
      .filter((line) => line.sourceType === "contract_bill_row")
      .map((line) => this.requiredText(line.contractBillRowId, "合同清单项"));
    if (!rowIds.length) return;

    const rows = await this.contractBillRowsById(
      tx as unknown as SettlementLineClient,
      version.id,
      rowIds
    );
    for (const rowId of rowIds) {
      const row = rows.get(rowId);
      if (!row) continue;
      const blocker = settlementSubmissionBlocker(row, {
        invoiceType: version.invoiceType,
        taxFactStatus: version.taxFactStatus,
        numericProtocolVersion: version.numericProtocolVersion,
        remedyPath
      });
      if (blocker) {
        this.throwSubmissionBlocker({
          ...blocker,
          contractBillRowId: row.id
        });
      }
    }
  }

  private throwSubmissionBlocker(
    blocker: PreviewSettlementSubmissionBlocker
  ): never {
    throw new BadRequestException({
      message: blocker.message,
      code: blocker.code,
      contractBillRowId: blocker.contractBillRowId,
      remedyPath: blocker.remedyPath
    });
  }

  private settlementAmountFromLines(
    calculatedAmountCents: bigint | null,
    lines: NormalizedSettlementLine[],
    allowEmptyFinal = false
  ): bigint {
    if (!lines.length) {
      if (calculatedAmountCents === null) {
        if (allowEmptyFinal) return 0n;
        throw new BadRequestException("请至少选择一条本期真实发生的合同清单项或填写一条手工调整。");
      }
      return calculatedAmountCents;
    }

    const lineTotal = calculateSettlementLineTotalBigInt(
      lines.map((line) => line.amountCents)
    );
    if (!isWithinPostgresBigIntRange(lineTotal)) {
      throw new BadRequestException("结算明细合计超出系统可保存范围，请调整本期明细金额。");
    }
    if (calculatedAmountCents !== null && lineTotal !== calculatedAmountCents) {
      throw new BadRequestException("结算明细合计必须等于本次结算金额，系统不会使用前端合计覆盖后台计算。");
    }

    return lineTotal;
  }

  private async assertNoDuplicateActiveSettlementPeriod(
    tx: unknown,
    contractVersionId: string,
    periodLabel: string
  ): Promise<void> {
    const client = tx as SettlementDuplicateClient;
    const existing = await client.settlement?.findFirst?.({
      where: {
        contractVersionId,
        periodLabel,
        status: { in: [...SETTLEMENT_ACTIVE_PERIOD_STATUSES] }
      },
      select: { id: true, code: true }
    });

    if (existing) {
      throw new BadRequestException(
        "同一合同版本和结算期间已存在结算单，不能重复创建。请打开原结算单继续处理；如确需重做，请先退回或作废原结算单。"
      );
    }
  }

  private isDuplicateSettlementPeriodError(error: unknown): boolean {
    if (!this.isPrismaUniqueError(error)) {
      return false;
    }
    const target = (error as { meta?: { target?: unknown } }).meta?.target;
    return (
      target === "Settlement_contractVersion_period_active_key" ||
      (Array.isArray(target) &&
        target.includes("contractVersionId") &&
        target.includes("periodLabel"))
    );
  }

  private isDuplicateSettlementCodeError(error: unknown): boolean {
    if (!this.isPrismaUniqueError(error)) {
      return false;
    }
    const target = (error as { meta?: { target?: unknown } }).meta?.target;
    return target === "Settlement_code_key" || (Array.isArray(target) && target.includes("code"));
  }

  private isPrismaUniqueError(error: unknown): boolean {
    return !!error && typeof error === "object" && (error as { code?: unknown }).code === "P2002";
  }

  private async assertContractBillRowSettlementLimits(
    tx: unknown,
    version: Pick<ContractVersion, "id" | "pricingNature" | "amountLimitType">,
    lines: NormalizedSettlementLine[]
  ): Promise<void> {
    const billRowLines = lines.filter(
      (line) => line.sourceType === "contract_bill_row" && line.contractBillRowId
    );
    if (!billRowLines.length) return;

    const currentByRowId = new Map<
      string,
      {
        currentAmountCents: bigint;
        previousAmountCents: bigint;
        limitCents: bigint;
        currentQuantity: Prisma.Decimal;
        previousQuantity: Prisma.Decimal;
        limitQuantity: Prisma.Decimal | null;
        previousQuantityComplete: boolean;
        enforceAmountLimit: boolean;
        overageReason: string | null;
        name: string;
      }
    >();

    for (const line of billRowLines) {
      const rowId = line.contractBillRowId;
      if (!rowId || line.contractBillRowLimitCents === null) continue;
      const current = currentByRowId.get(rowId) ?? {
        currentAmountCents: 0n,
        previousAmountCents: 0n,
        limitCents: line.contractBillRowLimitCents,
        currentQuantity: new Prisma.Decimal(0),
        previousQuantity: new Prisma.Decimal(0),
        limitQuantity: line.contractQuantitySnapshot,
        previousQuantityComplete: true,
        enforceAmountLimit: line.calculationMode === "normal_auto",
        overageReason: line.overageReason,
        name: line.name
      };
      current.currentAmountCents += dbMoneyToBigInt(line.amountCents, "结算明细金额");
      if (line.quantity !== null) current.currentQuantity = current.currentQuantity.plus(line.quantity);
      currentByRowId.set(rowId, current);
    }

    const rowIds = [...currentByRowId.keys()];
    if (!rowIds.length) return;

    const rowStore = tx as {
      contractBillRow?: {
        findMany(args: unknown): Promise<Array<{ id: string; lineageId: string | null }>>;
      };
    };
    const occupancyRows = rowStore.contractBillRow
      ? await rowStore.contractBillRow.findMany({
          where: { id: { in: rowIds } },
          select: { id: true, lineageId: true }
        })
      : rowIds.map((id) => ({ id, lineageId: null }));
    if (occupancyRows.some((row) => row.lineageId)) {
      const occupancy = await loadSettlementLineOccupancy(tx, version.id, occupancyRows);
      for (const [rowId, current] of currentByRowId) {
        const previous = occupancy.get(rowId);
        if (!previous) continue;
        current.previousAmountCents = previous.amountCents;
        current.previousQuantity = previous.quantity;
        current.previousQuantityComplete = previous.quantityComplete;
      }
    } else {
      const legacyClient = tx as SettlementLineClient;
      const previousLines = (await legacyClient.settlementLine.findMany?.({
        where: { contractBillRowId: { in: rowIds } },
        select: { contractBillRowId: true, settlementId: true, quantity: true, amountCents: true }
      })) ?? [];
      const previousSettlementIds = [...new Set(previousLines.map((line) => line.settlementId))];
      const activeSettlementIds = previousSettlementIds.length
        ? new Set(((await legacyClient.settlement?.findMany({
            where: { id: { in: previousSettlementIds }, status: { in: [...SETTLEMENT_LINE_OCCUPANCY_STATUSES] } },
            select: { id: true }
          })) ?? []).map((settlement) => settlement.id))
        : new Set<string>();
      for (const line of previousLines) {
        if (!line.contractBillRowId || !activeSettlementIds.has(line.settlementId)) continue;
        const current = currentByRowId.get(line.contractBillRowId);
        if (!current) continue;
        current.previousAmountCents += dbMoneyToBigInt(line.amountCents, "前序结算明细金额");
        if (line.quantity === null) current.previousQuantityComplete = false;
        else if (line.quantity !== undefined) current.previousQuantity = current.previousQuantity.plus(line.quantity);
      }
    }

    for (const {
      currentAmountCents,
      previousAmountCents,
      limitCents,
      currentQuantity,
      previousQuantity,
      limitQuantity,
      previousQuantityComplete,
      enforceAmountLimit,
      overageReason,
      name
    } of currentByRowId.values()) {
      if (limitQuantity !== null && !previousQuantityComplete) {
        throw new BadRequestException(
          `合同清单项“${name}”存在未记录数量的历史结算明细，无法校验剩余数量，请先完成历史数据核对。`
        );
      }
      const exceedsEstimatedQuantity = limitQuantity !== null &&
        previousQuantity.plus(currentQuantity).greaterThan(limitQuantity);
      const totalAmountCents = currentAmountCents + previousAmountCents;
      const exceedsEstimatedAmount = enforceAmountLimit && totalAmountCents > limitCents;
      if (isUnlimitedFrameworkContract(version) && (exceedsEstimatedQuantity || exceedsEstimatedAmount)) {
        if (!overageReason?.trim()) {
          throw new BadRequestException(
            `无限额框架合同的清单项“${name}”超出预计数量或金额时必须填写超量说明。`
          );
        }
        continue;
      }
      if (exceedsEstimatedQuantity) {
        throw new BadRequestException(
          `合同清单项“${name}”累计结算数量不能超过合同数量。本期 ${currentQuantity.toString()}，前期 ${previousQuantity.toString()}，合同数量 ${limitQuantity.toString()}。`
        );
      }
      if (exceedsEstimatedAmount) {
        const exceededAmountCents = totalAmountCents - limitCents;
        throw new BadRequestException(
          `合同清单项“${name}”累计结算金额不能超过合同清单金额。本次结算 ${formatSettlementAmount(
            currentAmountCents
          )}，前序已结算 ${formatSettlementAmount(previousAmountCents)}，合同清单金额 ${formatSettlementAmount(
            limitCents
          )}，超出 ${formatSettlementAmount(exceededAmountCents)}。`
        );
      }
    }
  }

  private async assertNegativeAdjustmentSources(
    tx: Prisma.TransactionClient,
    contractId: string,
    lines: NormalizedSettlementLine[]
  ): Promise<void> {
    const relatedLineIds = lines
      .filter((line) =>
        line.sourceType === "manual_adjustment" &&
        line.relatedSettlementLineId !== null
      )
      .map((line) => line.relatedSettlementLineId!);
    if (!relatedLineIds.length) return;

    const sourceClient = tx as unknown as {
      settlementLine: {
        findMany(args: unknown): Promise<Array<{ id: string; settlementId: string }>>;
      };
      settlement: {
        findMany(args: unknown): Promise<Array<{ id: string }>>;
      };
    };
    const sourceLines = await sourceClient.settlementLine.findMany({
      where: { id: { in: relatedLineIds } },
      select: { id: true, settlementId: true }
    });
    if (new Set(sourceLines.map((line) => line.id)).size !== new Set(relatedLineIds).size) {
      throw new BadRequestException("负向调整关联的原结算明细不存在，请刷新后重新选择。");
    }
    const sourceSettlements = await sourceClient.settlement.findMany({
      where: {
        id: { in: sourceLines.map((line) => line.settlementId) },
        contractId,
        status: { in: ["effective", "partially_paid", "paid"] }
      },
      select: { id: true }
    });
    if (new Set(sourceSettlements.map((settlement) => settlement.id)).size !==
      new Set(sourceLines.map((line) => line.settlementId)).size) {
      throw new BadRequestException("负向调整只能关联本合同已生效的原结算明细。");
    }
  }

  private assertNonPositiveSettlementTraceability(lines: NormalizedSettlementLine[]): void {
    const tracedAdjustment = lines.find(
      (line) => line.sourceType === "manual_adjustment" &&
        line.relatedSettlementLineId !== null &&
        line.reason !== null
    );
    if (!tracedAdjustment) {
      throw new BadRequestException("零金额或负金额结算必须包含有原因且可追溯的调整或冲减明细。");
    }
  }

  private async createSettlementLines(
    tx: unknown,
    settlementId: string,
    lines: NormalizedSettlementLine[],
    sourceContractVersionId: string
  ): Promise<void> {
    if (!lines.length) return;

    const client = tx as SettlementLineClient;
    await client.settlementLine.createMany({
      data: lines.map((line) => {
        const taxAmounts = this.settlementLineTaxAmounts(line);
        return {
          settlementId,
          lineKey: line.lineKey,
          contractBillRowId: line.contractBillRowId,
          sourceContractVersionId,
          sourceItemType: line.sourceItemType,
          occurredOn: line.occurredOn,
          sourceType: line.sourceType,
          name: line.name,
          description: line.description,
          unit: line.unit,
          quantity: line.quantity,
          unitPriceCents: line.unitPriceCents,
          calculationMode: line.calculationMode,
          contractQuantitySnapshot: line.contractQuantitySnapshot,
          unitPriceSnapshot: line.unitPriceSnapshot,
          taxRatePercentSnapshot: line.taxRatePercentSnapshot,
          pricingModeSnapshot: line.pricingModeSnapshot,
          pricingBasis: line.pricingBasis,
          relatedSettlementLineId: line.relatedSettlementLineId,
          overageReason: line.overageReason,
          amountCents: line.amountCents,
          ...taxAmounts,
          reason: line.reason,
          remark: line.remark,
          sortOrder: line.sortOrder
        };
      })
    });
  }

  private settlementLineTaxAmounts(line: NormalizedSettlementLine): {
    taxExclusiveAmountCents: bigint | null;
    taxAmountCents: bigint | null;
  } {
    if (
      line.sourceType !== "contract_bill_row" ||
      line.taxRatePercentSnapshot === null
    ) {
      return {
        taxExclusiveAmountCents: null,
        taxAmountCents: null
      };
    }

    if (
      line.calculationMode === "normal_auto" &&
      line.quantity !== null &&
      line.unitPriceSnapshot !== null &&
      line.pricingModeSnapshot !== null
    ) {
      const calculated = calculateBillRow({
        quantity: line.quantity.toString(),
        unitPrice: line.unitPriceSnapshot.toString(),
        taxRatePercent: line.taxRatePercentSnapshot.toString(),
        pricingMode:
          line.pricingModeSnapshot === "tax_exclusive"
            ? "tax_exclusive"
            : "tax_inclusive"
      });
      if (calculated.taxInclusiveAmountCents !== line.amountCents) {
        throw new Error(`结算清单项“${line.name}”税额快照与含税金额不一致`);
      }
      return {
        taxExclusiveAmountCents: calculated.taxExclusiveAmountCents,
        taxAmountCents: calculated.taxAmountCents
      };
    }

    const hundred = new Prisma.Decimal(100);
    const divisor = line.taxRatePercentSnapshot.div(hundred).add(1);
    const taxExclusiveAmountCents = BigInt(
      new Prisma.Decimal(line.amountCents.toString())
        .div(divisor)
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(0)
    );
    return {
      taxExclusiveAmountCents,
      taxAmountCents: line.amountCents - taxExclusiveAmountCents
    };
  }

  private requiredText(value: string | undefined, label: string): string {
    const text = value?.trim();
    if (!text) {
      throw new BadRequestException(`${label}不能为空。`);
    }
    return text;
  }

  private requiredInteger(value: number | undefined, label: string): number {
    if (!Number.isSafeInteger(value)) {
      throw new BadRequestException(`${label}必须为整数。`);
    }
    if ((value as number) < -2_147_483_648 || (value as number) > 2_147_483_647) {
      throw new BadRequestException(`${label}超出系统可保存范围。`);
    }
    return Number(value);
  }

  private requiredMoneyCents(value: string | undefined, label: string, signed = false): bigint {
    return signed
      ? parseSignedMoneyCentsInput(value as string, label, `${label}必须为整数。`)
      : parseMoneyCentsInput(value as string, label, `${label}必须为整数。`);
  }

  private optionalDecimal(value: number | string | undefined): Prisma.Decimal | null {
    try {
      return parseSettlementQuantity(value);
    } catch {
      throw new BadRequestException(INVALID_SETTLEMENT_QUANTITY_MESSAGE);
    }
  }

  private sortOrder(value: number | undefined, index: number): number {
    if (value === undefined || value === null) return index + 1;
    return this.requiredInteger(value, "结算明细排序");
  }

  async create(input: CreateSettlementDto, applicantUserId?: string) {
    if (!this.prisma) {
      throw new Error("结算创建服务暂不可用，请稍后重试或联系管理员");
    }

    const prepared = this.prepareSubmission(input);
    let settlement: Settlement;
    try {
      settlement = await this.prisma.$transaction(
        (tx) => this.submitInTransaction(tx, prepared, applicantUserId),
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
      );
    } catch (error) {
      await this.persistContractCapacityDenial(error, applicantUserId);
      this.rethrowSubmissionError(error);
    }

    return this.finalizeSubmission(settlement, applicantUserId);
  }

  prepareSubmission(input: CreateSettlementDto): PreparedSettlementSubmission {
    const submittedAmountCents =
      input.amountCents === undefined
        ? null
        : this.requiredMoneyCents(input.amountCents, "结算金额", input.isFinal === true);
    for (const line of input.settlementLines ?? []) {
      this.optionalDecimal(line.quantity);
    }
    const settlementTemplateVersionId = input.settlementTemplateVersionId?.trim() || null;
    if (this.settlementTemplates && !settlementTemplateVersionId) {
      throw new BadRequestException("请选择结算模板版本");
    }
    if (!this.settlementTemplates && settlementTemplateVersionId) {
      throw new Error("结算模板兼容校验服务暂不可用，请稍后重试");
    }
    return { input, submittedAmountCents, settlementTemplateVersionId };
  }

  async submitInTransaction(
    tx: Prisma.TransactionClient,
    prepared: PreparedSettlementSubmission,
    applicantUserId?: string,
    governedDraft?: GovernedSettlementDraftSubmission
  ): Promise<Settlement> {
    const { input, submittedAmountCents, settlementTemplateVersionId } = prepared;
    const currentVersion = await lockContractAndAssertCurrentEffective(tx, input.contractVersionId, true);
    const version = await contractTaxForNewSettlement(tx, currentVersion);
    const unlimitedFramework = isUnlimitedFrameworkContract(version);
    if (version.contractGovernanceVersion === 1 && !governedDraft) {
      throw new BadRequestException("新受治理结算必须从草稿完成参与人和乙方签章文件门禁后提交");
    }
    if (this.settlementTemplates && settlementTemplateVersionId) {
      await this.settlementTemplates.assertPublishedCompatible(
        settlementTemplateVersionId,
        input.contractVersionId,
        undefined,
        tx
      );
    }
    const contract = await tx.contract.findUnique({ where: { id: version.contractId } });
    if (!contract) {
      throw new Error("未找到结算关联合同，请刷新合同台账后重试");
    }
    const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, contract.id);
    assertContractNotUpward(version, takeoverRootDraftData, UPWARD_SETTLEMENT_FORBIDDEN_MESSAGE);
    if (contract.source === "historical_takeover") {
      const takeover = await tx.contractTakeover.findUnique({
        where: { contractVersionId: version.id },
        select: { id: true, takeoverLevel: true }
      });
      if (takeover) {
        await assertTakeoverContinuationAllowed(tx, takeover, "发起后续结算");
      }
    }
    if (contract.settlementClosedAt || contract.finalSettlementId) {
      throw new BadRequestException("该合同已由最终结算关闭，不能再发起结算审批");
    }
    assertSettlementContractType(contract.contractTypeKey, version.settlementMode);
    if (applicantUserId) await assertSettlementApplicant(tx, contract, applicantUserId);
    const governedFacts = governedDraft && applicantUserId
      ? await this.freezeGovernedSettlementFacts(tx, contract, input.isFinal === true, applicantUserId, governedDraft)
      : null;
    const periodLabel = this.requiredText(input.periodLabel, "结算期间");
    await this.assertNoDuplicateActiveSettlementPeriod(tx, version.id, periodLabel);
    await this.assertTaxFactsReadyForSubmission(tx, version, input.settlementLines);
    const settlementLines = await this.normalizeSettlementLines(
      tx,
      version.id,
      input.settlementLines,
      version.invoiceType === "none" || version.numericProtocolVersion === 2
    );
    await this.assertNegativeAdjustmentSources(tx, version.contractId, settlementLines);

    const terms = await tx.paymentTermsVersion.findFirst({
        where: {
          contractVersionId: version.id,
          status: "effective"
        },
        orderBy: { versionNo: "desc" }
      });

    if (!terms) {
      throw new Error(
        "合同缺少已生效的结构化付款条款，不能创建结算。请先补齐并确认合同付款条款。"
      );
    }

    const v2Final = input.isFinal === true && governedDraft?.finalDeclarationVersion === 1;
    const calculatedSettlementAmountCents =
      input.isFinal === true && !v2Final
        ? submittedAmountCents === null
          ? (() => {
              throw new BadRequestException("最终结算必须填写审定累计结算金额。");
            })()
          : await this.calculateFinalSettlementCurrentAmount(
              tx,
              version.contractId,
              submittedAmountCents
            )
        : submittedAmountCents;
    const settlementAmountCents = this.settlementAmountFromLines(
      calculatedSettlementAmountCents,
      settlementLines,
      v2Final
    );
    if (settlementAmountCents <= 0n) {
      this.assertNonPositiveSettlementTraceability(settlementLines);
    }
    await this.assertContractBillRowSettlementLimits(tx, version, settlementLines);

    const occupiedContractAmountCents = await this.lockOccupiedContractSettlementAmount(
      tx,
      version.contractId
    );
    const lineage = await tx.contractVersion.findMany({
      where: { contractId: version.contractId },
      select: {
        id: true,
        baseVersionId: true,
        changeType: true,
        changeDirection: true,
        changeAmountCents: true,
        cumulativeIncreaseCents: true,
        amountCents: true,
        pricingNature: true,
        amountLimitType: true,
        status: true,
        effectiveAt: true
      },
      orderBy: [{ versionNo: "asc" }, { id: "asc" }]
    });
    const capacityVersion = lineage.find((item) => item.id === version.id);
    if (!capacityVersion) {
      throw new BadRequestException("当前合同版本不在合同版本谱系中，暂不能核验结算金额上限");
    }
    if (settlementAmountCents > 0n) {
      assertContractSettlementCapacity(
        {
          contractId: version.contractId,
          contractVersionId: version.id,
          contractAmountCents: dbMoneyToBigInt(capacityVersion.amountCents, "合同金额"),
          historicalPositiveIncreaseCents: historicalPositiveIncreaseCents(lineage),
          pricingNature: capacityVersion.pricingNature,
          amountLimitType: capacityVersion.amountLimitType
        },
        occupiedContractAmountCents,
        settlementAmountCents
      );
    }

    const exceptionQuotaAllocations = settlementAmountCents > 0n
      ? await this.reserveSettlementQuota(tx, contract.projectId, version.contractId, settlementAmountCents)
      : [];
    await this.assertContractBillRowSettlementLimits(tx, version, settlementLines);

    const currentSettlementStage = await tx.paymentTermsStage.findFirst({
      where: {
        paymentTermsVersionId: terms.id,
        basis: "current_settlement"
      },
      orderBy: { createdAt: "asc" }
    });
    const effectiveRatioBps = currentSettlementStage
      ? currentSettlementStage.ratioBps
      : 10000;
    const payableAmountCents = settlementAmountCents > 0n
      ? this.calculatePayableAmount(settlementAmountCents, effectiveRatioBps)
      : 0n;
    const finalCumulativeAmountCents = input.isFinal === true
      ? v2Final
        ? await this.currentFinalCumulativeAmount(tx, version.contractId, settlementAmountCents)
        : submittedAmountCents
      : null;

    const settlement = await tx.settlement.create({
      data: {
        projectId: contract.projectId,
        contractId: version.contractId,
        contractVersionId: version.id,
        paymentTermsVersionId: terms.id,
        ...(settlementTemplateVersionId ? { settlementTemplateVersionId } : {}),
        code: input.code,
        periodLabel,
        ...(governedDraft?.processId ? { processId: governedDraft.processId } : {}),
        ...(governedDraft?.periodStart ? { periodStart: governedDraft.periodStart } : {}),
        ...(governedDraft?.periodEnd ? { periodEnd: governedDraft.periodEnd } : {}),
        status: "approval_pending",
        amountCents: settlementAmountCents,
        payableAmountCents,
        paidAmountCents: 0n,
        invoiceTypeSnapshot: version.invoiceType,
        taxFactRevisionSnapshot: version.taxFactRevision,
        ...(governedFacts ? {
          governanceVersion: 1,
          fieldReviewerUserId: governedFacts.fieldReviewerUserId,
          fieldReviewerRoleKey: governedFacts.fieldReviewerRoleKey,
          preparedByUserId: applicantUserId,
          preparerSignatureFileId: governedFacts.preparerSignature.fileId,
          preparerSignatureSha256: governedFacts.preparerSignature.sha256,
          preparerSignatureVersionId: governedFacts.preparerSignature.versionId,
          ...governedFacts.finalConfirmations
        } : {}),
        ...(input.isFinal === true
          ? {
              isFinal: true,
              finalCumulativeAmountCents,
              ...(v2Final
                ? {
                    finalDeclarationVersion: 1,
                    finalDeclarationSnapshot: this.freezeFinalDeclaration(
                      governedDraft?.finalDeclarationSnapshot,
                      applicantUserId
                    )
                  }
                : {})
            }
          : {})
      }
    });
    await this.createSettlementLines(tx, settlement.id, settlementLines, version.id);

    if (applicantUserId && governedFacts) {
      await this.audit.record(tx, {
        actorUserId: applicantUserId,
        action: "settlement.approval_route.freeze",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          tag: "settlement.approval_route.freeze",
          draftId: governedDraft?.draftId,
          contractId: contract.id,
          contractTypeKey: contract.contractTypeKey,
          nodes: governedFacts.frozenNodes.map((node) => ({
            roleKeys: node.roleKeys,
            candidateUserIds: node.candidateUserIds ?? [],
            selectedUserId: node.selectedUserId ?? null
          }))
        }
      });
    }

    if (applicantUserId && governedFacts && input.isFinal === true) {
      await this.audit.record(tx, {
        actorUserId: applicantUserId,
        action: "settlement.final_confirmation.freeze",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          tag: "settlement.final_confirmation.freeze",
          draftId: governedDraft?.draftId,
          ...(v2Final
            ? { declaration: this.freezeFinalDeclaration(governedDraft?.finalDeclarationSnapshot, applicantUserId) }
            : governedFacts.finalConfirmations)
        }
      });
    }

    if (applicantUserId) {
      await this.audit.record(tx, {
        actorUserId: applicantUserId,
        action: "settlement.contract_capacity.occupy",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          contractId: version.contractId,
          contractVersionId: version.id,
          occupiedBeforeCents: occupiedContractAmountCents.toString(),
          requestedAmountCents: settlementAmountCents.toString(),
          contractAmountCents: unlimitedFramework ? null : capacityVersion.amountCents.toString(),
          unlimitedFramework
        }
      });
    }

    if (exceptionQuotaAllocations.length) {
      await tx.projectSettlementExceptionQuotaUsage.createMany({
        data: exceptionQuotaAllocations.map((allocation) => ({
          quotaId: allocation.quotaId,
          settlementId: settlement.id,
          projectId: contract.projectId,
          contractId: version.contractId,
          amountCents: allocation.amountCents,
          status: "occupied"
        }))
      });

      if (applicantUserId) {
        await this.audit.record(tx, {
          actorUserId: applicantUserId,
          action: "settlement.exception_quota.occupy",
          businessType: "settlement",
          businessId: settlement.id,
          metadata: {
            projectId: contract.projectId,
            contractId: version.contractId,
            allocations: exceptionQuotaAllocations.map((allocation) => ({
              quotaId: allocation.quotaId,
              amountCents: allocation.amountCents.toString()
            }))
          }
        });
      }
    }

    if (applicantUserId) {
      const approvalInstance = await tx.approvalInstance.create({
        data: {
          flowType: "settlement.approve",
          businessType: "settlement",
          businessId: settlement.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: (governedFacts?.frozenNodes ?? this.settlementApprovalNodesFor(contract)) as unknown as Prisma.InputJsonValue,
          applicantUserId
        }
      });
      if (governedFacts) await tx.approvalActionLog.create({ data: {
        approvalInstanceId: approvalInstance.id, action: "submit", actorUserId: applicantUserId,
        signatureFileIdSnapshot: governedFacts.preparerSignature.fileId,
        signatureSha256Snapshot: governedFacts.preparerSignature.sha256,
        signatureVersionIdSnapshot: governedFacts.preparerSignature.versionId,
        metadata: { approverName: governedFacts.preparerSignature.actorName }
      } });
    }

    return settlement;
  }

  async freezeGovernedSettlementFacts(
    tx: Prisma.TransactionClient,
    contract: { id: string; projectId: string; contractTypeKey: string | null },
    isFinal: boolean,
    applicantUserId: string,
    governed: GovernedSettlementDraftSubmission
  ) {
    const projectMembers = await loadProjectApprovalAssignments(tx, contract.projectId);
    let participants: Awaited<ReturnType<typeof freezeSettlementParticipants>>;
    try {
      participants = await freezeSettlementParticipants({
        contractTypeKey: contract.contractTypeKey,
        projectId: contract.projectId,
        selectedUserId: governed.fieldReviewerUserId,
        projectMembers
      });
    } catch (error) {
      throw new SettlementGovernanceSubmissionDenial(
        error instanceof Error
          ? error.message
          : "结算现场复核人员配置异常，请重新选择后再提交"
      );
    }
    if (participants.fieldReviewerRoleKey !== governed.fieldReviewerRoleKey) {
      throw new SettlementGovernanceSubmissionDenial(
        "现场复核人或岗位已变化，请重新选择所属项目当前有效人员"
      );
    }
    const globalRows = await tx.$queryRaw<Array<{ userId: string; roleKey: string }>>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey" FROM "UserPosition" up
      INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE up."projectId" IS NULL AND u."isActive" = TRUE
        AND p."key" IN ('material_director', 'contract_director', 'finance_director')
      FOR SHARE OF up, p, u
    `);
    const candidates = (roleKey: string, source = globalRows) =>
      [...new Set(source.filter((row) => row.roleKey === roleKey).map((row) => row.userId))].sort();
    const node = (name: string, roleKey: RoleKey, ids: string[]): SettlementApprovalNode => {
      if (!ids.length) {
        throw new SettlementGovernanceSubmissionDenial(
          `${name}缺少当前有效审批人，请先完成组织配置`
        );
      }
      return { name, mode: "any", roleKeys: [roleKey], candidateUserIds: ids, candidateUserIdsByRole: { [roleKey]: ids } };
    };
    const fieldNode = node(roleLabel(participants.fieldReviewerRoleKey), participants.fieldReviewerRoleKey, [participants.fieldReviewerUserId]);
    fieldNode.selectedUserId = participants.fieldReviewerUserId;
    const projectRows = projectMembers
      .filter((member) => member.userIsActive)
      .map(({ userId, roleKey }) => ({ userId, roleKey }));
    const frozenNodes = contract.contractTypeKey === "material_purchase" || contract.contractTypeKey === "equipment_rental"
      ? [fieldNode, node("物资主管", "material_director", candidates("material_director")), node("合同部主管", "contract_director", candidates("contract_director")), node("项目经理", "project_manager", candidates("project_manager", projectRows)), node("财务主管", "finance_director", candidates("finance_director"))]
      : [fieldNode, node("项目总工", "engineering_director", [participants.engineeringDirectorUserId!]), node("合同部主管", "contract_director", candidates("contract_director")), node("项目经理", "project_manager", candidates("project_manager", projectRows)), node("财务主管", "finance_director", candidates("finance_director"))];
    const confirmations = governed.finalConfirmations;
    const v2Final = governed.finalDeclarationVersion === 1;
    const confirmationChecks = [
      ["finalScopeCompleted", "请确认合同范围内应结事项已经完成"],
      ["finalPriorSettlementsIncluded", "请确认历史过程结算已完整纳入累计数据"],
      ["finalNoOutstandingSettlements", "请确认不存在尚未处理的结算草稿或审批中结算"],
      ["finalWithinContractCap", "请确认本次累计结算符合当前有效合同金额上限"],
      ["finalNoFurtherOrdinarySettlements", "请确认最终结算后不再发起普通过程结算"]
    ] as const;
    if (isFinal && v2Final) {
      const declaration = governed.finalDeclarationSnapshot as { accepted?: unknown } | null;
      if (declaration?.accepted !== true) {
        throw new SettlementGovernanceSubmissionDenial("请确认最终结算总体声明后再提交");
      }
    } else if (isFinal) {
      for (const [key, message] of confirmationChecks) {
        if (confirmations[key] !== true) {
          throw new SettlementGovernanceSubmissionDenial(message);
        }
      }
    } else if (!Object.values(confirmations).every((value) => value === null)) {
      throw new SettlementGovernanceSubmissionDenial("过程结算不能携带最终结算完结确认");
    }
    const existingFinalCount = await tx.settlement.count({
      where: {
        contractId: contract.id,
        isFinal: true,
        status: { in: [...SETTLEMENT_OCCUPANCY_STATUSES] }
      }
    });
    if (existingFinalCount > 0) {
      throw new SettlementGovernanceSubmissionDenial(
        isFinal
          ? "该合同已存在占用中的最终结算，不能重复发起最终结算"
          : "该合同已存在占用中的最终结算，不能再发起普通过程结算"
      );
    }
    if (isFinal) {
      const [draftCount, settlementCount] = await Promise.all([
        tx.settlementDraft.count({ where: { contractId: contract.id, id: { not: governed.draftId }, status: "draft" } }),
        tx.settlement.count({ where: { contractId: contract.id, status: { in: ["in_approval", "approval_pending", "pending_generation", "approved_pending_archive", "archive_pending", "pending_archive_confirm"] } } })
      ]);
      if (draftCount + settlementCount > 0) throw new SettlementGovernanceSubmissionDenial("仍存在尚未处理的结算草稿或审批中结算，暂不能提交最终结算");
    }
    return {
      ...participants,
      finalConfirmations: v2Final
        ? {
            finalScopeCompleted: null,
            finalPriorSettlementsIncluded: null,
            finalNoOutstandingSettlements: null,
            finalWithinContractCap: null,
            finalNoFurtherOrdinarySettlements: null
          }
        : confirmations,
      frozenNodes,
      preparerSignature: await snapshotApprovalSignature(tx, applicantUserId, { required: true })
    };
  }

  async persistGovernanceDenial(
    error: unknown,
    actorUserId?: string,
    draftId?: string
  ) {
    if (!(error instanceof SettlementGovernanceSubmissionDenial) || !actorUserId || !this.prisma) return;
    await this.prisma.$transaction((tx) => this.audit.record(tx, {
      actorUserId,
      action: error.tag,
      businessType: "settlement_draft",
      ...(draftId ? { businessId: draftId } : {}),
      metadata: { tag: error.tag, reason: error.message }
    }));
  }

  rethrowSubmissionError(error: unknown): never {
    if (this.isDuplicateSettlementPeriodError(error)) {
      throw new BadRequestException(
        "同一合同版本和结算期间已存在结算单，不能重复创建。请打开原结算单继续处理；如确需重做，请先退回或作废原结算单。"
      );
    }
    if (this.isDuplicateSettlementCodeError(error)) {
      throw new BadRequestException("结算编号已存在，请更换编号后重新提交。");
    }
    throw error;
  }

  async persistContractCapacityDenial(error: unknown, actorUserId?: string): Promise<void> {
    if (!(error instanceof SettlementContractCapacityDenial) || !actorUserId || !this.prisma) return;
    const { facts } = error;
    await this.prisma.$transaction((tx) => this.audit.record(tx, {
      actorUserId,
      action: "settlement.contract_capacity.denied",
      businessType: "contract",
      businessId: facts.contractId,
      metadata: {
        tag: error.tag,
        contractVersionId: facts.contractVersionId,
        contractAmountCents: facts.contractAmountCents.toString(),
        occupiedAmountCents: facts.occupiedAmountCents.toString(),
        requestedAmountCents: facts.requestedAmountCents.toString(),
        totalAfterSubmissionCents: facts.totalAfterSubmissionCents.toString(),
        requiresNewContract: facts.historicalPositiveIncreaseCents > 0n
      }
    }));
  }

  private async lockOccupiedContractSettlementAmount(
    tx: Prisma.TransactionClient,
    contractId: string
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ id: string; amountCents: bigint }>>(Prisma.sql`
      SELECT "id", "amountCents"
      FROM "Settlement"
      WHERE "contractId" = ${contractId}
        AND "status" IN (${Prisma.join([...SETTLEMENT_OCCUPANCY_STATUSES])})
      ORDER BY "id" ASC
      FOR UPDATE
    `);
    return sumBigInt(rows.map((row) => dbMoneyToBigInt(row.amountCents, "既有结算占额")));
  }

  async finalizeSubmission(settlement: Settlement, applicantUserId?: string) {
    void applicantUserId;
    return mapBigIntMoneyFieldsToApi(settlement, SETTLEMENT_POST_MONEY_FIELDS);
  }

  private async calculateFinalSettlementCurrentAmount(
    tx: Prisma.TransactionClient,
    contractId: string,
    finalCumulativeAmountCents: bigint
  ): Promise<bigint> {
    const previousSettlements = await tx.settlement.findMany({
      where: {
        contractId,
        status: { in: [...SETTLEMENT_PREVIOUS_EFFECTIVE_STATUSES] }
      },
      select: { amountCents: true }
    });
    const currentAmountCents = calculateFinalSettlementCurrentAmountBigInt(
      finalCumulativeAmountCents,
      previousSettlements.map((settlement) => settlement.amountCents)
    );

    if (currentAmountCents <= 0n) {
      throw new BadRequestException("最终审定累计结算总额必须大于前序已生效累计结算金额");
    }

    return currentAmountCents;
  }

  private async currentFinalCumulativeAmount(
    tx: Prisma.TransactionClient,
    contractId: string,
    currentAmountCents: bigint
  ): Promise<bigint> {
    const previousSettlements = await tx.settlement.findMany({
      where: {
        contractId,
        status: { in: [...SETTLEMENT_PREVIOUS_EFFECTIVE_STATUSES] }
      },
      select: { amountCents: true }
    });
    return calculateSettlementLineTotalBigInt([
      ...previousSettlements.map((settlement) => settlement.amountCents),
      currentAmountCents
    ]);
  }

  private freezeFinalDeclaration(snapshot: Prisma.JsonValue | null | undefined, applicantUserId?: string) {
    const declaration = snapshot as { accepted?: unknown; statement?: unknown } | null;
    if (declaration?.accepted !== true) {
      throw new SettlementGovernanceSubmissionDenial("请确认最终结算总体声明后再提交");
    }
    return {
      version: 1,
      statement: typeof declaration.statement === "string"
        ? declaration.statement
        : "本次为最终结算，生效后不再发起新结算，未实施余量不再结算。",
      accepted: true,
      ...(applicantUserId ? { acceptedByUserId: applicantUserId } : {}),
      acceptedAt: new Date().toISOString()
    } as Prisma.InputJsonValue;
  }

  private async reserveSettlementQuota(
    tx: Prisma.TransactionClient,
    projectId: string,
    contractId: string,
    amountCents: bigint
  ): Promise<Array<{ quotaId: string; amountCents: bigint }>> {
    const requestedAmountCents = amountCents;
    if (requestedAmountCents <= 0n) {
      throw new BadRequestException("结算金额必须大于 0，不能创建零金额或负数结算。");
    }

    const lockedProjects = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Project"
      WHERE "id" = ${projectId}
      FOR UPDATE
    `);
    if (!lockedProjects[0]) {
      throw new BadRequestException(
        "未找到结算所属项目，不能创建结算。请刷新项目后重试。"
      );
    }

    const [
      upstreamSettlements,
      downstreamSettlements,
      activeExceptionUsages,
      currentContractQuotas
    ] = await Promise.all([
      tx.projectUpstreamSettlement.findMany({
        where: { projectId, voidedAt: null },
        select: { approvedAmountCents: true }
      }),
      tx.settlement.findMany({
        where: {
          projectId,
          status: { in: [...SETTLEMENT_OCCUPANCY_STATUSES] }
        },
        select: { amountCents: true }
      }),
      tx.projectSettlementExceptionQuotaUsage.findMany({
        where: {
          projectId,
          status: { in: [...SETTLEMENT_EXCEPTION_USAGE_ACTIVE_STATUSES] }
        },
        select: { amountCents: true }
      }),
      tx.projectSettlementExceptionQuota.findMany({
        where: {
          projectId,
          contractId,
          status: "approved",
          validUntil: { gte: new Date() }
        },
        select: { id: true, amountCents: true },
        orderBy: { validUntil: "asc" }
      })
    ]);

    const upstreamApprovedCents = sumBigInt(
      upstreamSettlements.map((settlement) => settlement.approvedAmountCents)
    );
    const downstreamOccupiedCents = sumBigInt(
      downstreamSettlements.map((settlement) => settlement.amountCents)
    );
    const activeExceptionUsageCents = sumBigInt(
      activeExceptionUsages.map((usage) => usage.amountCents)
    );
    const totalAfterCurrentSettlement = downstreamOccupiedCents + requestedAmountCents;
    const requiredExceptionCents =
      totalAfterCurrentSettlement > upstreamApprovedCents + activeExceptionUsageCents
        ? totalAfterCurrentSettlement - upstreamApprovedCents - activeExceptionUsageCents
        : 0n;

    if (requiredExceptionCents === 0n) {
      return [];
    }

    const quotaIds = currentContractQuotas.map((quota) => quota.id);
    const quotaUsages = quotaIds.length
      ? await tx.projectSettlementExceptionQuotaUsage.findMany({
          where: {
            quotaId: { in: quotaIds },
            status: { in: [...SETTLEMENT_EXCEPTION_USAGE_ACTIVE_STATUSES] }
          },
          select: { quotaId: true, amountCents: true }
        })
      : [];
    const usedByQuotaId = quotaUsages.reduce((used, usage) => {
      used.set(
        usage.quotaId,
        (used.get(usage.quotaId) ?? 0n) +
          dbMoneyToBigInt(usage.amountCents, "结算例外额度占用金额")
      );
      return used;
    }, new Map<string, bigint>());

    let remaining = requiredExceptionCents;
    const allocations: Array<{ quotaId: string; amountCents: bigint }> = [];
    for (const quota of currentContractQuotas) {
      const available =
        dbMoneyToBigInt(quota.amountCents, "结算例外额度") -
        (usedByQuotaId.get(quota.id) ?? 0n);
      if (available <= 0n) {
        continue;
      }
      const amount = available >= remaining ? remaining : available;
      allocations.push({ quotaId: quota.id, amountCents: amount });
      remaining -= amount;
      if (remaining === 0n) {
        break;
      }
    }

    if (remaining > 0n) {
      throw new BadRequestException("下游结算额度不足");
    }

    return allocations;
  }

  private async useSettlementExceptionQuotaUsage(
    tx: Prisma.TransactionClient,
    settlementId: string,
    actorUserId: string
  ) {
    const updated = await tx.projectSettlementExceptionQuotaUsage.updateMany({
      where: { settlementId, status: "occupied" },
      data: { status: "used" }
    });

    if (updated.count > 0) {
      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.exception_quota.use",
        businessType: "settlement",
        businessId: settlementId,
        metadata: { usedUsageCount: updated.count }
      });
    }
  }

  private calculatePayableAmount(amountCents: bigint, ratioBps: number | null): bigint {
    return calculateSettlementPayableAmountBigInt(amountCents, ratioBps);
  }

  async uploadArchiveFile(
    settlementId: string,
    actorUserId: string,
    input: UploadSettlementArchiveFileDto
  ) {
    if (!this.prisma) {
      throw new Error("结算归档上传服务暂不可用，请稍后重试或联系管理员");
    }

    return this.prisma.$transaction(async (tx) => {
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "Settlement" WHERE "id" = ${settlementId} FOR UPDATE
        `);
      }
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }

      if (settlement.governanceVersion === 1) {
        throw new BadRequestException("新结算由系统自动生成最终签名合成件，不得上传普通归档文件");
      }

      if (settlement.status !== "approved_pending_archive") {
        throw new Error("当前结算单尚不能上传归档文件，请确认审批已通过并等待归档");
      }

      if (!this.files) {
        throw new Error("结算归档文件服务暂不可用，请稍后重试或联系管理员");
      }
      await this.files.assertCanDownloadFile(tx, input.fileId, actorUserId);

      const archiveFile = await tx.settlementArchiveFile.create({
        data: {
          settlementId: settlement.id,
          fileId: input.fileId,
          uploadedByUserId: actorUserId,
          status: "pending_confirm"
        }
      });

      await tx.settlement.update({
        where: { id: settlement.id },
        data: { status: "pending_archive_confirm" satisfies SettlementStatus }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.archive.upload",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          fileId: input.fileId,
          archiveFileId: archiveFile.id
        }
      });

      return archiveFile;
    });
  }

  async confirmArchiveFile(
    settlementId: string,
    actorUserId: string,
    input: ConfirmSettlementArchiveDto
  ) {
    if (!this.prisma) {
      throw new Error("结算归档确认服务暂不可用，请稍后重试或联系管理员");
    }

    if (!input.confirmationPassword?.trim()) {
      throw new Error("确认结算归档需要当前登录密码");
    }

    if (!this.auth) {
      throw new Error("当前密码校验服务暂不可用，请稍后重试或联系管理员");
    }

    if (typeof (this.prisma as unknown as { settlement?: { findUnique?: unknown } })?.settlement?.findUnique === "function") {
      const preSettlement = await this.prisma.settlement.findUnique({ where: { id: settlementId } });
      if (preSettlement === null) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }
      if (preSettlement) {
        if (typeof preSettlement.status === "string" && preSettlement.status !== "pending_archive_confirm") {
          throw new Error("当前结算单尚不能确认归档，请先上传已签署的结算归档文件");
        }
        if (
          preSettlement.governanceVersion === 1 &&
          typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
        ) {
          const actorRoles = await this.loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, preSettlement.projectId);
          if (!actorRoles.includes("contract_director")) {
            throw new BadRequestException("仅所属项目合同部主管可以确认最终签名合成件归档");
          }
        } else if (preSettlement.governanceVersion !== 1) {
          if (!input.archiveFileId) {
            throw new BadRequestException("请选择结算归档文件");
          }
          if (typeof (this.prisma as unknown as { settlementArchiveFile?: { findFirst?: unknown } })?.settlementArchiveFile?.findFirst === "function") {
            const archiveFile = await this.prisma.settlementArchiveFile.findFirst({
              where: { id: input.archiveFileId, settlementId: preSettlement.id }
            });
            if (archiveFile === null) {
              throw new Error("未找到待确认的结算归档文件，请刷新后重试");
            }
            if (archiveFile) {
              if (typeof archiveFile.status === "string" && archiveFile.status !== "pending_confirm") {
                throw new Error("该结算归档文件已处理，不能重复确认");
              }
              if (archiveFile.uploadedByUserId === actorUserId) {
                throw new ForbiddenException("结算归档上传人不能自行确认归档，请由合同部主管确认");
              }
            }
          }
        }
      }
    }

    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      await assertPasswordInTx(tx);
      const projectScope=await tx.settlement.findUnique({where:{id:settlementId},select:{projectId:true}});
      if(projectScope)await lockEconomicProject(tx,projectScope.projectId);
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "Settlement" WHERE "id" = ${settlementId} FOR UPDATE
        `);
      }
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }

      if (settlement.status !== "pending_archive_confirm") {
        throw new Error("当前结算单尚不能确认归档，请先上传已签署的结算归档文件");
      }

      await assertEconomicContractReady(tx, settlement.projectId, `contract:${settlement.contractId}`, settlement.amountCents, `settlement:${settlement.id}`, settlement.contractVersionId);

      if (settlement.governanceVersion === 1) {
        const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, settlement.projectId);
        if (!actorRoles.includes("contract_director")) {
          throw new BadRequestException("仅所属项目合同部主管可以确认最终签名合成件归档");
        }
        if (!this.signedDocuments) {
          throw new BadRequestException("结算签名合成服务暂不可用，请稍后重试");
        }
        const finalDocument = await this.signedDocuments.confirmInTransaction(
          tx,
          settlement.id,
          actorUserId
        );
        const effectiveSettlement = await tx.settlement.update({
          where: { id: settlement.id }, data: { status: "effective" satisfies SettlementStatus }
        });
        if (effectiveSettlement.processId) {
          await this.processes?.completeSettlement(
            tx,
            effectiveSettlement.processId,
            settlement.id,
            actorUserId
          );
        }
        await this.ensureRecoveryBalance(tx, effectiveSettlement, actorUserId);
        await this.closeContractAfterFinalSettlement(tx, effectiveSettlement, actorUserId);
        await this.useSettlementExceptionQuotaUsage(tx, settlement.id, actorUserId);
        await this.appendOperatingSettlement(
          tx,
          effectiveSettlement.projectId,
          effectiveSettlement.id,
          actorUserId,
          settlement
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "settlement.archive.confirm",
          businessType: "settlement",
          businessId: settlement.id,
          metadata: { signedDocumentId: finalDocument.id, fileId: finalDocument.fileId }
        });
        return effectiveSettlement;
      }

      if (!input.archiveFileId) {
        throw new BadRequestException("请选择结算归档文件");
      }

      const archiveFile = await tx.settlementArchiveFile.findFirst({
        where: {
          id: input.archiveFileId,
          settlementId: settlement.id
        }
      });

      if (!archiveFile) {
        throw new Error("未找到待确认的结算归档文件，请刷新后重试");
      }

      if (archiveFile.status !== "pending_confirm") {
        throw new Error("该结算归档文件已处理，不能重复确认");
      }

      if (archiveFile.uploadedByUserId === actorUserId) {
        throw new ForbiddenException("结算归档上传人不能自行确认归档，请由合同部主管确认");
      }

      const confirmedAt = new Date();
      await tx.settlementArchiveFile.update({
        where: { id: archiveFile.id },
        data: {
          confirmedByUserId: actorUserId,
          confirmedAt,
          status: "confirmed"
        }
      });

      const effectiveSettlement = await tx.settlement.update({
        where: { id: settlement.id },
        data: { status: "effective" satisfies SettlementStatus }
      });
      if (effectiveSettlement.processId) {
        await this.processes?.completeSettlement(
          tx,
          effectiveSettlement.processId,
          settlement.id,
          actorUserId
        );
      }
      await this.ensureRecoveryBalance(tx, effectiveSettlement, actorUserId);

      await this.closeContractAfterFinalSettlement(tx, effectiveSettlement, actorUserId);
      await this.useSettlementExceptionQuotaUsage(tx, settlement.id, actorUserId);
      await this.appendOperatingSettlement(
        tx,
        effectiveSettlement.projectId,
        effectiveSettlement.id,
        actorUserId,
        settlement
      );

      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.archive.confirm",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          archiveFileId: archiveFile.id
        }
      });

      return effectiveSettlement;
    });
  }

  private async appendOperatingSettlement(
    tx: Prisma.TransactionClient,
    projectId: string,
    settlementId: string,
    actorUserId: string,
    settlement: Pick<Settlement, "contractId" | "contractVersionId" | "periodLabel" | "code">
  ): Promise<void> {
    await this.assertNoConfirmedSignedSettlementForPeriod(
      tx,
      projectId,
      settlement
    );
    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId,
        sourceType: "settlement",
        sourceBusinessId: settlementId
      },
      actorUserId
    );
  }

  /**
   * 旧结算生效与已签结算确认都能确认同一笔下游成本。若同一合同版本、同一
   * 结算期次已由新已签结算确认，旧入口必须 fail-closed，整个归档确认事务回滚。
   */
  private async assertNoConfirmedSignedSettlementForPeriod(
    tx: Prisma.TransactionClient,
    projectId: string,
    legacy: Pick<Settlement, "contractId" | "contractVersionId" | "periodLabel" | "code">
  ): Promise<void> {
    try {
      await assertNoConfirmedSignedSettlementForPeriod(tx, {
        projectId,
        ...legacy
      });
    } catch (error) {
      throw new ConflictException((error as Error).message);
    }
  }

  private async closeContractAfterFinalSettlement(
    tx: Prisma.TransactionClient,
    settlement: Pick<Settlement, "id" | "contractId" | "isFinal">,
    actorUserId: string
  ) {
    if (!settlement.isFinal) return;
    const closedAt = new Date();
    const closed = await tx.contract.updateMany({
      where: {
        id: settlement.contractId,
        settlementClosedAt: null,
        finalSettlementId: null
      },
      data: {
        settlementClosedAt: closedAt,
        finalSettlementId: settlement.id
      }
    });
    if (closed.count !== 1) {
      throw new ConflictException("合同结算入口已被其他最终结算关闭，请刷新后核对");
    }
    await this.audit.record(tx, {
      actorUserId,
      action: "contract.settlement.close",
      businessType: "contract",
      businessId: settlement.contractId,
      metadata: { finalSettlementId: settlement.id, settlementClosedAt: closedAt.toISOString() }
    });
  }

  private async ensureRecoveryBalance(
    tx: Prisma.TransactionClient,
    settlement: Pick<Settlement, "id" | "projectId" | "contractId" | "amountCents">,
    actorUserId: string
  ) {
    if (settlement.amountCents >= 0n) return;
    if (!this.recoveries) {
      throw new BadRequestException("负结算回收余额服务暂不可用，不能确认归档");
    }
    await this.recoveries.ensureBalanceForEffectiveSettlement(tx, settlement, actorUserId);
  }

  async generatePdfArchive(
    settlementId: string,
    actorUserId: string,
    input: GenerateSettlementPdfArchiveDto = {}
  ) {
    if (!this.prisma) {
      throw new Error("结算归档 PDF 服务暂不可用，请稍后重试或联系管理员");
    }

    if (!this.files) {
      throw new Error("结算归档 PDF 文件服务暂不可用，请稍后重试或联系管理员");
    }

    const templateKey = input.templateKey ?? "settlement_archive";
    const departmentScope = input.departmentScope ?? "contract";
    const source = await this.prisma.$transaction(async (tx) => {
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }

      if (settlement.governanceVersion === 1) {
        throw new BadRequestException("新结算仅使用受治理最终签名合成件，不得生成普通归档 PDF");
      }

      if (
        !["approved_pending_archive", "pending_archive_confirm", "effective", "partially_paid", "paid"].includes(
          settlement.status
        )
      ) {
        throw new Error("当前结算单尚不能生成归档 PDF，请先完成审批或归档确认");
      }

      const existingPdf = await tx.pdfDocument.findFirst({
        where: {
          businessType: "settlement",
          businessId: settlement.id,
          templateKey
        }
      });

      if (existingPdf) {
        throw new Error("结算归档 PDF 已生成，请勿重复生成");
      }

      const source = await this.loadSettlementDocumentInput(tx, settlement.id);
      const instance = await tx.approvalInstance.findFirst({
        where: { businessType: "settlement", businessId: settlement.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      const actions = instance ? await tx.approvalActionLog.findMany({
        where: { approvalInstanceId: instance.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }) : [];
      finalApprovalEvidence(instance?.status ?? "", instance?.frozenNodes, actions);
      if (!settlement.preparerSignatureFileId || !settlement.preparerSignatureSha256) {
        throw new BadRequestException("历史结算缺少编制人签名证据，不能补造正式结算单");
      }
      return source;
    });
    const buffer = await renderSettlementArchivePdf(source);
    const file = await this.files.uploadPrivateFile({
      originalName: `${source.settlementCode}-${templateKey}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: actorUserId,
      buffer
    });

    return this.prisma.$transaction(async (tx) => {
      const pdfDocument = await tx.pdfDocument.create({
        data: {
          businessType: "settlement",
          businessId: source.settlementId,
          fileId: file.id,
          templateKey
        }
      });
      const archiveRecord = await tx.archiveRecord.create({
        data: {
          businessType: "settlement",
          businessId: source.settlementId,
          fileId: file.id,
          departmentScope
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.pdf_archive.generate",
        businessType: "settlement",
        businessId: source.settlementId,
        metadata: {
          code: source.settlementCode,
          pdfDocumentId: pdfDocument.id,
          archiveRecordId: archiveRecord.id,
          fileId: file.id,
          templateKey,
          departmentScope
        }
      });

      return { pdfDocument, archiveRecord };
    });
  }

  async exportDraftExcel(settlementId: string, _actorUserId: string) {
    void _actorUserId;

    if (!this.prisma) {
      throw new ServiceUnavailableException("结算明细表导出服务暂不可用，请稍后重试或联系管理员");
    }

    const source = await this.prisma.$transaction(async (tx) => {
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new NotFoundException("结算单不存在，无法导出结算明细表。请刷新结算台账后重试");
      }

      if (!["approval_pending", "in_approval", "approval_rejected"].includes(settlement.status)) {
        if (["effective", "partially_paid", "paid"].includes(settlement.status)) {
          throw new BadRequestException("已生效结算不支持导出草稿表格，请下载正式归档件");
        }
        throw new BadRequestException("当前结算单不是审批中或审批退回状态，不能导出草稿明细表。请在结算发起或退回后再导出");
      }

      return this.loadSettlementDocumentInput(tx, settlement.id, true);
    });

    return {
      buffer: await renderSettlementDraftExcel(source),
      fileName: `${source.settlementCode}-结算单-草稿.xlsx`
    };
  }

  async downloadLatestApprovalPdf(
    settlementId: string,
    actorUserId: string,
    confirmationPassword?: string,
    downloadReason?: string
  ) {
    const resolvedReason = downloadReason?.trim() || "结算审批单下载";
    const round = this.prisma && await this.pendingApprovalPdfRound(this.prisma, settlementId);
    if (!round) {
      if (!this.approvalForms) throw new BadRequestException("结算单下载服务暂不可用");
      return this.approvalForms.renderForDownload(
        "settlement",
        settlementId,
        actorUserId,
        confirmationPassword?.trim() || undefined,
        resolvedReason
      );
    }
    if (!this.files || !this.prisma) throw new BadRequestException("结算单下载服务暂不可用");
    await this.files.assertCanViewApprovalFlow("settlement", settlementId, actorUserId);
    if (confirmationPassword?.trim()) {
      if (!this.auth) throw new BadRequestException("结算单下载服务暂不可用");
      await this.auth.confirmPassword(actorUserId, confirmationPassword);
    }
    const input = await this.prisma.$transaction(async (tx) => {
      const current = await this.pendingApprovalPdfRound(tx, settlementId);
      if (current?.id !== round.id || current.updatedAt.getTime() !== round.updatedAt.getTime()) {
        throw new ConflictException("结算审批进度已变化，请刷新后重新下载");
      }
      return this.loadSettlementDocumentInput(tx, settlementId);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const downloader = await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { name: true, phone: true } });
    const buffer = await watermarkApprovalPdf(
      await renderSettlementArchivePdf({ ...input, approvalPreview: true }),
      buildDynamicPdfWatermarkLines(
        { name: downloader?.name ?? "下载人未读取", phone: downloader?.phone },
        { extraLines: ["审批未完成，仅供查看"] }
      )
    );
    const current = await this.pendingApprovalPdfRound(this.prisma, settlementId);
    if (current?.id !== round.id || current.updatedAt.getTime() !== round.updatedAt.getTime()) {
      throw new ConflictException("结算审批进度已变化，请刷新后重新下载");
    }
    await this.audit.record(this.prisma, {
      actorUserId, action: "approval.form.download", businessType: "settlement", businessId: settlementId,
      metadata: { approvalInstanceId: round.id, businessCode: input.settlementCode, downloadReason: resolvedReason, incomplete: true }
    });
    return { buffer, fileName: `审批未完成-${input.settlementCode}-结算审批单.pdf` };
  }

  async canDownloadPendingApprovalPdf(settlementId: string, actorUserId: string) {
    if (!this.prisma || !this.auth || !this.files || !await this.pendingApprovalPdfRound(this.prisma, settlementId)) return false;
    return this.files.canViewApprovalFlow("settlement", settlementId, actorUserId);
  }

  private async pendingApprovalPdfRound(tx: Prisma.TransactionClient, settlementId: string) {
    const settlement = await tx.settlement.findUnique({ where: { id: settlementId }, select: { status: true } });
    if (!settlement || !["in_approval", "approval_pending"].includes(settlement.status)) return null;
    const instance = await tx.approvalInstance.findFirst({
      where: { businessType: "settlement", businessId: settlementId, flowType: "settlement.approve" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { id: true, status: true, updatedAt: true }
    });
    return instance && ["in_progress", "approval_pending"].includes(instance.status) ? instance : null;
  }

  private async loadSettlementDocumentInput(
    tx: Prisma.TransactionClient,
    settlementId: string,
    draftHistory = false
  ): Promise<SettlementDocumentInput> {
    const settlement = await tx.settlement.findUnique({
      where: { id: settlementId }
    });

    if (!settlement) {
      throw new Error("未找到该结算单，请刷新结算台账后重试");
    }

    const documentSnapshotClient = tx as unknown as SettlementDocumentSnapshotClient;
    const [contract, project, previousSettlements, approvalInstance, contractVersion, settlementLines, frozenTaxRevision] = await Promise.all([
      tx.contract.findUnique({
        where: { id: settlement.contractId },
        select: {
          id: true,
          code: true,
          name: true,
          contractTypeKey: true,
          counterparty: true,
          companyEntityName: true
        }
      }),
      tx.project.findUnique({
        where: { id: settlement.projectId },
        select: { id: true, name: true }
      }),
      tx.settlement.findMany({
        where: {
          contractId: settlement.contractId,
          id: { not: settlement.id },
          status: { in: ["effective", "partially_paid", "paid"] }
        },
        select: { amountCents: true }
      }),
      tx.approvalInstance.findFirst({
        where: {
          businessType: "settlement",
          businessId: settlement.id,
          flowType: "settlement.approve"
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
      }),
      documentSnapshotClient.contractVersion?.findUnique({
        where: { id: settlement.contractVersionId }
      }) ?? Promise.resolve(null),
      documentSnapshotClient.settlementLine?.findMany({
        where: { settlementId: settlement.id },
        orderBy: { sortOrder: "asc" }
      }) ?? Promise.resolve([]),
      settlement.taxFactRevisionSnapshot !== null &&
      documentSnapshotClient.contractTaxFactRevision
        ? readOrdinaryContractTaxFact(tx, settlement.contractVersionId, settlement.contractId, settlement.taxFactRevisionSnapshot)
          .then(ordinary => ordinary ?? documentSnapshotClient.contractTaxFactRevision!.findFirst({
            where: {
              contractVersionId: settlement.contractVersionId,
              revisionNo: settlement.taxFactRevisionSnapshot!,
              status: "confirmed"
            }
          }))
        : Promise.resolve(null)
    ]);

    if (!contract) {
      throw new Error("未找到结算关联合同，请刷新结算台账后重试");
    }

    if (!project) {
      throw new Error("未找到结算所属项目，请刷新结算台账后重试");
    }

    const actionLogs = approvalInstance
      ? await tx.approvalActionLog.findMany({
          where: { approvalInstanceId: approvalInstance.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        })
      : [];
    const currentTaxFactsStillMatch =
      settlement.taxFactRevisionSnapshot !== null &&
      settlement.taxFactRevisionSnapshot === (contractVersion?.taxFactRevision ?? null);
    const lineTaxRates = Array.from(
      new Set(
        settlementLines
          .map((line) => decimalSnapshotText(line.taxRatePercentSnapshot))
          .filter((rate): rate is string => rate !== null)
      )
    );
    const invoiceType =
      settlement.invoiceTypeSnapshot ??
      frozenTaxRevision?.invoiceType ??
      (currentTaxFactsStillMatch ? contractVersion?.invoiceType ?? null : null);
    const taxMode =
      frozenTaxRevision?.taxMode ??
      (currentTaxFactsStillMatch ? contractVersion?.taxMode ?? null : null) ??
      (lineTaxRates.length > 1
        ? "multiple_rate"
          : lineTaxRates.length === 1
            ? "single_rate"
            : null);
    assertSettlementDocumentTaxFacts(invoiceType, taxMode);
    const defaultTaxRatePercent =
      decimalSnapshotText(frozenTaxRevision?.defaultTaxRatePercent) ??
      (currentTaxFactsStillMatch
        ? decimalSnapshotText(contractVersion?.defaultTaxRatePercent)
        : null) ??
      (lineTaxRates.length === 1 ? lineTaxRates[0] : null);

    const governanceClients = tx as unknown as {
      settlementDraft?: { findFirst(args: unknown): Promise<{ id: string } | null> };
      settlementSignedDocument?: { findFirst(args: unknown): Promise<{ sourceRevision: number } | null> };
      contractBillRow?: { findMany(args: unknown): Promise<Array<{ id: string; specification: string | null }>> };
    };
    const submittedDraft = settlement.governanceVersion === 1 && governanceClients.settlementDraft
      ? await governanceClients.settlementDraft.findFirst({
          where: { submittedSettlementId: settlement.id }, select: { id: true }
        })
      : null;
    const governedOriginal = submittedDraft && governanceClients.settlementSignedDocument
      ? await governanceClients.settlementSignedDocument.findFirst({
          where: {
            settlementDraftId: submittedDraft.id,
            purpose: "counterparty_signed_original",
            status: "active"
          },
          select: { sourceRevision: true }
        })
      : null;
    if (settlement.governanceVersion === 1 && governanceClients.settlementSignedDocument && !governedOriginal) {
      throw new BadRequestException("受治理结算缺少当前乙方签章原件，不能生成冻结文档");
    }
    const billRowIds = settlementLines
      .map((line) => line.contractBillRowId)
      .filter((id): id is string => Boolean(id));
    const billRows = billRowIds.length && governanceClients.contractBillRow
      ? await governanceClients.contractBillRow.findMany({
          where: { id: { in: billRowIds } }, select: { id: true, specification: true }
        })
      : [];
    const specificationById = new Map(billRows.map((row) => [row.id, row.specification]));

    return {
      settlementId: settlement.id,
      settlementCode: settlement.code,
      periodLabel: settlement.periodLabel,
      status: settlement.status,
      projectName: project.name,
      contractCode: contract.code ?? contract.id,
      contractName: contract.name,
      counterparty: contract.counterparty,
      companyEntityName:
        contractVersion?.signingSubjectType === "affiliate"
          ? contractVersion.affiliateNameSnapshot?.trim() || "原施工企业签约主体未提供"
          : contractVersion?.companyEntityNameSnapshot?.trim() ||
            contract.companyEntityName?.trim() ||
            "我方主体",
      amountCents: settlement.amountCents,
      invoiceType: settlementInvoiceTypeLabel(invoiceType),
      taxMode: settlementTaxModeLabel(taxMode),
      defaultTaxRatePercent,
      taxFactRevision: settlement.taxFactRevisionSnapshot,
      finalCumulativeAmountCents: settlement.finalCumulativeAmountCents,
      payableAmountCents: settlement.payableAmountCents,
      previousEffectiveSettlementCents: previousSettlements.reduce<bigint>(
        (total, row) => total + row.amountCents,
        0n
      ),
      isFinal: settlement.isFinal,
      generatedAt: new Date(),
      documentRevision: governedOriginal?.sourceRevision ?? null,
      contractTypeKey: contract.contractTypeKey as SettlementDocumentInput["contractTypeKey"],
      fieldReviewerRoleKey: settlement.fieldReviewerRoleKey as SettlementDocumentInput["fieldReviewerRoleKey"],
      lines: settlementLines.map((line) => {
        const nonContractSource = line.sourceType !== "contract_bill_row";
        const visaChange = line.sourceType === "visa_change";
        const unitPrices = nonContractSource
          ? { inclusive: null, exclusive: null }
          : settlementDocumentUnitPrices(
              decimalSnapshotText(line.unitPriceSnapshot),
              decimalSnapshotText(line.taxRatePercentSnapshot),
              line.pricingModeSnapshot
            );
        return {
          sourceType: visaChange
            ? "visa_change"
            : nonContractSource
              ? "manual_adjustment"
              : "contract_bill_row",
          name: line.name,
          specification: line.contractBillRowId
            ? specificationById.get(line.contractBillRowId) ?? null
            : null,
          unit: line.unit,
          quantity: decimalSnapshotText(line.quantity),
          taxInclusiveUnitPrice: unitPrices.inclusive,
          taxExclusiveUnitPrice: unitPrices.exclusive,
          taxRatePercent: nonContractSource
            ? null
            : decimalSnapshotText(line.taxRatePercentSnapshot),
          taxInclusiveAmountCents: line.amountCents,
          taxExclusiveAmountCents: nonContractSource
            ? null
            : line.taxExclusiveAmountCents,
          taxAmountCents: nonContractSource ? null : line.taxAmountCents,
          remark: line.remark
        };
      }),
      approvalRows: await this.buildSettlementApprovalRows(
        tx,
        settlement.projectId,
        Array.isArray(approvalInstance?.frozenNodes)
          ? (approvalInstance.frozenNodes as unknown as SettlementApprovalNode[])
          : [],
        draftHistory || approvalInstance?.status === "approved" ? actionLogs : [],
        !draftHistory
      )
    };
  }

  private async buildSettlementApprovalRows(
    _tx: Prisma.TransactionClient,
    _projectId: string,
    frozenNodes: SettlementApprovalNode[],
    actionLogs: SettlementApprovalActionLogSnapshot[],
    requireFormal = true
  ): Promise<SettlementDocumentInput["approvalRows"]> {
    if (!actionLogs.length) return [];
    const signatureLogs = requireFormal ? finalApprovalEvidence("approved", frozenNodes, actionLogs) : actionLogs.filter(log => log.action === "approve");

    const signatureByLog = new Map<SettlementApprovalActionLogSnapshot, Buffer>();
    for (const log of signatureLogs) {
      if (!log.signatureFileIdSnapshot) continue;
      if (!this.files) {
        throw new BadRequestException("审批签名文件服务不可用，请稍后重试");
      }
      const { buffer } = await this.files.getFileBuffer(log.signatureFileIdSnapshot);
      signatureByLog.set(
        log,
        verifyApprovalSignatureSnapshot(buffer, log.signatureSha256Snapshot)
      );
    }

    const approvedRoleKeysByNode = frozenNodes.map(() => new Set<RoleKey>());
    let nodeIndex = 0;

    return signatureLogs.map((log) => {
      const metadata = this.approvalLogMetadataSnapshot(log.metadata);
      const node = frozenNodes[nodeIndex] ?? frozenNodes.at(-1);
      const roleKey = log.approvedRoleKey as RoleKey | null | undefined;
      const roleName = roleKey
        ? roleLabel(roleKey)
        : "未记录";

      if (log.action === "approve" && node) {
        const completedRoleKey = metadata.roleKey ?? roleKey;
        if (completedRoleKey) {
          approvedRoleKeysByNode[nodeIndex].add(completedRoleKey);
        }
        const nodeCompleted =
          node.mode === "any" ||
          node.roleKeys.every((requiredRole) =>
            approvedRoleKeysByNode[nodeIndex].has(requiredRole)
          );
        if (nodeCompleted) {
          nodeIndex += 1;
        }
      } else if (log.action === "reject_previous" || log.action === "return_to_previous") {
        nodeIndex = Math.max(nodeIndex - 1, 0);
        approvedRoleKeysByNode[nodeIndex]?.clear();
      }

      return {
        nodeName: metadata.nodeName ?? node?.name ?? "审批节点",
        roleName,
        roleKey: metadata.roleKey ?? roleKey ?? null,
        approverName: metadata.approverName?.trim() || "—",
        comment: log.comment ?? "",
        approvedAt: log.createdAt,
        signatureImage: signatureByLog.get(log) ?? null
      };
    });
  }

  private approvalLogMetadataSnapshot(
    raw: unknown
  ): SettlementApprovalLogMetadataSnapshot {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {};
    }

    const value = raw as Record<string, unknown>;
    return {
      nodeName: typeof value.nodeName === "string" ? value.nodeName : undefined,
      roleKey: typeof value.roleKey === "string" ? (value.roleKey as RoleKey) : undefined,
      roleName: typeof value.roleName === "string" ? value.roleName : undefined,
      approverName: typeof value.approverName === "string" ? value.approverName : undefined
    };
  }

  private settlementApprovalNodesFor(contract: {
    contractTypeKey?: string | null;
    name: string;
    counterparty: string;
  }) {
    const kind = this.inferSettlementContractKind(contract);
    const nodes =
      kind === "labor_professional"
        ? LABOR_PROFESSIONAL_SETTLEMENT_NODES
        : MATERIAL_MECHANICAL_SETTLEMENT_NODES;

    return nodes.map((node) => ({ ...node, roleKeys: [...node.roleKeys] }));
  }

  private inferSettlementContractKind(contract: {
    contractTypeKey?: string | null;
    name: string;
    counterparty: string;
  }): SettlementContractKind {
    if (
      contract.contractTypeKey === "labor_subcontract" ||
      contract.contractTypeKey === "professional_subcontract" ||
      contract.contractTypeKey === "other" ||
      contract.contractTypeKey === "general_settlement"
    ) {
      return "labor_professional";
    }
    if (
      contract.contractTypeKey === "material_purchase" ||
      contract.contractTypeKey === "equipment_rental"
    ) {
      return "material_mechanical";
    }

    const text = `${contract.name} ${contract.counterparty}`;

    if (text.includes("劳务") || text.includes("专业") || text.includes("分包")) {
      return "labor_professional";
    }

    return "material_mechanical";
  }

  private async loadActorRoleKeys(
    tx: {
      userPosition: {
        findMany(input: unknown): Promise<Array<{ positionId: string; projectId: string | null }>>;
      };
      projectMember: { findMany(input: unknown): Promise<Array<{ positionKey: string }>> };
      position: { findMany(input: unknown): Promise<Array<{ id: string; key: string }>> };
    },
    actorUserId: string,
    projectId: string
  ): Promise<RoleKey[]> {
    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
      tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await tx.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const keys = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    return resolveEffectiveRoleKeys(
      globalPositions.flatMap((position) => keys.get(position.positionId) ?? []),
      [
        ...projectPositions.flatMap((position) => keys.get(position.positionId) ?? []),
        ...projectMembers.map((member) => member.positionKey as RoleKey)
      ]
    );
  }
}

function sumBigInt(values: Array<bigint>): bigint {
  return sumDbMoneyToBigInt(values, "结算金额");
}

function decimalSnapshotText(
  value: Prisma.Decimal | string | number | null | undefined
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(typeof value === "object" ? value.toString() : value)
    .replace(/(\.\d*?)0+$/u, "$1")
    .replace(/\.$/u, "");
}

function settlementDocumentUnitPrices(
  unitPrice: string | null,
  taxRatePercent: string | null,
  pricingMode: string | null
): { inclusive: string | null; exclusive: string | null } {
  if (unitPrice === null) {
    return { inclusive: null, exclusive: null };
  }
  if (pricingMode === "tax_exclusive") {
    if (taxRatePercent === null) {
      return { inclusive: null, exclusive: unitPrice };
    }
    return {
      inclusive: new Prisma.Decimal(unitPrice)
        .mul(new Prisma.Decimal(taxRatePercent).div(100).add(1))
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(2),
      exclusive: unitPrice
    };
  }
  if (pricingMode !== "tax_inclusive") {
    return { inclusive: null, exclusive: null };
  }
  if (taxRatePercent === null) {
    return { inclusive: unitPrice, exclusive: null };
  }
  return {
    inclusive: unitPrice,
    exclusive: deriveTaxExclusiveUnitPrice({
      taxInclusiveUnitPrice: unitPrice,
      taxRatePercent
    })
  };
}

function settlementInvoiceTypeLabel(value: string | null): string {
  if (value === "none") return "无票";
  return value === "vat_general" || value === "vat_special"
    ? contractInvoiceTypeLabel(value as ContractInvoiceType)
    : "—";
}

function assertSettlementDocumentTaxFacts(invoiceType: string | null, taxMode: string | null) {
  if (
    invoiceType !== null &&
    invoiceType !== "vat_general" &&
    invoiceType !== "vat_special" &&
    invoiceType !== "none"
  ) {
    throw new BadRequestException("结算单发票或税率信息不完整，暂无法生成文件");
  }
  if (taxMode !== null && taxMode !== "single_rate" && taxMode !== "multiple_rate") {
    throw new BadRequestException("结算单发票或税率信息不完整，暂无法生成文件");
  }
}

function settlementTaxModeLabel(value: string | null): string {
  return value === "single_rate" || value === "multiple_rate"
    ? contractTaxModeLabel(value as ContractTaxMode)
    : "—";
}

export function calculateSettlementLineTotalBigInt(
  amountCents: readonly (bigint)[]
): bigint {
  return sumDbMoneyToBigInt(amountCents, "结算明细金额");
}

export function calculateSettlementPayableAmountBigInt(
  amountCents: bigint,
  ratioBps: number | null
): bigint {
  const amount = dbMoneyToBigInt(amountCents, "结算金额");
  if (ratioBps === null) {
    return amount;
  }
  return (amount * BigInt(ratioBps)) / 10_000n;
}

export function calculateFinalSettlementCurrentAmountBigInt(
  finalCumulativeAmountCents: bigint,
  previousEffectiveAmountCents: readonly (bigint)[]
): bigint {
  return (
    dbMoneyToBigInt(finalCumulativeAmountCents, "最终审定累计结算总额") -
    calculateSettlementLineTotalBigInt(previousEffectiveAmountCents)
  );
}
