import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma, type Contract, type ContractVersion } from "@prisma/client";
import {
  chinaDateOnly, hasBillPrice, isSafeNotionBillAmount, notionBillTaxRates,
  readBillTaxRate, readNotionBillNumber, validateNotionBillInput
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ContractReadService } from "../contract/contract-read.service";
import { lockContractDraftMutationBoundary } from "../contract/contract-draft-lifecycle";
import { normalizePaymentAgreementText } from "../contract/contract-payment-agreement";
import { assertFormalContractCodeNotTombstoned } from "../contract-workbench/contract-formal-code-tombstone";
import { PrismaService } from "../database/prisma.service";
import { convertOfficeAttachmentToPdf } from "../contract-document/libreoffice-converter";
import {
  CONTRACT_COUNTERPARTY_SCAN_LIMIT, CONTRACT_COUNTERPARTY_SCAN_SLOT, CONTRACT_SIMPLE_QUALIFICATION_SLOT,
  isContractCounterpartyScan, isContractQualificationAttachment
} from "../file/contract-rich-body-file";
import { FileService } from "../file/file.service";
import {
  mapOfficePreviewConversionError,
  replaceExtWithPdf,
  resolveOfficePreviewExtension
} from "../file/office-preview-pdf";
import {
  readUploadedFileHeader,
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { projectOperatingConstraintMessage } from "../project/project-operating-constraint";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { readRichBodyDocument, recordValue, RICH_BODY_KEY } from "./contract-html-document.types";
import {
  canEditSimpleWorkbench, hasSimpleWorkbenchRole, isSimpleWorkbenchEditable, readSimpleWorkbenchData,
  readSimpleWorkbenchFiles, readSimpleWorkbenchForm, simpleWorkbenchScanIds
} from "./contract-simple-workbench-read";
import {
  readOriginalContractEffectiveAmount,
  readSimpleOriginalContractLink,
  type OriginalContractEffectiveSummary
} from "../contract/contract-supplement-convergence";
import {
  computeSimpleSourceSha256, isSimpleContractChangeDirection, normalizeNotionBill, normalizeSimpleForm,
  NOTION_BILL_KEY, QUALIFICATION_FILES_KEY, resolveSimpleChangeDeltaYuan, resolveSimpleChangeDirection,
  SIMPLE_FORM_KEY, SIMPLE_SCAN_FILES_KEY, simpleFileIds, simpleText, type NotionBillDocument, type SimpleContractForm
} from "./contract-simple-workbench.types";

type Tx = Prisma.TransactionClient;
type Scope = { contract: Contract; version: ContractVersion };
const CONTRACT_SIMPLE_QUALIFICATION_LIMIT = 20;

function duplicateNumber() {
  return new BadRequestException("该合同编号已被使用，请更换后重试");
}

function codeCollision(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" &&
    (error.meta?.target === "Contract_code_key" || Array.isArray(error.meta?.target) && error.meta.target.includes("code"));
}

function parseFormInput(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new BadRequestException("请输入合同草稿资料");
  const body = recordValue(input);
  if (body.form !== undefined && (!body.form || typeof body.form !== "object" || Array.isArray(body.form))) {
    throw new BadRequestException("合同表单格式不正确");
  }
  return {
    body, rawForm: { ...body, ...recordValue(body.form) }
  };
}

function persistContractTypeKey(formTypeKey: SimpleContractForm["contractTypeKey"]) {
  return formTypeKey;
}

function assertSimpleRelationshipAndType(
  form: SimpleContractForm,
  options: { hasOriginalContract: boolean; isDerivedVersion: boolean }
) {
  if (form.contractRelationship !== "in_ledger") {
    throw new BadRequestException("极简新签工作台当前仅支持表内我方签约合同，挂靠或对上合同请使用专用入口");
  }
  if (form.contractTypeKey === "change_supplement" && !options.hasOriginalContract && !options.isDerivedVersion) {
    throw new BadRequestException("变更补充协议必须关联有效原合同，请先从原合同发起补充协议");
  }
}

function assertValidSimpleRawInput(rawForm: Record<string, unknown>, rawBill: unknown) {
  if (Object.hasOwn(rawForm, "changeDirection") && rawForm.changeDirection !== undefined && rawForm.changeDirection !== null && rawForm.changeDirection !== "") {
    if (!isSimpleContractChangeDirection(rawForm.changeDirection)) {
      throw new BadRequestException("请选择有效的变更方向（增项、减项或金额不变）");
    }
  }
  if (Object.hasOwn(rawForm, "taxRatePercent")) {
    const rawRate = simpleText(rawForm.taxRatePercent);
    if (rawRate && readBillTaxRate(rawRate) === undefined) {
      throw new BadRequestException("合同税率必须在 0% 到 100% 之间");
    }
  }
  if (Object.hasOwn(rawForm, "amountNature") && rawForm.amountNature !== undefined && rawForm.amountNature !== null && rawForm.amountNature !== "") {
    if (rawForm.amountNature !== "fixed" && rawForm.amountNature !== "uncapped") {
      throw new BadRequestException("请选择有效的金额性质（固定总价或无固定总价）");
    }
  }
  if (Object.hasOwn(rawForm, "advanceLimitYuan") && rawForm.advanceLimitYuan !== null && rawForm.advanceLimitYuan !== "") {
    const parsed = readNotionBillNumber(rawForm.advanceLimitYuan);
    if (parsed === undefined || parsed < 0) {
      throw new BadRequestException("预付款固定上限必须为大于零的数字");
    }
    if (!isSafeNotionBillAmount(parsed)) {
      throw new BadRequestException("预付款固定上限超出系统允许的安全上限，请核对后重试");
    }
  }
  if (Object.hasOwn(rawForm, "amountYuan") && rawForm.amountYuan !== null && rawForm.amountYuan !== "") {
    const parsed = readNotionBillNumber(rawForm.amountYuan);
    if (parsed !== undefined) {
      if (parsed < 0) throw new BadRequestException("合同金额不能为负数");
      if (!isSafeNotionBillAmount(parsed)) {
        throw new BadRequestException("合同金额超出系统允许的安全上限，请核对后重试");
      }
    }
  }
  const billError = validateNotionBillInput(rawBill);
  if (billError) throw new BadRequestException(billError);
}


function syncBillTerms(form: SimpleContractForm, bill: NotionBillDocument) {
  if (form.amountNature === "uncapped" && form.contractTypeKey !== "change_supplement") {
    form.amountYuan = null;
  } else if (bill.rows.some(hasBillPrice)) {
    const amount = bill.totalAmountInclTaxYuan;
    if (!(form.contractTypeKey === "change_supplement" && form.changeDirection === "unchanged")) {
      form.amountYuan = isSafeNotionBillAmount(amount) ? amount : null;
    }
  }
  const rates = notionBillTaxRates(bill);
  if (rates.length === 1) form.taxRatePercent = String(rates[0]);
}

function isSimpleFormAmountSatisfied(form: SimpleContractForm) {
  if (form.contractTypeKey === "change_supplement" && resolveSimpleChangeDirection(form) === "unchanged") {
    return true;
  }
  if (form.contractTypeKey !== "change_supplement" && form.amountNature === "uncapped") {
    return true;
  }
  return Math.round((form.amountYuan ?? 0) * 100) > 0;
}

function assertValidSupplementChangeInput(
  form: SimpleContractForm,
  rawForm: Record<string, unknown>,
  originalEffective: OriginalContractEffectiveSummary | null
) {
  if (form.contractTypeKey !== "change_supplement") return;
  const direction = resolveSimpleChangeDirection(form) ?? "unchanged";
  if (direction === "unchanged") {
    if (Object.hasOwn(rawForm, "amountNature") && rawForm.amountNature !== undefined && rawForm.amountNature !== null && rawForm.amountNature !== "") {
    if (rawForm.amountNature !== "fixed" && rawForm.amountNature !== "uncapped") {
      throw new BadRequestException("请选择有效的金额性质（固定总价或无固定总价）");
    }
  }
  if (Object.hasOwn(rawForm, "advanceLimitYuan") && rawForm.advanceLimitYuan !== null && rawForm.advanceLimitYuan !== "") {
    const parsed = readNotionBillNumber(rawForm.advanceLimitYuan);
    if (parsed === undefined || parsed < 0) {
      throw new BadRequestException("预付款固定上限必须为大于零的数字");
    }
    if (!isSafeNotionBillAmount(parsed)) {
      throw new BadRequestException("预付款固定上限超出系统允许的安全上限，请核对后重试");
    }
  }
  if (Object.hasOwn(rawForm, "amountYuan") && rawForm.amountYuan !== null && rawForm.amountYuan !== "") {
      const parsed = readNotionBillNumber(rawForm.amountYuan);
      if (parsed !== undefined && Math.round(parsed * 100) > 0) {
        throw new BadRequestException("选择「金额不变」时，本次变更金额必须为 0");
      }
    }
    return;
  }
  if (form.amountYuan !== null && Math.round(form.amountYuan * 100) <= 0) {
    throw new BadRequestException("增项或减项补充协议的变更金额必须大于零，如不调整金额请选择「金额不变」");
  }
  if (direction === "decrease" && form.amountYuan !== null && Math.round(form.amountYuan * 100) > 0) {
    if (originalEffective && !originalEffective.isUnlimited && originalEffective.currentEffectiveAmountYuan !== null) {
      const currentEffective = new Prisma.Decimal(originalEffective.currentEffectiveAmountYuan);
      const decrease = new Prisma.Decimal(form.amountYuan).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      if (currentEffective.minus(decrease).lt(0)) {
        throw new BadRequestException(
          `减项金额不能超过原合同当前有效金额（¥${currentEffective.toFixed(2)}元），请核对后重试`
        );
      }
    }
  }
}

function hasValidCompanySelection(value: unknown) {
  const selection = recordValue(value);
  return Boolean(simpleText(selection.id) && simpleText(selection.versionId) && simpleText(selection.name));
}

function workbenchReadiness(
  projectId: string,
  editable: boolean,
  data: Awaited<ReturnType<typeof readSimpleWorkbenchData>>,
  companySelection?: unknown
) {
  const { form, richBody, counterpartyScans } = data;
  const requiresCompanySelection = (form.contractRelationship ?? "in_ledger") === "in_ledger";
  const companySelectionValid = !requiresCompanySelection || hasValidCompanySelection(companySelection);
  const missingCore = [
    [form.contractName, "请填写合同名称"], [projectId, "请选择所属项目"],
    [form.partyA.name, "请填写甲方名称"],
    ...(form.partyA.name && !companySelectionValid ? [[false, "甲方单位未命中本项目有效参与公司，请重新选择"]] : []),
    [form.partyB.name, "请填写乙方名称"],
    [
      isSimpleFormAmountSatisfied(form),
      form.contractTypeKey === "change_supplement" ? "请填写大于零的变更金额，或选择「金额不变」" : "请填写大于零的合同金额"
    ]
  ].filter(([present]) => !present).map(([, message]) => String(message));
  const hasCoreFields = missingCore.length === 0;
  const hasRichBody = Boolean(richBody?.html.trim());
  const hasCounterpartyScan = counterpartyScans.length > 0;
  return {
    canSaveDraft: editable && Boolean(form.contractName.trim()), hasCoreFields, hasRichBody, hasCounterpartyScan,
    companySelectionValid,
    canSubmitApproval: editable && hasCoreFields && hasRichBody,
    missingForApproval: [...missingCore, ...(!hasRichBody ? ["请保存合同正文"] : [])]
  };
}

@Injectable()
export class ContractSimpleWorkbenchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly contractRead: ContractReadService,
    private readonly files: FileService,
    private readonly audit: AuditService,
    private readonly freeze: OperationalWriteFreezeService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async create(actor: string, input: unknown) {
    const { body, rawForm } = parseFormInput(input);
    const projectId = simpleText(body.projectId);
    const originalContractId = simpleText(body.originalContractId);
    if (!projectId || !simpleText(rawForm.contractName)) throw new BadRequestException("请选择项目并填写合同名称");
    const requestedCode = simpleText(rawForm.contractNo);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async tx => {
          if (!await hasSimpleWorkbenchRole(tx, this.visibility, actor, projectId)) {
            throw new ForbiddenException("当前账号无权在此项目新建合同");
          }
          const project = await tx.project.findUnique({ where: { id: projectId }, select: { isActive: true, contractingMode: true } });
          if (!project?.isActive) throw new BadRequestException("项目不存在或已停用，不能新建合同草稿");
          const original = originalContractId ? await this.loadOriginal(tx, projectId, originalContractId, actor) : null;
          assertValidSimpleRawInput(rawForm, body.notionBill);
          const form = normalizeSimpleForm({
            ...rawForm, contractNo: requestedCode || await this.nextNumber(tx),
            contractTypeKey: rawForm.contractTypeKey ?? (original ? "change_supplement" : undefined)
          }, original?.form);
          form.contractRelationship ??= "in_ledger";
          if (
            project.contractingMode === "self_operated" &&
            (form.contractRelationship === "affiliate" || form.contractRelationship === "upward")
          ) {
            throw new BadRequestException("自营总包项目无外部施工企业，不支持表外或对上合同");
          }
          assertSimpleRelationshipAndType(form, { hasOriginalContract: Boolean(original), isDerivedVersion: false });
          if (!original && rawForm.partyA === undefined) form.partyA = await this.defaultPartyA(tx, projectId, form.contractRelationship);
          const notionBill = normalizeNotionBill(body.notionBill, form.taxRatePercent);
          syncBillTerms(form, notionBill);
          const originalEffective = original ? original.effectiveSummary : null;
          assertValidSupplementChangeInput(form, rawForm, originalEffective);
          if (form.contractTypeKey === "change_supplement") {
            form.changeAmountDeltaYuan = resolveSimpleChangeDeltaYuan(form);
          }
          await this.assertAvailableCode(tx, form.contractNo);
          const { contractValues, versionValues, companySelection, dbContractTypeKey, resolvedTaxRate } =
            await this.draftValues(tx, projectId, form, notionBill, actor);
          const contract = await tx.contract.create({ data: { ...contractValues, projectId, ownerUserId: actor } });
          const version = await tx.contractVersion.create({
            data: {
              ...versionValues, contractId: contract.id, versionNo: 1, changeType: "original", status: "draft",
              draftRevision: 1, templateSnapshot: {}, clauseSnapshot: [],
              draftData: this.mergeDraft({}, form, notionBill, {
                [QUALIFICATION_FILES_KEY]: [], [SIMPLE_SCAN_FILES_KEY]: [],
                ...(original ? { simpleOriginalContract: { id: originalContractId, versionId: original.versionId,
                  name: original.form.contractName, code: original.form.contractNo } } : {})
              }, companySelection)
            }
          });
          await this.syncParties(tx, version.id, form);
          await this.syncPaymentTerms(tx, contract.id, version.id, form.paymentTermsText);
          await this.syncContractBill(tx, version.id, notionBill, resolvedTaxRate);
          await this.audit.record(tx, {
            actorUserId: actor, action: "contract.draft.create", businessType: "contract", businessId: contract.id,
            metadata: { projectId, contractVersionId: version.id, contractTypeKey: dbContractTypeKey, entry: "simple" }
          });
          return this.snapshot(tx, { contract, version }, true, originalEffective);
        });
      } catch (error) {
        const constraint = projectOperatingConstraintMessage(error);
        if (constraint) throw new BadRequestException(constraint);
        if (!codeCollision(error)) throw error;
        if (requestedCode || attempt === 2) throw duplicateNumber();
      }
    }
    throw duplicateNumber();
  }

  async get(id: string, actor: string) {
    return this.prisma.$transaction(async tx => {
      await this.contractRead.assertCanReadVersionFile(tx, id, actor);
      const scope = await this.scope(tx, id);
      return this.snapshot(tx, scope, await canEditSimpleWorkbench(tx, this.visibility, scope.contract, scope.version, actor));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async save(id: string, actor: string, input: unknown) {
    const { body, rawForm } = parseFormInput(input);
    try {
      return await this.prisma.$transaction(async tx => {
        const { contract, version } = await this.lockEditable(tx, id, actor);
        const current = await readSimpleWorkbenchForm(tx, contract, version);
        assertValidSimpleRawInput(rawForm, body.notionBill);
        const form = normalizeSimpleForm(rawForm, current);
        if (!form.contractName) throw new BadRequestException("请填写合同名称");
        form.contractNo ||= current.contractNo || await this.nextNumber(tx);
        form.contractRelationship ??= "in_ledger";
        const derived = version.changeType !== "original";
        const draft = recordValue(version.draftData);
        const originalLink = readSimpleOriginalContractLink(draft);
        const hasOriginalContract = Boolean(originalLink?.id);
        const requestedProjectId = simpleText(body.projectId);
        const isSwitchingProject = Boolean(
          requestedProjectId && requestedProjectId !== contract.projectId
        );
        if (isSwitchingProject) {
          if (
            version.versionNo !== 1 ||
            derived ||
            hasOriginalContract ||
            form.contractTypeKey === "change_supplement"
          ) {
            throw new BadRequestException("变更补充协议或后续修订版本不可修改所属项目");
          }
          if (!(await hasSimpleWorkbenchRole(tx, this.visibility, actor, requestedProjectId))) {
            throw new ForbiddenException("当前账号无权在目标项目编辑或迁入合同草稿");
          }
          const targetProject = await tx.project.findUnique({
            where: { id: requestedProjectId },
            select: { isActive: true, contractingMode: true }
          });
          if (!targetProject?.isActive) {
            throw new BadRequestException("目标项目不存在或已停用，不能切换所属项目");
          }
          if (
            targetProject.contractingMode === "self_operated" &&
            (form.contractRelationship === "affiliate" || form.contractRelationship === "upward")
          ) {
            throw new BadRequestException("自营总包项目无外部施工企业，不支持表外或对上合同");
          }
        }
        const effectiveProjectId = isSwitchingProject ? requestedProjectId : contract.projectId;
        if (form.contractRelationship === "affiliate" || form.contractRelationship === "upward") {
          const project =
            typeof tx.project?.findUnique === "function"
              ? await tx.project.findUnique({ where: { id: effectiveProjectId }, select: { contractingMode: true } })
              : null;
          if (project?.contractingMode === "self_operated") {
            throw new BadRequestException("自营总包项目无外部施工企业，不支持表外或对上合同");
          }
        }
        assertSimpleRelationshipAndType(form, { hasOriginalContract, isDerivedVersion: derived });
        if (!derived && form.contractNo !== contract.code) await this.assertAvailableCode(tx, form.contractNo, contract.id);
        const notionBill = body.notionBill === undefined
          ? normalizeNotionBill(draft[NOTION_BILL_KEY], current.taxRatePercent)
          : normalizeNotionBill(body.notionBill, form.taxRatePercent);
        if (body.notionBill !== undefined) syncBillTerms(form, notionBill);
        const originalEffective = originalLink
          ? await readOriginalContractEffectiveAmount(tx, originalLink.id, effectiveProjectId)
          : null;
        assertValidSupplementChangeInput(form, rawForm, originalEffective);
        if (form.contractTypeKey === "change_supplement") {
          form.changeAmountDeltaYuan = resolveSimpleChangeDeltaYuan(form);
        }
        const { contractValues, versionValues, companySelection, resolvedTaxRate } =
          await this.draftValues(tx, effectiveProjectId, form, notionBill, actor);
        if (isSwitchingProject && form.contractRelationship === "in_ledger" && !companySelection) {
          form.partyA = { ...form.partyA, companyId: null };
        }
        // 严格顺序：先更新 Contract.projectId，再更新 ContractVersion 并重置/校验参与公司快照
        const updatedContract = derived
          ? contract
          : await tx.contract.update({
              where: { id: contract.id },
              data: {
                ...contractValues,
                ...(isSwitchingProject ? { projectId: effectiveProjectId } : {})
              }
            });
        const updatedVersion = await tx.contractVersion.update({
          where: { id }, data: {
            ...versionValues,
            ...(isSwitchingProject
              ? {
                  companyEntityIdSnapshot: companySelection?.id ?? null,
                  companyEntityVersionId: companySelection?.versionId ?? null,
                  companyEntityNameSnapshot: companySelection?.name ?? null,
                  companyEntityCreditCodeSnapshot: companySelection?.unifiedSocialCreditCode ?? null,
                  companyEntityRegisteredAddressSnapshot: companySelection?.registeredAddress ?? null,
                  affiliateAssignmentId: null,
                  affiliateBusinessPartyVersionId: null,
                  affiliateNameSnapshot: null,
                  affiliateCreditCodeSnapshot: null
                }
              : {}),
            status: "draft", draftRevision: { increment: 1 },
            draftData: this.mergeDraft(draft, form, notionBill, {}, companySelection)
          }
        });
        await this.syncParties(tx, id, form);
        await this.syncPaymentTerms(tx, contract.id, id, form.paymentTermsText);
        if (body.notionBill !== undefined || notionBill.rows.length > 0) {
          await this.syncContractBill(tx, id, notionBill, resolvedTaxRate);
        }
        await this.auditChange(
          tx,
          actor,
          id,
          "contract.simple.save",
          undefined,
          isSwitchingProject
            ? { previousProjectId: contract.projectId, projectId: effectiveProjectId }
            : undefined
        );
        return this.snapshot(tx, { contract: updatedContract, version: updatedVersion }, true, originalEffective);
      });
    } catch (error) {
      const constraint = projectOperatingConstraintMessage(error);
      if (constraint) throw new BadRequestException(constraint);
      if (codeCollision(error)) throw duplicateNumber();
      throw error;
    }
  }

  async upload(id: string, actor: string, purpose: unknown, upload: DiskOrMemoryUploadedFile | undefined) {
    if (purpose !== "qualification" && purpose !== "counterparty_scan") throw new BadRequestException("请选择合同附件用途");
    const invalidAttachmentMessage = purpose === "qualification"
      ? "请选择有效的 PDF、Excel（.xls / .xlsx）、JPG、PNG 或 WebP 附件"
      : "请选择有效的 PDF、JPG、PNG 或 WebP 附件";
    if (!upload || upload.size <= 0 || (upload.buffer !== undefined && upload.size !== upload.buffer.length)) {
      throw new BadRequestException(invalidAttachmentMessage);
    }
    const header = await readUploadedFileHeader(upload, 512);
    const validUpload = purpose === "qualification"
      ? isContractQualificationAttachment(upload.originalname, upload.mimetype, header)
      : isContractCounterpartyScan(upload.mimetype, header);
    if (!validUpload) {
      throw new BadRequestException(invalidAttachmentMessage);
    }
    this.freeze.assertCanWrite("files");
    await this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, id, actor);
      const draft = recordValue(scope.version.draftData);
      const key = purpose === "qualification" ? QUALIFICATION_FILES_KEY : SIMPLE_SCAN_FILES_KEY;
      const ids = purpose === "qualification" ? simpleFileIds(draft[key]) : await simpleWorkbenchScanIds(tx, id, draft);
      if (purpose === "qualification" && ids.length >= CONTRACT_SIMPLE_QUALIFICATION_LIMIT) {
        throw new BadRequestException("资质与参考附件最多可上传二十份");
      }
      if (purpose === "counterparty_scan" && ids.length >= CONTRACT_COUNTERPARTY_SCAN_LIMIT) {
        throw new BadRequestException("乙方盖章回传件最多可上传二十份");
      }
    });
    const file = await uploadMultipartPrivateFile(this.files, upload, {
      uploadedByUserId: actor,
      ...(purpose === "qualification" ? { contractQualificationVersionId: id } : { contractCounterpartyScanVersionId: id })
    });
    type WorkbenchFileItem = Awaited<ReturnType<typeof readSimpleWorkbenchFiles>>["qualificationFiles"][number];
    let response: {
      file: WorkbenchFileItem;
      qualificationFiles: WorkbenchFileItem[];
      counterpartyScans: WorkbenchFileItem[];
      readiness: ReturnType<typeof workbenchReadiness>;
      invalidatedPdfId: string | null;
    };
    try {
      response = await this.prisma.$transaction(async tx => {
        const scope = await this.lockEditable(tx, id, actor);
        const draft = recordValue(scope.version.draftData);
        const key = purpose === "qualification" ? QUALIFICATION_FILES_KEY : SIMPLE_SCAN_FILES_KEY;
        const ids = purpose === "qualification" ? simpleFileIds(draft[key]) : await simpleWorkbenchScanIds(tx, id, draft);
        if (purpose === "qualification" && ids.length >= CONTRACT_SIMPLE_QUALIFICATION_LIMIT) {
          throw new BadRequestException("资质与参考附件最多可上传二十份");
        }
        if (purpose === "counterparty_scan" && ids.length >= CONTRACT_COUNTERPARTY_SCAN_LIMIT) {
          throw new BadRequestException("乙方盖章回传件最多可上传二十份");
        }
        const slotKey = purpose === "qualification" ? CONTRACT_SIMPLE_QUALIFICATION_SLOT : CONTRACT_COUNTERPARTY_SCAN_SLOT;
        const last = await tx.contractDraftAttachment.findFirst({
          where: { contractVersionId: id, slotKey }, orderBy: { displayOrder: "desc" }, select: { displayOrder: true }
        });
        await tx.contractDraftAttachment.create({
          data: { contractVersionId: id, slotKey, fileId: file.id, displayOrder: (last?.displayOrder ?? -1) + 1, createdByUserId: actor }
        });
        const nextDraft: Record<string, unknown> = { ...draft, [key]: [...ids, file.id] };
        const invalidatedPdfId = purpose === "qualification" ? this.invalidateCachedRichPdf(nextDraft) : null;
        const result = await this.updateFiles(tx, scope, nextDraft, actor, "upload", file.id);
        return {
          file: [...result.qualificationFiles, ...result.counterpartyScans].find(item => item.id === file.id)!,
          ...result,
          invalidatedPdfId
        };
      });
    } catch (error) {
      await this.files.discardUnlinkedGeneratedFiles([file.id], actor);
      throw error;
    }
    if (response.invalidatedPdfId) await this.discardStaleRichPdf(response.invalidatedPdfId);
    return {
      file: response.file,
      qualificationFiles: response.qualificationFiles,
      counterpartyScans: response.counterpartyScans,
      readiness: response.readiness
    };
  }

  async removeFile(id: string, actor: string, fileId: string) {
    const { invalidatedPdfId, ...result } = await this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, id, actor);
      const draft = recordValue(scope.version.draftData);
      const qualificationIds = simpleFileIds(draft[QUALIFICATION_FILES_KEY]);
      const scanIds = await simpleWorkbenchScanIds(tx, id, draft);
      if (!qualificationIds.includes(fileId) && !scanIds.includes(fileId)) throw new NotFoundException("未找到当前版本的合同附件");
      const removingQualification = qualificationIds.includes(fileId);
      // Keep submitted objects indexed by the existing draft attachment registry for historical rounds.
      if (!scope.version.firstSubmittedAt) await tx.contractDraftAttachment.deleteMany({
        where: { contractVersionId: id, fileId, slotKey: { in: [CONTRACT_SIMPLE_QUALIFICATION_SLOT, CONTRACT_COUNTERPARTY_SCAN_SLOT] } }
      });
      const nextDraft: Record<string, unknown> = {
        ...draft, [QUALIFICATION_FILES_KEY]: qualificationIds.filter(value => value !== fileId),
        [SIMPLE_SCAN_FILES_KEY]: scanIds.filter(value => value !== fileId)
      };
      const stalePdfId = removingQualification ? this.invalidateCachedRichPdf(nextDraft) : null;
      const updated = await this.updateFiles(tx, scope, nextDraft, actor, "remove", fileId);
      return { ...updated, invalidatedPdfId: stalePdfId };
    });
    if (invalidatedPdfId) await this.discardStaleRichPdf(invalidatedPdfId);
    return result;
  }

  async readFile(id: string, actor: string, fileId: string, options: { preview?: boolean } = {}) {
    const result = await this.prisma.$transaction(async tx => {
      await this.contractRead.assertCanReadVersionFile(tx, id, actor);
      const { version } = await this.scope(tx, id);
      const { qualificationFiles, counterpartyScans } = await readSimpleWorkbenchFiles(tx, id, version.draftData);
      const reference = [...qualificationFiles, ...counterpartyScans].find(file => file.id === fileId);
      if (!reference) throw new NotFoundException("未找到当前版本的合同附件");
      const previewOfficeExtension = options.preview
        ? resolveOfficePreviewExtension({ mimeType: reference.mimeType })
        : null;
      const shouldDeferOfficePreview = Boolean(
        previewOfficeExtension && typeof this.files.getOfficePreviewPdfBuffer === "function"
      );
      const stored = shouldDeferOfficePreview ? null : await this.files.getFileBuffer(fileId, tx);
      const sizeBytes = stored ? (stored.file?.sizeBytes ?? stored.buffer.length) : reference.sizeBytes;
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract.simple.file.read",
        businessType: "contract_version",
        businessId: id,
        metadata: {
          fileId,
          originalName: reference.originalName,
          sizeBytes,
          ...(options.preview ? { accessMode: "preview" } : {})
        }
      });
      return {
        buffer: stored?.buffer ?? null,
        fileName: reference.originalName,
        mimeType: reference.mimeType,
        sizeBytes,
        previewOfficeExtension,
        shouldDeferOfficePreview
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    if (this.downloadAnomalyMonitor) {
      void this.downloadAnomalyMonitor
        .recordDownloadAndInspect({
          actorUserId: actor,
          fileCount: 1,
          totalBytes: result.sizeBytes,
          source: "file_download",
          targetLabel: result.fileName
        })
        .catch(() => undefined);
    }
    if (result.previewOfficeExtension) {
      let pdfBuffer: Buffer;
      try {
        pdfBuffer = result.shouldDeferOfficePreview
          ? await this.files.getOfficePreviewPdfBuffer(fileId)
          : await convertOfficeAttachmentToPdf(result.buffer!, result.previewOfficeExtension);
      } catch (error) {
        mapOfficePreviewConversionError(error);
      }
      return {
        buffer: pdfBuffer,
        fileName: replaceExtWithPdf(result.fileName),
        mimeType: "application/pdf"
      };
    }
    return { buffer: result.buffer!, fileName: result.fileName, mimeType: result.mimeType };
  }

  async assertCanImport(id: string, actor: string) {
    await this.prisma.$transaction(tx => this.lockEditable(tx, id, actor));
  }

  private invalidateCachedRichPdf(draft: Record<string, unknown>) {
    const richBody = readRichBodyDocument(draft);
    if (!richBody?.pdfFileId) return null;
    const previousPdfId = richBody.pdfFileId;
    draft[RICH_BODY_KEY] = { ...richBody, pdfFileId: null, pdfSha256: null, pdfFileName: null, pdfSizeBytes: null };
    return previousPdfId;
  }

  private async discardStaleRichPdf(fileId: string) {
    try {
      await this.files.discardUnlinkedContractRichBodyPdf(fileId);
    } catch {
      // Ignore best-effort cleanup failure for superseded cached PDF.
    }
  }

  private async updateFiles(tx: Tx, { contract, version }: Scope, draftData: Record<string, unknown>,
    actor: string, action: "upload" | "remove", fileId: string) {
    const updated = await tx.contractVersion.update({
      where: { id: version.id }, data: { draftData: draftData as Prisma.InputJsonObject, draftRevision: { increment: 1 } }
    });
    await this.auditChange(tx, actor, version.id, `contract.simple.file.${action}`, fileId);
    const { qualificationFiles, counterpartyScans, readiness } = await this.snapshot(tx, { contract, version: updated }, true);
    return { qualificationFiles, counterpartyScans, readiness };
  }

  private async scope(tx: Tx, id: string): Promise<Scope> {
    const version = await tx.contractVersion.findUnique({ where: { id } });
    const contract = version && await tx.contract.findUnique({ where: { id: version.contractId } });
    if (!version || !contract || version.status === "deleting") throw new NotFoundException("未找到合同版本，请刷新后重试");
    return { contract, version };
  }

  private async lockEditable(tx: Tx, id: string, actor: string): Promise<Scope> {
    const located = await this.scope(tx, id);
    if (!await canEditSimpleWorkbench(tx, this.visibility, located.contract, located.version, actor)) {
      throw new ForbiddenException("只有具备项目权限的合同经办人可以编辑当前草稿");
    }
    const boundary = await lockContractDraftMutationBoundary<ContractVersion, Contract>(tx, id);
    if (!boundary || boundary.formalBlockers.length || !isSimpleWorkbenchEditable(boundary.contract, boundary.version)) {
      throw new ConflictException("合同已有正式业务记录或状态已变化，不能编辑草稿");
    }
    if (boundary.contract.ownerUserId !== actor) throw new ForbiddenException("只有当前合同经办人可以编辑草稿");
    return { contract: boundary.contract, version: boundary.version };
  }

  private async loadOriginal(tx: Tx, projectId: string, contractId: string, actor: string) {
    const contract = await tx.contract.findFirst({ where: { id: contractId, projectId, voidedAt: null } });
    const version = contract && await tx.contractVersion.findFirst({
      where: { contractId, status: { in: ["effective", "superseded"] } },
      orderBy: [{ versionNo: "desc" }, { id: "asc" }]
    });
    if (!contract || !version) throw new NotFoundException("未找到本项目可以引用的原合同");
    await this.contractRead.assertCanReadVersionFile(tx, version.id, actor);
    const form = await readSimpleWorkbenchForm(tx, contract, version);
    const isUnlimited =
      version.amountLimitType === "unlimited" ||
      version.amountLimitType === "uncapped" ||
      (version.pricingNature === "framework" && version.amountLimitType === "unlimited");
    let currentEffectiveAmountYuan: string | null = isUnlimited
      ? null
      : version.amountYuan != null
        ? version.amountYuan.toFixed(4)
        : (Number(version.amountCents) / 100).toFixed(4);
    if (!isUnlimited && version.status === "effective" && typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
      try {
        const rows = await tx.$queryRaw<Array<{ effectiveAmountYuan: Prisma.Decimal | string | number | null }>>(Prisma.sql`
          SELECT "effectiveAmountYuan"
          FROM public.jg_read_effective_contract_change_amount_v1(${version.id}::text, ${projectId}::text, ${contract.id}::text)
        `);
        if (Array.isArray(rows) && rows.length > 0 && rows[0]?.effectiveAmountYuan != null) {
          const raw = rows[0].effectiveAmountYuan;
          currentEffectiveAmountYuan = raw instanceof Prisma.Decimal ? raw.toFixed(4) : new Prisma.Decimal(raw).toFixed(4);
        }
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "42501") {
          throw new ForbiddenException("当前账号无权读取原合同当前有效金额");
        }
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "42883")) {
          throw error;
        }
        const signedChangeClient = (tx as unknown as {
          contractSignedChange?: {
            findFirst?: (args: {
              where: { contractId: string; baseVersionId: string; status: "approved" };
              orderBy: { sequenceNo: "desc" };
              select: { effectiveAmountYuan: true };
            }) => Promise<{ effectiveAmountYuan: Prisma.Decimal | string | number | null } | null>;
          };
        }).contractSignedChange;
        if (typeof signedChangeClient?.findFirst === "function") {
          const latest = await signedChangeClient.findFirst({
            where: { contractId: contract.id, baseVersionId: version.id, status: "approved" },
            orderBy: { sequenceNo: "desc" },
            select: { effectiveAmountYuan: true }
          });
          if (latest?.effectiveAmountYuan != null) {
            currentEffectiveAmountYuan =
              latest.effectiveAmountYuan instanceof Prisma.Decimal
                ? latest.effectiveAmountYuan.toFixed(4)
                : new Prisma.Decimal(latest.effectiveAmountYuan).toFixed(4);
          }
        }
      }
    }
    return {
      versionId: version.id,
      effectiveSummary: {
        id: contract.id,
        versionId: version.id,
        name: form.contractName,
        code: form.contractNo,
        isUnlimited,
        currentEffectiveAmountYuan
      } as OriginalContractEffectiveSummary,
      form: normalizeSimpleForm({ partyA: form.partyA, partyB: form.partyB, contractRelationship: form.contractRelationship,
        contractName: form.contractName, contractNo: form.contractNo })
    };
  }

  private async defaultPartyA(tx: Tx, projectId: string, relationship: SimpleContractForm["contractRelationship"]) {
    if (relationship === "affiliate") {
      const assignments = await tx.projectAffiliateAssignment.findMany({
        where: { projectId, assignmentKind: "external_affiliate", endedAt: null, effectiveFrom: { lte: new Date() } }, take: 2
      });
      if (assignments.length === 1) return { name: assignments[0].affiliateNameSnapshot, companyId: assignments[0].businessPartyId };
      return { name: "" };
    }
    const participant = await tx.projectParticipatingCompany.findFirst({
      where: { projectId, endedAt: null, effectiveFrom: { lte: new Date() } },
      orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
    });
    return participant ? { name: participant.companyNameSnapshot, companyId: participant.companyEntityId } : { name: "" };
  }

  private async draftValues(
    tx: Tx,
    projectId: string,
    form: SimpleContractForm,
    notionBill: NotionBillDocument,
    actor: string
  ) {
    const member = form.partyA.name && form.contractRelationship !== "affiliate"
      ? await tx.projectParticipatingCompany.findFirst({
        where: { projectId, endedAt: null, effectiveFrom: { lte: new Date() }, companyNameSnapshot: form.partyA.name,
          ...(form.partyA.companyId ? { companyEntityId: form.partyA.companyId } : {}) },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
      }) : null;
    const company = member ? await tx.companyEntity.findUnique({ where: { id: member.companyEntityId } }) : null;
    const companyVersion = company?.isActive ? await tx.companyEntityVersion.findUnique({
      where: { companyEntityId_versionNo: { companyEntityId: company.id, versionNo: company.currentVersionNo } }
    }) : null;
    const companySelection = companyVersion?.name === form.partyA.name ? {
      id: companyVersion.companyEntityId, versionId: companyVersion.id, versionNo: companyVersion.versionNo,
      name: companyVersion.name, unifiedSocialCreditCode: companyVersion.unifiedSocialCreditCode,
      registeredAddress: companyVersion.registeredAddress
    } : null;
    if (companySelection && !form.partyA.companyId) {
      form.partyA = { ...form.partyA, companyId: companySelection.id };
    }
    const invoice = form.invoiceType;
    const invoiceType = ({ "增值税专用发票": "vat_special", "增值税普通发票": "vat_general", "无票": "none" } as Record<string, string>)[invoice]
      ?? (["vat_special", "vat_general", "none"].includes(invoice) ? invoice : null);
    const billRates = notionBillTaxRates(notionBill);
    const isMultiRate = billRates.length > 1;
    const parsedSingleRate = billRates.length === 1 ? billRates[0] : readBillTaxRate(form.taxRatePercent);
    const resolvedTaxRate = isMultiRate ? undefined : (parsedSingleRate ?? (invoiceType === "none" ? 0 : undefined));
    if (!isMultiRate && invoiceType === "none" && !form.taxRatePercent) {
      form.taxRatePercent = "0";
    }
    const dbContractTypeKey = persistContractTypeKey(form.contractTypeKey);
    const settlementMode =
      dbContractTypeKey === "general_direct_payment" ? "direct_payment" : "settlement_required";
    if (dbContractTypeKey === "general_direct_payment") {
      delete form.advanceLimitYuan;
    }
    const isUncapped = form.contractTypeKey !== "change_supplement" && form.amountNature === "uncapped";
    const amountCents =
      isUncapped || form.amountYuan == null
        ? 0n
        : BigInt(
            new Prisma.Decimal(form.amountYuan.toString())
              .mul(100)
              .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
              .toFixed(0)
          );
    return {
      dbContractTypeKey,
      invoiceType,
      resolvedTaxRate,
      contractValues: { name: form.contractName, code: form.contractNo, contractTypeKey: dbContractTypeKey,
        counterparty: form.partyB.name, companyEntityId: companySelection?.id ?? null, companyEntityName: form.partyA.name || null },
      versionValues: {
        numericProtocolVersion: 2,
        amountLimitType: isUncapped ? "unlimited" : "capped",
        pricingNature: isUncapped ? "framework" : "fixed_total",
        amountCents,
        amountYuan: isUncapped || form.amountYuan === null ? null : new Prisma.Decimal(amountCents.toString()).div(100),
        taxMode: isMultiRate ? "multiple_rate" : "single_rate",
        defaultTaxRatePercent: resolvedTaxRate !== undefined ? new Prisma.Decimal(resolvedTaxRate) : null,
        invoiceType,
        settlementMode,
        settlementModeSource: "rule",
        settlementModeConfirmedByUserId: actor,
        settlementModeConfirmedAt: new Date(),
        paymentAgreementText: normalizePaymentAgreementText(form.paymentTermsText) ?? "按合同约定付款"
      },
      companySelection
    };
  }

  private mergeDraft(draft: Record<string, unknown>, form: SimpleContractForm, bill: NotionBillDocument,
    files: Record<string, unknown>, companySelection: unknown) {
    return {
      ...draft, ...files, [SIMPLE_FORM_KEY]: form, [NOTION_BILL_KEY]: bill,
      contractName: form.contractName, companyEntitySelection: companySelection,
      contractBasics: {
        ...recordValue(draft.contractBasics), businessType: persistContractTypeKey(form.contractTypeKey),
        relationship: form.contractRelationship === "affiliate" ? "outside" : form.contractRelationship === "upward" ? "upward" : "inside"
      }
    } as unknown as Prisma.InputJsonObject;
  }

  private async syncPaymentTerms(
    tx: Tx,
    contractId: string,
    contractVersionId: string,
    paymentTermsText: string
  ) {
    if (!tx.paymentTermsVersion) return;
    const termsText = paymentTermsText.trim() || "按合同约定付款";
    let terms = await tx.paymentTermsVersion.findFirst({
      where: { contractVersionId, status: "draft" }, orderBy: { versionNo: "desc" }, select: { id: true }
    });
    if (terms && typeof tx.paymentTermsVersion.update === "function") {
      await tx.paymentTermsVersion.update({ where: { id: terms.id }, data: { originalText: termsText } });
    } else if (!terms && typeof tx.paymentTermsVersion.create === "function") {
      const latest = await tx.paymentTermsVersion.findFirst({
        where: { contractId }, orderBy: { versionNo: "desc" }, select: { versionNo: true }
      });
      terms = await tx.paymentTermsVersion.create({
        data: {
          contractId,
          contractVersionId,
          versionNo: (latest?.versionNo ?? 0) + 1,
          status: "draft",
          originalText: termsText
        },
        select: { id: true }
      });
    }
    // Stage 1B (#458) + other-contract unification: simple workbench persists
    // direct-payment contracts as contractTypeKey="general_direct_payment" (settlementMode="direct_payment")
    // and other contracts as contractTypeKey="other" (settlementMode="settlement_required"),
    // creating ZERO PaymentTermsStage rows so direct-pay contracts qualify for text_agreement_v1
    // and settlement contracts use the 100% fallback cleanly.
    // qualify for text_agreement_v1 and settlement contracts use the 100% fallback cleanly.
    if (terms && typeof tx.paymentTermsStage?.deleteMany === "function") {
      await tx.paymentTermsStage.deleteMany({
        where: { paymentTermsVersionId: terms.id }
      });
    }
  }

  private async syncContractBill(
    tx: Tx,
    contractVersionId: string,
    notionBill: NotionBillDocument,
    defaultTaxRate: number | undefined
  ) {
    if (!tx.contractBill || !tx.contractBillRow) return;
    const oldBills = await tx.contractBill.findMany({ where: { contractVersionId }, select: { id: true } });
    if (oldBills.length) {
      if (typeof tx.contractBillRow.deleteMany === "function") {
        await tx.contractBillRow.deleteMany({ where: { contractBillId: { in: oldBills.map(item => item.id) } } });
      }
      if (typeof tx.contractBill.deleteMany === "function") {
        await tx.contractBill.deleteMany({ where: { id: { in: oldBills.map(item => item.id) } } });
      }
    }
    const colByKey = new Map(notionBill.columns.filter(column => column.systemKey).map(column => [column.systemKey!, column.id]));
    const meaningfulRows = notionBill.rows.filter(row =>
      Boolean(simpleText(row.cells[colByKey.get("name") ?? "name"])) || hasBillPrice(row)
    );
    if (!meaningfulRows.length || typeof tx.contractBill.create !== "function") return;

    const preparedRows = meaningfulRows.map((row, index) => {
      const itemName = simpleText(row.cells[colByKey.get("name") ?? "name"]) || `清单项 ${index + 1}`;
      const specification = simpleText(row.cells[colByKey.get("spec") ?? "spec"]) || null;
      const unit = simpleText(row.cells[colByKey.get("unit") ?? "unit"]) || "项";
      const qtyNum = readNotionBillNumber(row.cells[colByKey.get("quantity") ?? "quantity"]);
      const inclPriceNum = readNotionBillNumber(row.cells[colByKey.get("unitPriceInclTax") ?? "unitPriceInclTax"]);
      const exclPriceNum = readNotionBillNumber(row.cells[colByKey.get("unitPriceExclTax") ?? "unitPriceExclTax"]);
      const rowRateNum = readBillTaxRate(row.cells[colByKey.get("taxRate") ?? "taxRate"]);
      const effectiveRate = rowRateNum ?? defaultTaxRate;
      const rateFactor = new Prisma.Decimal(1).add(
        new Prisma.Decimal((effectiveRate ?? 0).toString()).div(100)
      );
      const inclAmountNum = readNotionBillNumber(row.cells[colByKey.get("amountInclTax") ?? "amountInclTax"]);
      const exclAmountNum = readNotionBillNumber(row.cells[colByKey.get("amountExclTax") ?? "amountExclTax"]);

      const hasPricing = inclAmountNum !== undefined && isSafeNotionBillAmount(inclAmountNum);
      const taxInclusiveAmountCents = hasPricing
        ? BigInt(
            new Prisma.Decimal(inclAmountNum.toString())
              .mul(100)
              .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
              .toFixed(0)
          )
        : null;
      const taxExclusiveAmountCents =
        hasPricing && taxInclusiveAmountCents !== null
          ? exclAmountNum !== undefined && isSafeNotionBillAmount(exclAmountNum)
            ? BigInt(
                new Prisma.Decimal(exclAmountNum.toString())
                  .mul(100)
                  .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
                  .toFixed(0)
              )
            : BigInt(
                new Prisma.Decimal(taxInclusiveAmountCents.toString())
                  .div(rateFactor)
                  .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
                  .toFixed(0)
              )
          : null;
      const taxAmountCents = taxInclusiveAmountCents !== null && taxExclusiveAmountCents !== null
        ? taxInclusiveAmountCents - taxExclusiveAmountCents
        : null;

      const resolvedUnitPrice =
        inclPriceNum !== undefined && isSafeNotionBillAmount(inclPriceNum)
          ? new Prisma.Decimal(inclPriceNum.toString()).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : exclPriceNum !== undefined && isSafeNotionBillAmount(exclPriceNum)
            ? new Prisma.Decimal(exclPriceNum.toString()).mul(rateFactor).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
            : undefined;
      const resolvedExclPrice =
        exclPriceNum !== undefined && isSafeNotionBillAmount(exclPriceNum)
          ? new Prisma.Decimal(exclPriceNum.toString()).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : resolvedUnitPrice !== undefined
            ? resolvedUnitPrice.div(rateFactor).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
            : undefined;
      const confirmedPricing = resolvedUnitPrice !== undefined && effectiveRate !== undefined;

      return {
        rowKey: row.id || `row-${index + 1}`,
        sortOrder: index + 1,
        itemCode: `ITEM-${String(index + 1).padStart(3, "0")}`,
        itemName,
        specification,
        unit,
        quantity: qtyNum !== undefined && qtyNum >= 0
          ? new Prisma.Decimal(qtyNum.toString()).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : null,
        unitPrice: resolvedUnitPrice !== undefined ? new Prisma.Decimal(resolvedUnitPrice.toFixed(4)) : null,
        taxExclusiveUnitPrice: resolvedExclPrice !== undefined ? new Prisma.Decimal(resolvedExclPrice.toFixed(4)) : null,
        taxRate: effectiveRate !== undefined
          ? new Prisma.Decimal(effectiveRate.toString()).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
          : null,
        taxRateSource: rowRateNum !== undefined && defaultTaxRate !== undefined && rowRateNum !== defaultTaxRate
          ? "row_override"
          : "version_default",
        pricingFactStatus: confirmedPricing ? "confirmed" : "unconfirmed",
        precisionPolicy: "four_decimal",
        numericProtocolVersion: 2,
        numericSource: "legacy_cents",
        taxInclusiveAmountYuan: taxInclusiveAmountCents !== null ? new Prisma.Decimal(taxInclusiveAmountCents.toString()).div(100) : null,
        taxExclusiveAmountYuan: taxExclusiveAmountCents !== null ? new Prisma.Decimal(taxExclusiveAmountCents.toString()).div(100) : null,
        taxAmountYuan: taxAmountCents !== null ? new Prisma.Decimal(taxAmountCents.toString()).div(100) : null,
        taxInclusiveAmountCents,
        taxExclusiveAmountCents,
        taxAmountCents,
        isProvisional: false,
        settlementBasis: null,
        customData: {
          simpleWorkbench: true,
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
        quantityScale: 4,
        unitPriceScale: 4,
        numericProtocolVersion: 2,
        taxInclusiveAmountYuan: new Prisma.Decimal(totals.taxInclusiveAmountCents.toString()).div(100),
        taxExclusiveAmountYuan: new Prisma.Decimal(totals.taxExclusiveAmountCents.toString()).div(100),
        taxAmountYuan: new Prisma.Decimal(totals.taxAmountCents.toString()).div(100),
        schemaSnapshot: {
          simpleWorkbench: true,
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

  private async syncParties(tx: Tx, id: string, form: SimpleContractForm) {
    for (const [roleKey, party] of [["party_a", form.partyA], ["party_b", form.partyB]] as const) {
      const where = { contractVersionId: id, roleKey, displayOrder: 0 };
      const existing = await tx.contractPartySnapshot.findUnique({ where: { contractVersionId_roleKey_displayOrder: where } });
      if (!party.name && !existing) continue;
      const sameParty = existing && recordValue(existing.snapshot).name === party.name;
      const snapshot = {
        ...(sameParty ? recordValue(existing.snapshot) : {}), ...party,
        contactName: party.contactName ?? "", contactPhone: party.contactPhone ?? "",
        bankName: party.bankName ?? "", bankAccountName: party.bankAccountName ?? "", bankAccountNo: party.bankAccountNo ?? "",
        openingBank: party.bankName ?? "", bankAccount: party.bankAccountNo ?? ""
      } as Prisma.InputJsonObject;
      await tx.contractPartySnapshot.upsert({
        where: { contractVersionId_roleKey_displayOrder: where },
        create: { ...where, snapshot },
        update: { snapshot, ...(sameParty ? {} : { businessPartyVersionId: null }) }
      });
    }
  }

  private async assertAvailableCode(tx: Tx, code: string, id?: string) {
    if (await tx.contract.findFirst({ where: { code, ...(id ? { id: { not: id } } : {}) }, select: { id: true } })) throw duplicateNumber();
    await assertFormalContractCodeNotTombstoned(tx, code);
  }

  private async nextNumber(tx: Tx) {
    const prefix = `HT-${chinaDateOnly(new Date()).slice(0, 4)}-`;
    // A database-wide unique code uses a year-wide lock, even for different projects.
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${prefix})::bigint)`);
    const [used, reserved] = await Promise.all([
      tx.contract.findMany({ where: { code: { startsWith: prefix } }, select: { code: true } }),
      tx.contractNumberTombstone.findMany({ where: { formalCode: { startsWith: prefix } }, select: { formalCode: true } })
    ]);
    const numbers = [...used.map(item => item.code), ...reserved.map(item => item.formalCode)];
    const max = numbers.reduce((largest, code) => {
      const suffix = code?.slice(prefix.length) ?? "";
      const number = /^\d{3,9}$/u.test(suffix) ? Number(suffix) : 0;
      return Math.max(largest, number);
    }, 0);
    return `${prefix}${String(max + 1).padStart(3, "0")}`;
  }

  private async auditChange(
    tx: Tx,
    actorUserId: string,
    businessId: string,
    action: string,
    fileId?: string,
    extraMetadata?: Record<string, unknown>
  ) {
    await this.audit.record(tx, {
      actorUserId,
      action,
      businessType: "contract_version",
      businessId,
      metadata: {
        ...(fileId ? { fileId } : {}),
        ...(extraMetadata ?? {})
      }
    });
  }

  private async snapshot(
    tx: Tx,
    { contract, version }: Scope,
    editable: boolean,
    preloadedOriginal?: OriginalContractEffectiveSummary | null
  ) {
    const data = await readSimpleWorkbenchData(tx, contract, version);
    let lastApprovalOutcome: "rejected" | "withdrawn" | null = version.status === "approval_rejected" ? "rejected" : null;
    if (!lastApprovalOutcome && editable && typeof tx.approvalInstance?.findFirst === "function") {
      const latestRound = await tx.approvalInstance.findFirst({
        where: { businessType: "contract_version", businessId: version.id, flowType: "contract.approve" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { status: true }
      });
      if (latestRound?.status === "rejected" || latestRound?.status === "withdrawn") {
        lastApprovalOutcome = latestRound.status;
      }
    }
    const originalLink = readSimpleOriginalContractLink(version.draftData);
    const originalContract =
      preloadedOriginal !== undefined
        ? preloadedOriginal
        : originalLink
          ? (await readOriginalContractEffectiveAmount(tx, originalLink.id, contract.projectId)) ?? {
              id: originalLink.id,
              versionId: originalLink.versionId,
              name: originalLink.name,
              code: originalLink.code,
              isUnlimited: false,
              currentEffectiveAmountYuan: null
            }
          : null;
    const publicVersion = {
      id: version.id, contractId: version.contractId, versionNo: version.versionNo, changeType: version.changeType,
      status: version.status, draftRevision: version.draftRevision, documentContentRevision: version.documentContentRevision,
      documentContentFingerprint: version.documentContentFingerprint, amountCents: version.amountCents.toString(),
      amountYuan: version.amountYuan?.toString() ?? null, firstSubmittedAt: version.firstSubmittedAt,
      createdAt: version.createdAt, updatedAt: version.updatedAt
    };
    const companySelection = recordValue(version.draftData).companyEntitySelection;
    return {
      contract, version: publicVersion,
      ...data,
      ...(originalContract ? { originalContract } : {}),
      lastApprovalOutcome,
      richBodyStale: Boolean(data.richBody &&
        data.richBody.sourceFormSha256 !== computeSimpleSourceSha256(data.form, data.notionBill, data.qualificationFiles)),
      readiness: workbenchReadiness(contract.projectId, editable, data, companySelection)
    };
  }
}

export type SimpleContractWorkbenchSnapshot = Awaited<ReturnType<ContractSimpleWorkbenchService["get"]>>;
