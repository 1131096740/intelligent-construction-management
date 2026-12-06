import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma, type Contract, type ContractTakeover, type ContractVersion } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  canPerform,
  chinaDateOnly,
  hasBillPrice,
  notionBillTaxRates,
  readBillTaxRate,
  type NotionBillRow
} from "@jiangkong/shared-domain";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { assertFormalContractCodeNotTombstoned } from "../contract-workbench/contract-formal-code-tombstone";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import {
  NOTION_BILL_KEY,
  SIMPLE_FORM_KEY,
  type NotionBillDocument,
  type SimpleContractForm
} from "../contract-html-document/contract-simple-workbench.types";
import { PrismaService } from "../database/prisma.service";
import { isContractCounterpartyScan } from "../file/contract-rich-body-file";
import { FileService } from "../file/file.service";
import { normalizeUploadedOriginalName, type MemoryUploadedFile } from "../file/uploaded-file";
import {
  OperatingSourceReplayService,
  missingOperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import {
  SIMPLE_TAKEOVER_KEY,
  SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT,
  normalizeNonNegativeYuan,
  normalizeNotionBill,
  normalizeSimpleForm,
  normalizeSimpleTakeoverMetadata,
  simpleText,
  toPersistedTakeoverContractTypeKey,
  toSimpleFormContractTypeKey,
  type SimpleTakeoverFileRef,
  type SimpleTakeoverMetadata,
  type SimpleTakeoverStatus
} from "./contract-simple-takeover.types";

type Tx = Prisma.TransactionClient;
type TakeoverScope = { takeover: ContractTakeover; contract: Contract; version: ContractVersion };

const SETTLEMENT_CONTRACT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract"
]);

const EDITABLE_TAKEOVER_STATUSES = new Set(["draft", "returned", "needs_supplement"]);

function toSimpleTakeoverStatus(dbStatus: string): SimpleTakeoverStatus {
  if (dbStatus === "needs_supplement") return "returned";
  if (dbStatus === "pending_finance" || dbStatus === "pending_review" || dbStatus === "confirmed" || dbStatus === "returned") {
    return dbStatus;
  }
  return "draft";
}

function toDbTakeoverStatusFilter(status: string): string {
  return status === "returned" ? "needs_supplement" : status;
}

function codeCollision(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" &&
    (error.meta?.target === "Contract_code_key" ||
      (Array.isArray(error.meta?.target) && error.meta.target.includes("code")));
}

function duplicateNumber() {
  return new BadRequestException("该合同编号已被使用，请更换后重试");
}

function readNumericCell(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const clean = value.replace(/,/gu, "").trim();
    if (!clean) return undefined;
    const parsed = Number(clean);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parseInput(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("请输入历史合同接管资料");
  }
  const body = recordValue(input);
  if (body.form !== undefined && (!body.form || typeof body.form !== "object" || Array.isArray(body.form))) {
    throw new BadRequestException("合同表单格式不正确");
  }
  return { body, rawForm: { ...body, ...recordValue(body.form) } };
}

function syncBillTerms(form: SimpleContractForm, bill: NotionBillDocument) {
  if (bill.rows.some(hasBillPrice)) {
    const amount = bill.totalAmountInclTaxYuan;
    form.amountYuan = amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)) ? amount : null;
  }
  const rates = notionBillTaxRates(bill);
  if (rates.length === 1) form.taxRatePercent = String(rates[0]);
}

function mapInvoiceType(invoice: string): "vat_special" | "vat_general" | "none" | null {
  const mapped: Record<string, "vat_special" | "vat_general" | "none"> = {
    "增值税专用发票": "vat_special",
    "增值税普通发票": "vat_general",
    "无票": "none",
    vat_special: "vat_special",
    vat_general: "vat_general",
    none: "none"
  };
  return mapped[invoice] ?? null;
}

function parseSignedDate(dateStr: string): Date {
  const clean = simpleText(dateStr);
  if (/^\d{4}-\d{2}-\d{2}$/u.test(clean)) {
    const parsed = new Date(`${clean}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function parseOpeningAmounts(body: Record<string, unknown>, fallback?: SimpleTakeoverMetadata) {
  try {
    const historicalSettledYuan = body.historicalSettledYuan === undefined
      ? (fallback?.historicalSettledYuan ?? 0)
      : normalizeNonNegativeYuan(body.historicalSettledYuan, "接管前历史已结算金额");
    const historicalPaidYuan = body.historicalPaidYuan === undefined
      ? (fallback?.historicalPaidYuan ?? 0)
      : normalizeNonNegativeYuan(body.historicalPaidYuan, "接管前历史已付金额");
    return { historicalSettledYuan, historicalPaidYuan };
  } catch (error) {
    throw new BadRequestException(error instanceof Error ? error.message : "历史期初金额格式不正确");
  }
}

@Injectable()
export class ContractSimpleTakeoverService {
  private readonly logger = new Logger(ContractSimpleTakeoverService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly files: FileService,
    private readonly audit: AuditService,
    private readonly freeze: OperationalWriteFreezeService,
    @Optional() private readonly sms?: ApprovalSmsService,
    @Optional()
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort = missingOperatingSourceReplayService()
  ) {}

  async list(actor: string, filters: { projectId?: string; status?: string } = {}) {
    const visibleProjectIds = await this.visibility.visibleProjectIds(actor);
    const requestedProjectId = simpleText(filters.projectId);
    const projectIds = requestedProjectId
      ? (visibleProjectIds.includes(requestedProjectId) ? [requestedProjectId] : [])
      : visibleProjectIds;
    if (!projectIds.length) return [];

    const statusFilter = simpleText(filters.status);
    const takeovers = await this.prisma.contractTakeover.findMany({
      where: {
        projectId: { in: projectIds },
        ...(statusFilter ? { takeoverStatus: toDbTakeoverStatusFilter(statusFilter) } : {})
      },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }]
    });
    if (!takeovers.length) return [];

    const [projects, contracts, versions, users] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: Array.from(new Set(takeovers.map(item => item.projectId))) } },
        select: { id: true, name: true }
      }),
      this.prisma.contract.findMany({
        where: { id: { in: Array.from(new Set(takeovers.map(item => item.contractId))) } }
      }),
      this.prisma.contractVersion.findMany({
        where: { id: { in: takeovers.map(item => item.contractVersionId) } }
      }),
      this.prisma.user.findMany({
        where: { id: { in: Array.from(new Set(takeovers.map(item => item.createdByUserId))) } },
        select: { id: true, name: true }
      })
    ]);

    const projectNameById = new Map(projects.map(item => [item.id, item.name]));
    const contractById = new Map(contracts.map(item => [item.id, item]));
    const versionById = new Map(versions.map(item => [item.id, item]));
    const userNameById = new Map(users.map(item => [item.id, item.name]));
    const rolesByProject = new Map<string, string[]>();

    const results = [];
    for (const takeover of takeovers) {
      const contract = contractById.get(takeover.contractId);
      const version = versionById.get(takeover.contractVersionId);
      if (!contract || !version) continue;
      const draft = recordValue(version.draftData);
      const meta = recordValue(draft[SIMPLE_TAKEOVER_KEY]);
      if (meta.entry !== "simple_takeover") continue;

      let roles = rolesByProject.get(takeover.projectId);
      if (!roles) {
        roles = await this.visibility.effectiveRoleKeys(actor, takeover.projectId);
        rolesByProject.set(takeover.projectId, roles);
      }
      if (!roles.some(role => (HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS as readonly string[]).includes(role))) {
        continue;
      }

      const normalizedMeta = normalizeSimpleTakeoverMetadata(meta);
      const form = normalizeSimpleForm(draft[SIMPLE_FORM_KEY], normalizeSimpleForm({
        contractName: contract.name,
        contractNo: contract.code ?? contract.temporaryCode ?? "",
        contractTypeKey: toSimpleFormContractTypeKey(contract.contractTypeKey),
        partyA: { name: contract.companyEntityName ?? "" },
        partyB: { name: contract.counterparty },
        amountYuan: Number(version.amountCents) / 100
      }));

      const canEdit = EDITABLE_TAKEOVER_STATUSES.has(takeover.takeoverStatus) &&
        takeover.createdByUserId === actor &&
        canPerform("contract.create", roles as never);
      const canFinanceReview = takeover.takeoverStatus === "pending_finance" &&
        canPerform("contract.takeover.finance_facts.confirm", roles as never);
      const canReview = takeover.takeoverStatus === "pending_review" &&
        canPerform("contract.archive.confirm", roles as never);

      results.push({
        takeoverId: takeover.id,
        contractId: contract.id,
        contractVersionId: version.id,
        projectId: takeover.projectId,
        projectName: projectNameById.get(takeover.projectId) ?? "",
        contractNo: contract.code ?? (form.contractNo || contract.temporaryCode || ""),
        contractName: contract.name,
        contractTypeKey: contract.contractTypeKey ?? "generic_contract",
        counterparty: contract.counterparty,
        amountYuan: Number(version.amountCents) / 100,
        historicalSettledYuan: Number(takeover.historicalSettledCents) / 100,
        historicalPaidYuan: Number(takeover.historicalPaidCents) / 100,
        signedScanCount: normalizedMeta.signedScanIds.length,
        takeoverStatus: toSimpleTakeoverStatus(takeover.takeoverStatus),
        reviewComment: takeover.reviewComment,
        createdByName: userNameById.get(takeover.createdByUserId) ?? "",
        canEdit,
        canFinanceReview,
        canReview,
        createdAt: takeover.createdAt.toISOString(),
        updatedAt: takeover.updatedAt.toISOString()
      });
    }
    return results;
  }

  async create(actor: string, input: unknown) {
    const { body, rawForm } = parseInput(input);
    const projectId = simpleText(body.projectId);
    if (!projectId || !simpleText(rawForm.contractName)) {
      throw new BadRequestException("请选择所属项目并填写合同名称");
    }
    const opening = parseOpeningAmounts(body);
    return this.prisma.$transaction(async tx => {
      const roles = await this.visibility.effectiveRoleKeys(actor, projectId);
      if (!canPerform("contract.create", roles as never)) {
        throw new ForbiddenException("当前账号无权在此项目录入历史合同接管");
      }
      const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, isActive: true } });
      if (!project?.isActive) throw new BadRequestException("项目不存在或已停用，不能录入历史合同");

      const form = normalizeSimpleForm({
        ...rawForm,
        contractNo: simpleText(rawForm.contractNo)
      });
      if (rawForm.partyA === undefined) {
        form.partyA = await this.defaultPartyA(tx, projectId, form.contractRelationship);
      }
      form.contractRelationship ??= "in_ledger";
      const notionBill = normalizeNotionBill(body.notionBill, form.taxRatePercent);
      syncBillTerms(form, notionBill);

      if (form.contractNo) await this.assertAvailableCode(tx, form.contractNo);

      const persistedTypeKey = toPersistedTakeoverContractTypeKey(simpleText(rawForm.contractTypeKey) || form.contractTypeKey);
      const { contractValues, versionValues, companySelection } = await this.draftValues(tx, projectId, form, persistedTypeKey);
      const tempCode = form.contractNo || `HT-TK-${randomUUID().slice(0, 8).toUpperCase()}`;

      const contract = await tx.contract.create({
        data: {
          ...contractValues,
          code: null,
          temporaryCode: tempCode,
          source: "historical_takeover",
          projectId,
          ownerUserId: actor
        }
      });

      const meta: SimpleTakeoverMetadata = {
        entry: "simple_takeover",
        historicalSettledYuan: opening.historicalSettledYuan,
        historicalPaidYuan: opening.historicalPaidYuan,
        signedScanIds: [],
        originalContractTypeKey: persistedTypeKey
      };

      const version = await tx.contractVersion.create({
        data: {
          ...versionValues,
          contractId: contract.id,
          versionNo: 1,
          changeType: "original",
          status: "draft",
          draftRevision: 1,
          templateSnapshot: { historicalTakeover: true, entry: "simple_takeover" },
          clauseSnapshot: [],
          draftData: this.mergeDraft({}, form, notionBill, meta, companySelection)
        }
      });

      await this.syncParties(tx, version.id, form);

      const terms = await tx.paymentTermsVersion.create({
        data: {
          contractId: contract.id,
          contractVersionId: version.id,
          versionNo: 1,
          status: "draft",
          originalText: form.paymentTermsText || "按合同约定付款"
        }
      });

      const takeover = await tx.contractTakeover.create({
        data: {
          projectId,
          contractId: contract.id,
          contractVersionId: version.id,
          paymentTermsVersionId: terms.id,
          takeoverLevel: "A",
          takeoverStatus: "draft",
          lifecycleStatus: "in_progress",
          signedAt: parseSignedDate(form.signDate),
          historicalSettledCents: BigInt(Math.round(opening.historicalSettledYuan * 100)),
          historicalPaidCents: BigInt(Math.round(opening.historicalPaidYuan * 100)),
          balanceSourceSummary: "极简接管期初",
          createdByUserId: actor
        }
      });

      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.create",
        businessType: "contract_takeover",
        businessId: takeover.id,
        metadata: { projectId, contractId: contract.id, contractVersionId: version.id, contractTypeKey: persistedTypeKey }
      });

      return this.snapshot(tx, { takeover, contract, version }, actor);
    });
  }

  async get(takeoverId: string, actor: string) {
    return this.prisma.$transaction(async tx => {
      const scope = await this.loadScope(tx, takeoverId);
      await this.assertCanRead(scope.takeover.projectId, actor);
      return this.snapshot(tx, scope, actor);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async save(takeoverId: string, actor: string, input: unknown) {
    const { body, rawForm } = parseInput(input);
    return this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, takeoverId, actor);
      const draft = recordValue(scope.version.draftData);
      const currentMeta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      const currentForm = this.readForm(scope.contract, scope.version, draft);
      const form = normalizeSimpleForm(rawForm, currentForm);
      if (!form.contractName) throw new BadRequestException("请填写合同名称");
      form.contractRelationship ??= "in_ledger";

      const notionBill = body.notionBill === undefined
        ? normalizeNotionBill(draft[NOTION_BILL_KEY], currentForm.taxRatePercent)
        : normalizeNotionBill(body.notionBill, form.taxRatePercent);
      if (body.notionBill !== undefined) syncBillTerms(form, notionBill);

      const opening = parseOpeningAmounts(body, currentMeta);
      if (form.contractNo) await this.assertAvailableCode(tx, form.contractNo, scope.contract.id);

      const persistedTypeKey = toPersistedTakeoverContractTypeKey(
        simpleText(rawForm.contractTypeKey) || currentMeta.originalContractTypeKey || form.contractTypeKey
      );
      const { contractValues, versionValues, companySelection } = await this.draftValues(tx, scope.contract.projectId, form, persistedTypeKey);

      const updatedContract = await tx.contract.update({
        where: { id: scope.contract.id },
        data: {
          ...contractValues,
          code: null,
          ...(form.contractNo ? { temporaryCode: form.contractNo } : {})
        }
      });

      const nextMeta: SimpleTakeoverMetadata = {
        ...currentMeta,
        historicalSettledYuan: opening.historicalSettledYuan,
        historicalPaidYuan: opening.historicalPaidYuan,
        originalContractTypeKey: persistedTypeKey
      };

      const updatedVersion = await tx.contractVersion.update({
        where: { id: scope.version.id },
        data: {
          ...versionValues,
          draftRevision: { increment: 1 },
          draftData: this.mergeDraft(draft, form, notionBill, nextMeta, companySelection)
        }
      });

      await this.syncParties(tx, scope.version.id, form);
      await tx.paymentTermsVersion.update({
        where: { id: scope.takeover.paymentTermsVersionId },
        data: { originalText: form.paymentTermsText || "按合同约定付款" }
      });

      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          signedAt: parseSignedDate(form.signDate),
          historicalSettledCents: BigInt(Math.round(opening.historicalSettledYuan * 100)),
          historicalPaidCents: BigInt(Math.round(opening.historicalPaidYuan * 100))
        }
      });

      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.save",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { contractVersionId: scope.version.id }
      });

      return this.snapshot(tx, { takeover: updatedTakeover, contract: updatedContract, version: updatedVersion }, actor);
    });
  }

  async uploadSignedScan(takeoverId: string, actor: string, upload: MemoryUploadedFile | undefined) {
    if (!upload || upload.size !== upload.buffer.length || !isContractCounterpartyScan(upload.mimetype, upload.buffer)) {
      throw new BadRequestException("请选择有效的 PDF、JPG、PNG 或 WebP 已签合同扫描件");
    }
    this.freeze.assertCanWrite("files");
    await this.prisma.$transaction(tx => this.lockEditable(tx, takeoverId, actor));

    const file = await this.files.uploadPrivateFile({
      originalName: normalizeUploadedOriginalName(upload.originalname),
      mimeType: upload.mimetype,
      sizeBytes: upload.size,
      uploadedByUserId: actor,
      buffer: upload.buffer
    });

    try {
      return await this.prisma.$transaction(async tx => {
        const scope = await this.lockEditable(tx, takeoverId, actor);
        const draft = recordValue(scope.version.draftData);
        const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
        if (meta.signedScanIds.length >= SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT) {
          throw new BadRequestException("已签合同扫描件最多可上传二十份");
        }
        const nextMeta: SimpleTakeoverMetadata = {
          ...meta,
          signedScanIds: [...meta.signedScanIds, file.id]
        };
        const updatedVersion = await tx.contractVersion.update({
          where: { id: scope.version.id },
          data: {
            draftRevision: { increment: 1 },
            draftData: { ...draft, [SIMPLE_TAKEOVER_KEY]: nextMeta } as unknown as Prisma.InputJsonObject
          }
        });
        await this.audit.record(tx, {
          actorUserId: actor,
          action: "contract_takeover.simple.file.upload",
          businessType: "contract_takeover",
          businessId: scope.takeover.id,
          metadata: { fileId: file.id }
        });
        const snap = await this.snapshot(tx, { ...scope, version: updatedVersion }, actor);
        return {
          file: snap.signedScans.find(item => item.id === file.id)!,
          signedScans: snap.signedScans,
          readiness: snap.readiness
        };
      });
    } catch (error) {
      await this.files.discardUnlinkedGeneratedFiles([file.id], actor);
      throw error;
    }
  }

  async removeSignedScan(takeoverId: string, actor: string, fileId: string) {
    return this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, takeoverId, actor);
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      if (!meta.signedScanIds.includes(fileId)) {
        throw new NotFoundException("未找到该已签合同扫描件");
      }
      const nextMeta: SimpleTakeoverMetadata = {
        ...meta,
        signedScanIds: meta.signedScanIds.filter(id => id !== fileId)
      };
      const updatedVersion = await tx.contractVersion.update({
        where: { id: scope.version.id },
        data: {
          draftRevision: { increment: 1 },
          draftData: { ...draft, [SIMPLE_TAKEOVER_KEY]: nextMeta } as unknown as Prisma.InputJsonObject
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.file.remove",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { fileId }
      });
      const snap = await this.snapshot(tx, { ...scope, version: updatedVersion }, actor);
      return { signedScans: snap.signedScans, readiness: snap.readiness };
    });
  }

  async readSignedScan(takeoverId: string, actor: string, fileId: string) {
    return this.prisma.$transaction(async tx => {
      const scope = await this.loadScope(tx, takeoverId);
      await this.assertCanRead(scope.takeover.projectId, actor);
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      if (!meta.signedScanIds.includes(fileId)) {
        throw new NotFoundException("未找到该已签合同扫描件");
      }
      const fileObj = await tx.fileObject.findUnique({ where: { id: fileId } });
      if (!fileObj) throw new NotFoundException("附件文件不存在或已清理");
      const { buffer } = await this.files.getFileBuffer(fileId, tx);
      return { buffer, fileName: fileObj.originalName, mimeType: fileObj.mimeType };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async assertCanImportBill(takeoverId: string, actor: string) {
    await this.prisma.$transaction(tx => this.lockEditable(tx, takeoverId, actor));
  }

  async submitReview(takeoverId: string, actor: string) {
    const result = await this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, takeoverId, actor);
      const snap = await this.snapshot(tx, scope, actor);
      if (!snap.readiness.canSubmitReview) {
        throw new BadRequestException(snap.readiness.missingForReview.join("；") || "请补齐历史合同必填资料后再推送财务核对");
      }
      const now = new Date();
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "pending_finance",
          submittedByUserId: actor,
          submittedAt: now,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          reviewComment: null
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.submit_review",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: {
          projectId: scope.takeover.projectId,
          contractId: scope.contract.id,
          contractName: scope.contract.name,
          signedScanCount: snap.signedScans.length,
          nextStatus: "pending_finance"
        }
      });
      const financeReviewers = await this.loadFinanceReviewers(tx, scope.takeover.projectId);
      const updatedSnapshot = await this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor);
      return { snapshot: updatedSnapshot, financeReviewers };
    });

    await this.notifyRecipientsBestEffort(takeoverId, result.financeReviewers, "历史合同期初金额核对", "财务");
    return result.snapshot;
  }

  async financeConfirm(takeoverId: string, actor: string, input: unknown) {
    const body = input && typeof input === "object" && !Array.isArray(input) ? recordValue(input) : {};
    const result = await this.prisma.$transaction(async tx => {
      const scope = await this.lockPendingFinanceForFinance(tx, takeoverId, actor);
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      const opening = parseOpeningAmounts(body, meta);
      const nextMeta: SimpleTakeoverMetadata = {
        ...meta,
        historicalSettledYuan: opening.historicalSettledYuan,
        historicalPaidYuan: opening.historicalPaidYuan
      };
      const now = new Date();
      const updatedVersion = await tx.contractVersion.update({
        where: { id: scope.version.id },
        data: {
          draftRevision: { increment: 1 },
          draftData: { ...draft, [SIMPLE_TAKEOVER_KEY]: nextMeta } as unknown as Prisma.InputJsonObject
        }
      });
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "pending_review",
          historicalSettledCents: BigInt(Math.round(opening.historicalSettledYuan * 100)),
          historicalPaidCents: BigInt(Math.round(opening.historicalPaidYuan * 100)),
          historicalBalanceConfirmedByUserId: actor,
          historicalBalanceConfirmedAt: now,
          reviewComment: null
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.finance_confirm",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: {
          historicalSettledYuan: opening.historicalSettledYuan,
          historicalPaidYuan: opening.historicalPaidYuan
        }
      });
      const directors = await this.loadContractDirectors(tx);
      const updatedSnapshot = await this.snapshot(
        tx,
        { ...scope, version: updatedVersion, takeover: updatedTakeover },
        actor
      );
      return { snapshot: updatedSnapshot, directors };
    });

    await this.notifyRecipientsBestEffort(takeoverId, result.directors, "历史合同接管复核", "合同部主管");
    return result.snapshot;
  }

  async financeReject(takeoverId: string, actor: string, rawReason: unknown) {
    const reason = simpleText(rawReason);
    if (!reason) throw new BadRequestException("退回修改时请填写退回原因");
    return this.prisma.$transaction(async tx => {
      const scope = await this.lockPendingFinanceForFinance(tx, takeoverId, actor);
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "needs_supplement",
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          reviewComment: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.finance_reject",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { reason }
      });
      return this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor);
    });
  }

  async rejectReview(takeoverId: string, actor: string, rawReason: unknown) {
    const reason = simpleText(rawReason);
    if (!reason) throw new BadRequestException("退回修改时请填写退回原因");
    return this.prisma.$transaction(async tx => {
      const scope = await this.lockPendingReviewForDirector(tx, takeoverId, actor);
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "needs_supplement",
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          reviewComment: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.reject_review",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { reason }
      });
      return this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor);
    });
  }

  async approveReview(takeoverId: string, actor: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async tx => {
          const scope = await this.lockPendingReviewForDirector(tx, takeoverId, actor);
          const draft = recordValue(scope.version.draftData);
          const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
          const form = this.readForm(scope.contract, scope.version, draft);
          const notionBill = normalizeNotionBill(draft[NOTION_BILL_KEY], form.taxRatePercent);

          if (meta.signedScanIds.length < 1 || meta.signedScanIds.length > SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT) {
            throw new BadRequestException("请至少保留一份已签合同扫描件后再复核通过");
          }
          const amountCents = BigInt(Math.round((form.amountYuan ?? 0) * 100));
          if (amountCents <= 0n) {
            throw new BadRequestException("合同总金额必须大于 0");
          }

          const persistedTypeKey = toPersistedTakeoverContractTypeKey(
            meta.originalContractTypeKey || scope.contract.contractTypeKey || form.contractTypeKey
          );
          const isSettlementContract = SETTLEMENT_CONTRACT_TYPE_KEYS.has(persistedTypeKey);
          const formalCode = simpleText(form.contractNo) || await this.nextFormalCode(tx);
          await this.assertAvailableCode(tx, formalCode, scope.contract.id);

          const approvedAt = new Date();
          const { contractValues, versionValues, companySelection } = await this.draftValues(
            tx,
            scope.contract.projectId,
            { ...form, contractNo: formalCode },
            persistedTypeKey
          );

          const invoiceType = versionValues.invoiceType ?? "vat_special";
          const billRates = notionBillTaxRates(notionBill);
          const parsedFormRate = readBillTaxRate(form.taxRatePercent);
          const effectiveRateNum = billRates.length === 1
            ? billRates[0]
            : (parsedFormRate ?? (billRates[0] ?? (invoiceType === "none" ? 0 : 13)));
          const defaultTaxRatePercent = new Prisma.Decimal(effectiveRateNum);
          const taxMode = billRates.length > 1 ? "multiple_rate" : "single_rate";
          const signingSubjectType = form.contractRelationship === "affiliate" ? "affiliate" : "our_company";
          const settlementMode = isSettlementContract ? "settlement_required" : "direct_payment";
          const affiliateAssignment = signingSubjectType === "affiliate"
            ? await tx.projectAffiliateAssignment.findFirst({
                where: { projectId: scope.contract.projectId, endedAt: null },
                orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
              })
            : null;
          if (signingSubjectType === "affiliate" && !affiliateAssignment) {
            throw new BadRequestException("当前项目尚未配置唯一施工企业（挂靠主体），请先在项目经营配置中设置后再复核挂靠合同");
          }

          const updatedContract = await tx.contract.update({
            where: { id: scope.contract.id },
            data: {
              ...contractValues,
              code: formalCode,
              temporaryCode: formalCode
            }
          });

          const updatedVersion = await tx.contractVersion.update({
            where: { id: scope.version.id },
            data: {
              ...versionValues,
              status: "effective",
              effectiveAt: approvedAt,
              taxFactsFrozenAt: approvedAt,
              taxFactStatus: "confirmed",
              taxFactSource: "contract_document",
              invoiceType,
              defaultTaxRatePercent,
              taxMode,
              settlementMode,
              settlementModeSource: "backfill",
              settlementModeConfirmedByUserId: actor,
              settlementModeConfirmedAt: approvedAt,
              signingSubjectType,
              ...(signingSubjectType === "affiliate" && affiliateAssignment
                ? {
                    affiliateAssignmentId: affiliateAssignment.id,
                    affiliateBusinessPartyVersionId: affiliateAssignment.businessPartyVersionId,
                    affiliateNameSnapshot: affiliateAssignment.affiliateNameSnapshot,
                    affiliateCreditCodeSnapshot: affiliateAssignment.affiliateCreditCodeSnapshot
                  }
                : {
                    affiliateAssignmentId: null,
                    affiliateBusinessPartyVersionId: null,
                    affiliateNameSnapshot: null,
                    affiliateCreditCodeSnapshot: null
                  }),
              ...(companySelection
                ? {
                    companyEntityIdSnapshot: companySelection.id,
                    companyEntityVersionId: companySelection.versionId,
                    companyEntityNameSnapshot: companySelection.name,
                    companyEntityCreditCodeSnapshot: companySelection.unifiedSocialCreditCode,
                    companyEntityRegisteredAddressSnapshot: companySelection.registeredAddress
                  }
                : {}),
              draftData: this.mergeDraft(
                draft,
                { ...form, contractNo: formalCode },
                notionBill,
                meta,
                companySelection
              )
            }
          });

          await this.syncParties(tx, scope.version.id, { ...form, contractNo: formalCode });

          // Freeze ContractBill & ContractBillRow for downstream settlement creation.
          await this.freezeContractBill(tx, scope.version.id, notionBill, effectiveRateNum);

          // Freeze PaymentTermsVersion & ensure a usable stage exists.
          const termsText = form.paymentTermsText || "按合同约定付款";
          await tx.paymentTermsVersion.update({
            where: { id: scope.takeover.paymentTermsVersionId },
            data: { status: "effective", originalText: termsText }
          });
          const existingStages = await tx.paymentTermsStage.count({
            where: { paymentTermsVersionId: scope.takeover.paymentTermsVersionId }
          });
          if (existingStages === 0) {
            await tx.paymentTermsStage.create({
              data: {
                id: randomUUID(),
                paymentTermsVersionId: scope.takeover.paymentTermsVersionId,
                name: isSettlementContract ? "进度结算付款" : "按合同约定付款",
                stageType: "progress",
                basis: isSettlementContract ? "current_settlement" : "contract_amount",
                ratioBps: 10000,
                fixedAmountCents: null,
                triggerAnchor: isSettlementContract ? "settlement_effective" : "contract_effective",
                triggerEvent: isSettlementContract ? "结算生效后按约定付款" : "合同生效后按约定付款",
                dueDays: 0,
                requiresInvoice: invoiceType !== "none",
                allowsEarlyPayment: false,
                allowsInstallments: true,
                originalText: termsText
              }
            });
          }

          // Archive all uploaded signed contract scan files into ContractArchiveFile (protocol v1).
          const scanObjects = await tx.fileObject.findMany({
            where: { id: { in: meta.signedScanIds } },
            select: { id: true }
          });
          if (scanObjects.length !== meta.signedScanIds.length) {
            throw new BadRequestException("部分已签合同扫描件已丢失，请重新上传后再复核");
          }
          for (const fileId of meta.signedScanIds) {
            await tx.contractArchiveFile.create({
              data: {
                contractVersionId: scope.version.id,
                fileId,
                archiveProtocolVersion: 1,
                uploadedByUserId: scope.takeover.createdByUserId,
                confirmedByUserId: actor,
                confirmedAt: approvedAt,
                status: "confirmed"
              }
            });
          }

          // Optional historical opening settled / paid balances.
          const historicalSettledCents = BigInt(Math.round(meta.historicalSettledYuan * 100));
          const historicalPaidCents = BigInt(Math.round(meta.historicalPaidYuan * 100));
          const normalAllocatedCents = isSettlementContract
            ? (historicalPaidCents < historicalSettledCents ? historicalPaidCents : historicalSettledCents)
            : 0n;
          const excessAllocatedCents = historicalPaidCents - normalAllocatedCents;

          let historicalInitialSettlementId: string | null = null;
          if (isSettlementContract && historicalSettledCents > 0n) {
            const settlement = await tx.settlement.create({
              data: {
                projectId: scope.takeover.projectId,
                contractId: scope.contract.id,
                contractVersionId: scope.version.id,
                paymentTermsVersionId: scope.takeover.paymentTermsVersionId,
                code: `HT-OPEN-${scope.takeover.id}`,
                periodLabel: "历史期初",
                status: "effective",
                amountCents: historicalSettledCents,
                payableAmountCents: historicalSettledCents,
                paidAmountCents: normalAllocatedCents,
                sourceType: "historical_takeover",
                sourceTakeoverId: scope.takeover.id,
                isFinal: false
              },
              select: { id: true }
            });
            historicalInitialSettlementId = settlement.id;
          }

          if (excessAllocatedCents > 0n) {
            const account = await tx.contractTakeoverBalanceAccount.create({
              data: {
                takeoverId: scope.takeover.id,
                balanceType: "historical_advance",
                openingCents: excessAllocatedCents,
                balanceCents: excessAllocatedCents
              },
              select: { id: true }
            });
            await tx.contractTakeoverBalanceEntry.create({
              data: {
                accountId: account.id,
                entryKind: "opening",
                amountCents: excessAllocatedCents,
                settlementId: historicalInitialSettlementId,
                idempotencyKey: `simple-takeover:${scope.takeover.id}:opening:historical_advance`,
                createdByUserId: actor
              }
            });
          }

          const updatedTakeover = await tx.contractTakeover.update({
            where: { id: scope.takeover.id },
            data: {
              takeoverStatus: "confirmed",
              takeoverLevel: "A",
              confirmedByUserId: actor,
              confirmedAt: approvedAt,
              historicalSettledCents,
              historicalPaidCents,
              historicalAdvancePaidCents: excessAllocatedCents,
              historicalBalanceConfirmedByUserId: scope.takeover.historicalBalanceConfirmedByUserId ?? actor,
              historicalBalanceConfirmedAt: scope.takeover.historicalBalanceConfirmedAt ?? approvedAt,
              activatedByUserId: actor,
              activatedAt: approvedAt,
              activationIdempotencyKey: `simple-takeover:${scope.takeover.id}`,
              historicalInitialSettlementId,
              reviewComment: null
            }
          });

          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: scope.takeover.projectId,
              sourceType: "contract_version",
              sourceBusinessId: scope.version.id
            },
            actor
          );
          if (historicalInitialSettlementId) {
            await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
              tx,
              {
                projectId: scope.takeover.projectId,
                sourceType: "settlement",
                sourceBusinessId: historicalInitialSettlementId
              },
              actor
            );
          }

          await this.audit.record(tx, {
            actorUserId: actor,
            action: "contract_takeover.simple.approve_review",
            businessType: "contract_takeover",
            businessId: scope.takeover.id,
            metadata: {
              contractId: updatedContract.id,
              contractVersionId: updatedVersion.id,
              formalCode,
              archivedScanCount: meta.signedScanIds.length,
              historicalSettledCents: historicalSettledCents.toString(),
              historicalPaidCents: historicalPaidCents.toString(),
              historicalInitialSettlementId
            }
          });

          return this.snapshot(tx, { takeover: updatedTakeover, contract: updatedContract, version: updatedVersion }, actor);
        });
      } catch (error) {
        if (!codeCollision(error) || attempt === 2) {
          if (codeCollision(error)) throw duplicateNumber();
          throw error;
        }
      }
    }
    throw duplicateNumber();
  }

  private async freezeContractBill(
    tx: Tx,
    contractVersionId: string,
    notionBill: NotionBillDocument,
    defaultTaxRate: number
  ) {
    const oldBills = await tx.contractBill.findMany({ where: { contractVersionId }, select: { id: true } });
    if (oldBills.length) {
      await tx.contractBillRow.deleteMany({ where: { contractBillId: { in: oldBills.map(b => b.id) } } });
      await tx.contractBill.deleteMany({ where: { id: { in: oldBills.map(b => b.id) } } });
    }

    const colByKey = new Map(notionBill.columns.filter(c => c.systemKey).map(c => [c.systemKey!, c.id]));
    const meaningfulRows = notionBill.rows.filter(row => {
      const name = simpleText(row.cells[colByKey.get("name") ?? "name"]);
      return Boolean(name) || hasBillPrice(row);
    });
    if (!meaningfulRows.length) return;

    const preparedRows = meaningfulRows.map((row: NotionBillRow, index: number) => {
      const itemName = simpleText(row.cells[colByKey.get("name") ?? "name"]) || `清单项 ${index + 1}`;
      const specification = simpleText(row.cells[colByKey.get("spec") ?? "spec"]) || null;
      const unit = simpleText(row.cells[colByKey.get("unit") ?? "unit"]) || "项";
      const qtyNum = readNumericCell(row.cells[colByKey.get("quantity") ?? "quantity"]);
      const inclPriceNum = readNumericCell(row.cells[colByKey.get("unitPriceInclTax") ?? "unitPriceInclTax"]);
      const exclPriceNum = readNumericCell(row.cells[colByKey.get("unitPriceExclTax") ?? "unitPriceExclTax"]);
      const rowRateNum = readBillTaxRate(row.cells[colByKey.get("taxRate") ?? "taxRate"]);
      const effectiveRate = rowRateNum ?? defaultTaxRate;
      const inclAmountNum = readNumericCell(row.cells[colByKey.get("amountInclTax") ?? "amountInclTax"]);
      const exclAmountNum = readNumericCell(row.cells[colByKey.get("amountExclTax") ?? "amountExclTax"]);

      const hasPricing = inclAmountNum !== undefined && inclAmountNum >= 0;
      const taxInclusiveAmountCents = hasPricing ? BigInt(Math.round(inclAmountNum * 100)) : null;
      const taxExclusiveAmountCents = hasPricing
        ? BigInt(Math.round((exclAmountNum ?? (inclAmountNum / (1 + effectiveRate / 100))) * 100))
        : null;
      const taxAmountCents = taxInclusiveAmountCents !== null && taxExclusiveAmountCents !== null
        ? taxInclusiveAmountCents - taxExclusiveAmountCents
        : null;

      const resolvedUnitPrice = inclPriceNum !== undefined
        ? inclPriceNum
        : (exclPriceNum !== undefined ? Math.round(exclPriceNum * (1 + effectiveRate / 100) * 100) / 100 : undefined);
      const resolvedExclPrice = exclPriceNum !== undefined
        ? exclPriceNum
        : (resolvedUnitPrice !== undefined ? Math.round((resolvedUnitPrice / (1 + effectiveRate / 100)) * 100) / 100 : undefined);
      const confirmedPricing = resolvedUnitPrice !== undefined && effectiveRate > 0;

      return {
        rowKey: row.id || `row-${index + 1}`,
        sortOrder: index + 1,
        itemCode: `ITEM-${String(index + 1).padStart(3, "0")}`,
        itemName,
        specification,
        unit,
        quantity: qtyNum !== undefined ? new Prisma.Decimal(qtyNum) : null,
        unitPrice: resolvedUnitPrice !== undefined ? new Prisma.Decimal(resolvedUnitPrice) : null,
        taxExclusiveUnitPrice: resolvedExclPrice !== undefined ? new Prisma.Decimal(resolvedExclPrice) : null,
        taxRate: effectiveRate > 0 ? new Prisma.Decimal(effectiveRate) : null,
        taxRateSource: rowRateNum !== undefined && rowRateNum !== defaultTaxRate ? "row_override" : "version_default",
        pricingFactStatus: confirmedPricing ? "confirmed" : "unconfirmed",
        precisionPolicy: "two_decimal",
        numericProtocolVersion: 1,
        taxInclusiveAmountCents,
        taxExclusiveAmountCents,
        taxAmountCents,
        isProvisional: false,
        settlementBasis: null,
        customData: {
          historicalTakeover: true,
          simpleTakeover: true,
          note: simpleText(row.cells[colByKey.get("remark") ?? "remark"])
        } as Prisma.InputJsonValue
      };
    });

    const totals = preparedRows.reduce(
      (sum, row) => ({
        taxInclusiveAmountCents: sum.taxInclusiveAmountCents + (row.taxInclusiveAmountCents ?? 0n),
        taxExclusiveAmountCents: sum.taxExclusiveAmountCents + (row.taxExclusiveAmountCents ?? 0n),
        taxAmountCents: sum.taxAmountCents + (row.taxAmountCents ?? 0n)
      }),
      { taxInclusiveAmountCents: 0n, taxExclusiveAmountCents: 0n, taxAmountCents: 0n }
    );

    const bill = await tx.contractBill.create({
      data: {
        contractVersionId,
        billKey: "main",
        name: "合同清单",
        amountRole: "included",
        pricingMode: "tax_inclusive",
        quantityScale: 2,
        unitPriceScale: 2,
        schemaSnapshot: {
          historicalTakeover: true,
          simpleTakeover: true,
          columns: ["itemCode", "itemName", "specification", "unit", "quantity", "unitPrice", "taxRate"]
        } as Prisma.InputJsonValue,
        ...totals
      }
    });

    await tx.contractBillRow.createMany({
      data: preparedRows.map(row => ({
        ...row,
        contractBillId: bill.id
      }))
    });
  }

  private async loadScope(tx: Tx, takeoverId: string): Promise<TakeoverScope> {
    const takeover = await tx.contractTakeover.findUnique({ where: { id: takeoverId } });
    if (!takeover) throw new NotFoundException("未找到该历史合同接管记录");
    const [contract, version] = await Promise.all([
      tx.contract.findUnique({ where: { id: takeover.contractId } }),
      tx.contractVersion.findUnique({ where: { id: takeover.contractVersionId } })
    ]);
    if (!contract || !version) throw new NotFoundException("历史合同关联版本不完整，请联系管理员");
    return { takeover, contract, version };
  }

  private async lockEditable(tx: Tx, takeoverId: string, actor: string): Promise<TakeoverScope> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.create", roles as never)) {
      throw new ForbiddenException("只有具备项目权限的合同经办人可以编辑历史合同接管草稿");
    }
    if (scope.takeover.createdByUserId !== actor) {
      throw new ForbiddenException("只有当前历史合同经办人可以编辑草稿");
    }
    if (!EDITABLE_TAKEOVER_STATUSES.has(scope.takeover.takeoverStatus)) {
      throw new ConflictException("当前历史合同接管状态已提交复核或已归档，不能继续修改");
    }
    return scope;
  }

  private async lockPendingFinanceForFinance(tx: Tx, takeoverId: string, actor: string): Promise<TakeoverScope> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.takeover.finance_facts.confirm", roles as never)) {
      throw new ForbiddenException("只有财务专员或财务主管可以核对历史合同期初金额");
    }
    if (scope.takeover.takeoverStatus !== "pending_finance") {
      throw new ConflictException("当前历史合同不在待财务核对状态，请刷新后核对");
    }
    return scope;
  }

  private async lockPendingReviewForDirector(tx: Tx, takeoverId: string, actor: string): Promise<TakeoverScope> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.archive.confirm", roles as never)) {
      throw new ForbiddenException("只有合同部主管可以复核历史合同接管");
    }
    if (scope.takeover.takeoverStatus !== "pending_review") {
      throw new ConflictException("当前历史合同不在待复核状态，请刷新后核对");
    }
    return scope;
  }

  private async assertCanRead(projectId: string, actor: string) {
    const roles = await this.visibility.effectiveRoleKeys(actor, projectId);
    if (!roles.some(role => (HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS as readonly string[]).includes(role))) {
      throw new ForbiddenException("当前账号无权查看该项目历史合同接管记录");
    }
  }

  private readForm(contract: Contract, version: ContractVersion, draft: Record<string, unknown>): SimpleContractForm {
    const invoiceByCode: Record<string, string> = {
      vat_special: "增值税专用发票",
      vat_general: "增值税普通发票",
      none: "无票"
    };
    return normalizeSimpleForm(draft[SIMPLE_FORM_KEY], normalizeSimpleForm({
      contractName: contract.name,
      contractNo: contract.code ?? "",
      contractTypeKey: toSimpleFormContractTypeKey(contract.contractTypeKey),
      partyA: { name: contract.companyEntityName ?? "" },
      partyB: { name: contract.counterparty },
      amountYuan: version.amountYuan ? Number(version.amountYuan) : Number(version.amountCents) / 100,
      invoiceType: version.invoiceType ? (invoiceByCode[version.invoiceType] ?? "") : "",
      taxRatePercent: version.defaultTaxRatePercent?.toString() ?? ""
    }));
  }

  private async defaultPartyA(tx: Tx, projectId: string, relationship: SimpleContractForm["contractRelationship"]) {
    if (relationship === "affiliate") {
      const assignments = await tx.projectAffiliateAssignment.findMany({
        where: { projectId, endedAt: null, effectiveFrom: { lte: new Date() } },
        take: 2
      });
      if (assignments.length === 1) {
        return { name: assignments[0].affiliateNameSnapshot, companyId: assignments[0].businessPartyId };
      }
      return { name: "" };
    }
    const participant = await tx.projectParticipatingCompany.findFirst({
      where: { projectId, endedAt: null, effectiveFrom: { lte: new Date() } },
      orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
    });
    if (participant) return { name: participant.companyNameSnapshot, companyId: participant.companyEntityId };
    const companies = await tx.companyEntity.findMany({ where: { isActive: true }, take: 2 });
    return companies.length === 1 ? { name: companies[0].name, companyId: companies[0].id } : { name: "" };
  }

  private async draftValues(tx: Tx, projectId: string, form: SimpleContractForm, persistedTypeKey: string) {
    const member = form.partyA.name && form.contractRelationship !== "affiliate"
      ? await tx.projectParticipatingCompany.findFirst({
          where: {
            projectId,
            endedAt: null,
            effectiveFrom: { lte: new Date() },
            companyNameSnapshot: form.partyA.name,
            ...(form.partyA.companyId ? { companyEntityId: form.partyA.companyId } : {})
          },
          orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
        })
      : null;
    const company = member
      ? await tx.companyEntity.findUnique({ where: { id: member.companyEntityId } })
      : (form.partyA.name && form.contractRelationship !== "affiliate"
          ? await tx.companyEntity.findFirst({ where: { isActive: true, name: form.partyA.name } })
          : null);
    const companyVersion = company?.isActive
      ? await tx.companyEntityVersion.findUnique({
          where: { companyEntityId_versionNo: { companyEntityId: company.id, versionNo: company.currentVersionNo } }
        })
      : null;
    const companySelection = companyVersion?.name === form.partyA.name
      ? {
          id: companyVersion.companyEntityId,
          versionId: companyVersion.id,
          versionNo: companyVersion.versionNo,
          name: companyVersion.name,
          unifiedSocialCreditCode: companyVersion.unifiedSocialCreditCode,
          registeredAddress: companyVersion.registeredAddress
        }
      : null;

    const rate = form.taxRatePercent;
    const cents = form.amountYuan == null ? 0 : Math.round(form.amountYuan * 100);
    return {
      contractValues: {
        name: form.contractName,
        contractTypeKey: persistedTypeKey,
        counterparty: form.partyB.name,
        companyEntityId: companySelection?.id ?? null,
        companyEntityName: form.partyA.name || null
      },
      versionValues: {
        numericProtocolVersion: 2,
        amountCents: BigInt(cents),
        amountYuan: form.amountYuan === null ? null : new Prisma.Decimal(cents).div(100),
        defaultTaxRatePercent: /^\d+(?:\.\d{1,4})?$/u.test(rate) && Number(rate) <= 100 ? new Prisma.Decimal(rate) : null,
        invoiceType: mapInvoiceType(form.invoiceType)
      },
      companySelection
    };
  }

  private mergeDraft(
    draft: Record<string, unknown>,
    form: SimpleContractForm,
    bill: NotionBillDocument,
    meta: SimpleTakeoverMetadata,
    companySelection: unknown
  ) {
    return {
      ...draft,
      historicalTakeover: true,
      [SIMPLE_FORM_KEY]: form,
      [NOTION_BILL_KEY]: bill,
      [SIMPLE_TAKEOVER_KEY]: meta,
      contractName: form.contractName,
      companyEntitySelection: companySelection,
      contractBasics: {
        ...recordValue(draft.contractBasics),
        businessType: form.contractTypeKey,
        relationship: form.contractRelationship === "affiliate"
          ? "outside"
          : form.contractRelationship === "upward"
            ? "upward"
            : "inside"
      }
    } as unknown as Prisma.InputJsonObject;
  }

  private async syncParties(tx: Tx, versionId: string, form: SimpleContractForm) {
    for (const [roleKey, party] of [["party_a", form.partyA], ["party_b", form.partyB]] as const) {
      const where = { contractVersionId: versionId, roleKey, displayOrder: 0 };
      const existing = await tx.contractPartySnapshot.findUnique({ where: { contractVersionId_roleKey_displayOrder: where } });
      if (!party.name && !existing) continue;
      const sameParty = existing && recordValue(existing.snapshot).name === party.name;
      const snapshot = {
        ...(sameParty ? recordValue(existing.snapshot) : {}),
        ...party,
        contactName: party.contactName ?? "",
        contactPhone: party.contactPhone ?? "",
        bankName: party.bankName ?? "",
        bankAccountName: party.bankAccountName ?? "",
        bankAccountNo: party.bankAccountNo ?? "",
        openingBank: party.bankName ?? "",
        bankAccount: party.bankAccountNo ?? ""
      } as Prisma.InputJsonObject;
      await tx.contractPartySnapshot.upsert({
        where: { contractVersionId_roleKey_displayOrder: where },
        create: { ...where, snapshot },
        update: { snapshot, ...(sameParty ? {} : { businessPartyVersionId: null }) }
      });
    }
  }

  private async assertAvailableCode(tx: Tx, code: string, contractId?: string) {
    const existing = await tx.contract.findFirst({
      where: { code, ...(contractId ? { id: { not: contractId } } : {}) },
      select: { id: true }
    });
    if (existing) throw duplicateNumber();
    await assertFormalContractCodeNotTombstoned(tx, code);
  }

  private async nextFormalCode(tx: Tx) {
    const prefix = `HT-${chinaDateOnly(new Date()).slice(0, 4)}-`;
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${prefix})::bigint)`);
    const [used, reserved] = await Promise.all([
      tx.contract.findMany({ where: { code: { startsWith: prefix } }, select: { code: true } }),
      tx.contractNumberTombstone.findMany({ where: { formalCode: { startsWith: prefix } }, select: { formalCode: true } })
    ]);
    const numbers = [...used.map(item => item.code), ...reserved.map(item => item.formalCode)];
    const max = numbers.reduce((largest, code) => {
      const suffix = code?.slice(prefix.length) ?? "";
      const num = /^\d{3,9}$/u.test(suffix) ? Number(suffix) : 0;
      return Math.max(largest, num);
    }, 0);
    return `${prefix}${String(max + 1).padStart(3, "0")}`;
  }

  private async loadFinanceReviewers(tx: Tx, projectId: string) {
    const positions = await tx.position.findMany({
      where: { key: { in: ["finance_staff", "finance_director"] } },
      select: { id: true }
    });
    if (!positions.length) return [];
    const assignments = await tx.userPosition.findMany({
      where: {
        positionId: { in: positions.map(p => p.id) },
        OR: [{ projectId: null }, { projectId }]
      },
      select: { userId: true }
    });
    if (!assignments.length) return [];
    return tx.user.findMany({
      where: { id: { in: Array.from(new Set(assignments.map(a => a.userId))) }, isActive: true },
      select: { id: true, name: true, phone: true }
    });
  }

  private async loadContractDirectors(tx: Tx) {
    const position = await tx.position.findUnique({ where: { key: "contract_director" }, select: { id: true } });
    if (!position) return [];
    const assignments = await tx.userPosition.findMany({
      where: { positionId: position.id, projectId: null },
      select: { userId: true }
    });
    if (!assignments.length) return [];
    return tx.user.findMany({
      where: { id: { in: Array.from(new Set(assignments.map(a => a.userId))) }, isActive: true },
      select: { id: true, name: true, phone: true }
    });
  }

  private async notifyRecipientsBestEffort(
    takeoverId: string,
    recipients: Array<{ id: string; name: string; phone: string | null }>,
    businessLabel: string,
    nodeName: string
  ) {
    if (!this.sms?.available()) return;
    for (const recipient of recipients) {
      if (!recipient.phone?.trim()) continue;
      try {
        await this.sms.send(recipient.phone.trim(), businessLabel, nodeName);
      } catch (error) {
        this.logger.warn(`历史合同接管 ${takeoverId} 推送短信给${nodeName} ${recipient.id} 失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async snapshot(tx: Tx, { takeover, contract, version }: TakeoverScope, actor: string) {
    const draft = recordValue(version.draftData);
    const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
    const form = this.readForm(contract, version, draft);
    const notionBill = normalizeNotionBill(draft[NOTION_BILL_KEY], form.taxRatePercent);
    const [files, project, roles, financeConfirmer] = await Promise.all([
      meta.signedScanIds.length
        ? tx.fileObject.findMany({
            where: { id: { in: meta.signedScanIds } },
            select: { id: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true }
          })
        : Promise.resolve([]),
      tx.project.findUnique({ where: { id: takeover.projectId }, select: { id: true, name: true } }),
      this.visibility.effectiveRoleKeys(actor, takeover.projectId),
      takeover.historicalBalanceConfirmedByUserId
        ? tx.user.findUnique({
            where: { id: takeover.historicalBalanceConfirmedByUserId },
            select: { name: true }
          })
        : Promise.resolve(null)
    ]);

    const fileById = new Map(files.map(file => [file.id, file]));
    const signedScans: SimpleTakeoverFileRef[] = meta.signedScanIds.flatMap(id => {
      const file = fileById.get(id);
      return file
        ? [{ id: file.id, originalName: file.originalName, mimeType: file.mimeType, sizeBytes: file.sizeBytes, createdAt: file.createdAt.toISOString() }]
        : [];
    });

    const editable = EDITABLE_TAKEOVER_STATUSES.has(takeover.takeoverStatus) &&
      takeover.createdByUserId === actor &&
      canPerform("contract.create", roles as never);
    const canFinanceReview = takeover.takeoverStatus === "pending_finance" &&
      canPerform("contract.takeover.finance_facts.confirm", roles as never);
    const canReview = takeover.takeoverStatus === "pending_review" &&
      canPerform("contract.archive.confirm", roles as never);

    const missingCore = [
      [form.contractName, "请填写合同名称"],
      [takeover.projectId, "请选择所属项目"],
      [form.partyA.name, "请填写甲方单位名称"],
      [form.partyB.name, "请填写乙方单位名称"],
      [Math.round((form.amountYuan ?? 0) * 100) > 0, "请填写大于零的合同金额"]
    ].filter(([ok]) => !ok).map(([, msg]) => String(msg));

    const hasSignedScans = signedScans.length >= 1;
    const missingForReview = [
      ...missingCore,
      ...(!hasSignedScans ? ["请上传至少一份已签合同扫描件"] : [])
    ];

    return {
      takeover: {
        id: takeover.id,
        projectId: takeover.projectId,
        projectName: project?.name ?? "",
        contractId: contract.id,
        contractVersionId: version.id,
        takeoverStatus: toSimpleTakeoverStatus(takeover.takeoverStatus),
        reviewComment: takeover.reviewComment,
        historicalSettledYuan: meta.historicalSettledYuan,
        historicalPaidYuan: meta.historicalPaidYuan,
        financeConfirmedByName: financeConfirmer?.name ?? null,
        financeConfirmedAt: takeover.historicalBalanceConfirmedAt?.toISOString() ?? null,
        historicalInitialSettlementId: takeover.historicalInitialSettlementId,
        submittedAt: takeover.submittedAt?.toISOString() ?? null,
        confirmedAt: takeover.confirmedAt?.toISOString() ?? null,
        createdAt: takeover.createdAt.toISOString(),
        updatedAt: takeover.updatedAt.toISOString()
      },
      contract: {
        id: contract.id,
        code: contract.code,
        temporaryCode: contract.temporaryCode,
        name: contract.name,
        contractTypeKey: contract.contractTypeKey,
        counterparty: contract.counterparty,
        companyEntityName: contract.companyEntityName,
        source: contract.source
      },
      version: {
        id: version.id,
        versionNo: version.versionNo,
        status: version.status,
        draftRevision: version.draftRevision,
        amountCents: version.amountCents.toString(),
        amountYuan: version.amountYuan?.toString() ?? null,
        effectiveAt: version.effectiveAt?.toISOString() ?? null,
        taxFactsFrozenAt: version.taxFactsFrozenAt?.toISOString() ?? null
      },
      form,
      notionBill,
      signedScans,
      canEdit: editable,
      canFinanceReview,
      canReview,
      readiness: {
        canSaveDraft: editable && Boolean(form.contractName.trim()),
        hasCoreFields: missingCore.length === 0,
        hasSignedScans,
        canSubmitReview: editable && missingForReview.length === 0,
        missingForReview
      }
    };
  }
}

export type SimpleContractTakeoverSnapshot = Awaited<ReturnType<ContractSimpleTakeoverService["get"]>>;
