import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type Contract, type ContractVersion } from "@prisma/client";
import { chinaDateOnly, hasBillPrice, notionBillTaxRates } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ContractReadService } from "../contract/contract-read.service";
import { lockContractDraftMutationBoundary } from "../contract/contract-draft-lifecycle";
import { assertFormalContractCodeNotTombstoned } from "../contract-workbench/contract-formal-code-tombstone";
import { PrismaService } from "../database/prisma.service";
import {
  CONTRACT_COUNTERPARTY_SCAN_LIMIT, CONTRACT_COUNTERPARTY_SCAN_SLOT, CONTRACT_SIMPLE_QUALIFICATION_SLOT,
  isContractCounterpartyScan
} from "../file/contract-rich-body-file";
import { FileService } from "../file/file.service";
import { normalizeUploadedOriginalName, type MemoryUploadedFile } from "../file/uploaded-file";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { readRichBodyDocument, recordValue, RICH_BODY_KEY } from "./contract-html-document.types";
import {
  canEditSimpleWorkbench, hasSimpleWorkbenchRole, isSimpleWorkbenchEditable, readSimpleWorkbenchData,
  readSimpleWorkbenchFiles, readSimpleWorkbenchForm, simpleWorkbenchScanIds
} from "./contract-simple-workbench-read";
import {
  computeSimpleSourceSha256, normalizeNotionBill, normalizeSimpleForm, NOTION_BILL_KEY, QUALIFICATION_FILES_KEY,
  SIMPLE_FORM_KEY, SIMPLE_SCAN_FILES_KEY, simpleFileIds, simpleText, type NotionBillDocument, type SimpleContractForm
} from "./contract-simple-workbench.types";

type Tx = Prisma.TransactionClient;
type Scope = { contract: Contract; version: ContractVersion };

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

function syncBillTerms(form: SimpleContractForm, bill: NotionBillDocument) {
  if (bill.rows.some(hasBillPrice)) {
    const amount = bill.totalAmountInclTaxYuan;
    form.amountYuan = amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)) ? amount : null;
  }
  const rates = notionBillTaxRates(bill);
  if (rates.length === 1) form.taxRatePercent = String(rates[0]);
}

function workbenchReadiness(projectId: string, editable: boolean, data: Awaited<ReturnType<typeof readSimpleWorkbenchData>>) {
  const { form, richBody, counterpartyScans } = data;
  const missingCore = [
    [form.contractName, "请填写合同名称"], [projectId, "请选择所属项目"],
    [form.partyA.name, "请填写甲方名称"], [form.partyB.name, "请填写乙方名称"],
    [Math.round((form.amountYuan ?? 0) * 100) > 0, "请填写大于零的合同金额"]
  ].filter(([present]) => !present).map(([, message]) => String(message));
  const hasCoreFields = missingCore.length === 0;
  const hasRichBody = Boolean(richBody?.html.trim());
  const hasCounterpartyScan = counterpartyScans.length > 0;
  return {
    canSaveDraft: editable && Boolean(form.contractName.trim()), hasCoreFields, hasRichBody, hasCounterpartyScan,
    canSubmitApproval: editable && hasCoreFields && hasRichBody && hasCounterpartyScan,
    missingForApproval: [...missingCore, ...(!hasRichBody ? ["请保存合同正文"] : []),
      ...(!hasCounterpartyScan ? ["请上传乙方盖章回传件"] : [])]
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
    private readonly freeze: OperationalWriteFreezeService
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
          const project = await tx.project.findUnique({ where: { id: projectId }, select: { isActive: true } });
          if (!project?.isActive) throw new BadRequestException("项目不存在或已停用，不能新建合同草稿");
          const original = originalContractId ? await this.loadOriginal(tx, projectId, originalContractId, actor) : null;
          const form = normalizeSimpleForm({
            ...rawForm, contractNo: requestedCode || await this.nextNumber(tx),
            contractTypeKey: rawForm.contractTypeKey ?? (original ? "change_supplement" : undefined)
          }, original?.form);
          if (!original && rawForm.partyA === undefined) form.partyA = await this.defaultPartyA(tx, projectId, form.contractRelationship);
          form.contractRelationship ??= "in_ledger";
          const notionBill = normalizeNotionBill(body.notionBill, form.taxRatePercent);
          syncBillTerms(form, notionBill);
          await this.assertAvailableCode(tx, form.contractNo);
          const { contractValues, versionValues, companySelection } = await this.draftValues(tx, projectId, form);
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
          await this.audit.record(tx, {
            actorUserId: actor, action: "contract.draft.create", businessType: "contract", businessId: contract.id,
            metadata: { projectId, contractVersionId: version.id, contractTypeKey: form.contractTypeKey, entry: "simple" }
          });
          return this.snapshot(tx, { contract, version }, true);
        });
      } catch (error) {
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
        const form = normalizeSimpleForm(rawForm, current);
        if (!form.contractName) throw new BadRequestException("请填写合同名称");
        form.contractNo ||= current.contractNo || await this.nextNumber(tx);
        form.contractRelationship ??= "in_ledger";
        const derived = version.changeType !== "original";
        if (!derived && form.contractNo !== contract.code) await this.assertAvailableCode(tx, form.contractNo, contract.id);
        const draft = recordValue(version.draftData);
        const notionBill = body.notionBill === undefined
          ? normalizeNotionBill(draft[NOTION_BILL_KEY], current.taxRatePercent)
          : normalizeNotionBill(body.notionBill, form.taxRatePercent);
        if (body.notionBill !== undefined) syncBillTerms(form, notionBill);
        const { contractValues, versionValues, companySelection } = await this.draftValues(tx, contract.projectId, form);
        const updatedContract = derived ? contract : await tx.contract.update({ where: { id: contract.id }, data: contractValues });
        const updatedVersion = await tx.contractVersion.update({
          where: { id }, data: {
            ...versionValues, status: "draft", draftRevision: { increment: 1 },
            draftData: this.mergeDraft(draft, form, notionBill, {}, companySelection)
          }
        });
        await this.syncParties(tx, id, form);
        const terms = await tx.paymentTermsVersion.findFirst({
          where: { contractVersionId: id, status: "draft" }, orderBy: { versionNo: "desc" }, select: { id: true }
        });
        if (terms) await tx.paymentTermsVersion.update({ where: { id: terms.id }, data: { originalText: form.paymentTermsText } });
        await this.auditChange(tx, actor, id, "contract.simple.save");
        return this.snapshot(tx, { contract: updatedContract, version: updatedVersion }, true);
      });
    } catch (error) {
      if (codeCollision(error)) throw duplicateNumber();
      throw error;
    }
  }

  async upload(id: string, actor: string, purpose: unknown, upload: MemoryUploadedFile | undefined) {
    if (purpose !== "qualification" && purpose !== "counterparty_scan") throw new BadRequestException("请选择合同附件用途");
    if (!upload || upload.size !== upload.buffer.length || !isContractCounterpartyScan(upload.mimetype, upload.buffer)) {
      throw new BadRequestException("请选择有效的 PDF、JPG、PNG 或 WebP 附件");
    }
    this.freeze.assertCanWrite("files");
    await this.prisma.$transaction(tx => this.lockEditable(tx, id, actor));
    const file = await this.files.uploadPrivateFile({
      originalName: normalizeUploadedOriginalName(upload.originalname), mimeType: upload.mimetype,
      sizeBytes: upload.size, uploadedByUserId: actor, buffer: upload.buffer,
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

  async readFile(id: string, actor: string, fileId: string) {
    return this.prisma.$transaction(async tx => {
      await this.contractRead.assertCanReadVersionFile(tx, id, actor);
      const { version } = await this.scope(tx, id);
      const { qualificationFiles, counterpartyScans } = await readSimpleWorkbenchFiles(tx, id, version.draftData);
      const reference = [...qualificationFiles, ...counterpartyScans].find(file => file.id === fileId);
      if (!reference) throw new NotFoundException("未找到当前版本的合同附件");
      const { buffer } = await this.files.getFileBuffer(fileId, tx);
      await this.auditChange(tx, actor, id, "contract.simple.file.read", fileId);
      return { buffer, fileName: reference.originalName, mimeType: reference.mimeType };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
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
    return {
      versionId: version.id,
      form: normalizeSimpleForm({ partyA: form.partyA, partyB: form.partyB, contractRelationship: form.contractRelationship,
        contractName: form.contractName, contractNo: form.contractNo })
    };
  }

  private async defaultPartyA(tx: Tx, projectId: string, relationship: SimpleContractForm["contractRelationship"]) {
    if (relationship === "affiliate") {
      const assignments = await tx.projectAffiliateAssignment.findMany({
        where: { projectId, endedAt: null, effectiveFrom: { lte: new Date() } }, take: 2
      });
      if (assignments.length === 1) return { name: assignments[0].affiliateNameSnapshot, companyId: assignments[0].businessPartyId };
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

  private async draftValues(tx: Tx, projectId: string, form: SimpleContractForm) {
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
    const rate = form.taxRatePercent;
    const invoice = form.invoiceType;
    const cents = form.amountYuan == null ? 0 : Math.round(form.amountYuan * 100);
    return {
      contractValues: { name: form.contractName, code: form.contractNo, contractTypeKey: form.contractTypeKey,
        counterparty: form.partyB.name, companyEntityId: companySelection?.id ?? null, companyEntityName: form.partyA.name || null },
      versionValues: {
        numericProtocolVersion: 2, amountCents: BigInt(cents),
        amountYuan: form.amountYuan === null ? null : new Prisma.Decimal(cents).div(100),
        defaultTaxRatePercent: /^\d+(?:\.\d{1,4})?$/u.test(rate) && Number(rate) <= 100 ? new Prisma.Decimal(rate) : null,
        invoiceType: ({ "增值税专用发票": "vat_special", "增值税普通发票": "vat_general", "无票": "none" } as Record<string, string>)[invoice]
          ?? (["vat_special", "vat_general", "none"].includes(invoice) ? invoice : null),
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
        ...recordValue(draft.contractBasics), businessType: form.contractTypeKey,
        relationship: form.contractRelationship === "affiliate" ? "outside" : form.contractRelationship === "upward" ? "upward" : "inside"
      }
    } as unknown as Prisma.InputJsonObject;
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

  private async auditChange(tx: Tx, actorUserId: string, businessId: string, action: string, fileId?: string) {
    await this.audit.record(tx, { actorUserId, action, businessType: "contract_version", businessId,
      metadata: fileId ? { fileId } : {} });
  }

  private async snapshot(tx: Tx, { contract, version }: Scope, editable: boolean) {
    const data = await readSimpleWorkbenchData(tx, contract, version);
    const publicVersion = {
      id: version.id, contractId: version.contractId, versionNo: version.versionNo, changeType: version.changeType,
      status: version.status, draftRevision: version.draftRevision, documentContentRevision: version.documentContentRevision,
      documentContentFingerprint: version.documentContentFingerprint, amountCents: version.amountCents.toString(),
      amountYuan: version.amountYuan?.toString() ?? null, firstSubmittedAt: version.firstSubmittedAt,
      createdAt: version.createdAt, updatedAt: version.updatedAt
    };
    return {
      contract, version: publicVersion,
      ...data,
      richBodyStale: Boolean(data.richBody &&
        data.richBody.sourceFormSha256 !== computeSimpleSourceSha256(data.form, data.notionBill, data.qualificationFiles)),
      readiness: workbenchReadiness(contract.projectId, editable, data)
    };
  }
}

export type SimpleContractWorkbenchSnapshot = Awaited<ReturnType<ContractSimpleWorkbenchService["get"]>>;
