import { assertRichSubmissionFiles } from "../contract/contract-rich-submission-source";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Prisma, type Contract, type ContractVersion, type FileObject } from "@prisma/client";
import { createHash } from "node:crypto";
import { canPerform, resolveEffectiveRoleKeys } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { lockContractDraftMutationBoundary } from "../contract/contract-draft-lifecycle";
import { hasDirectSigningInput } from "../contract/contract-direct-pending-source";
import { resolveContractPaymentAgreementText } from "../contract/contract-payment-agreement";
import { ContractReadService } from "../contract/contract-read.service";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";
import { resolveOfficePreviewExtension } from "../file/office-preview-pdf";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import {
  readRichBodyDocument, recordValue, resolveContractHtmlTemplateKey, RICH_BODY_KEY, RICH_BODY_MAX_LENGTH,
  type ContractHtmlTemplateKey, type ContractRichBodyDocument, type SimpleContractBusinessTypeKey
} from "./contract-html-document.types";
import { findContractRichTemplateOverride } from "./contract-rich-template.store";
import { ContractHtmlPdfService, type ContractPdfAttachment } from "./contract-html-pdf.service";
import { readOriginalContractEffectiveAmount } from "../contract/contract-supplement-convergence";
import { readSimpleWorkbenchFiles, readSimpleWorkbenchForm } from "./contract-simple-workbench-read";
import { NOTION_BILL_KEY, SIMPLE_EDITABLE_STATUSES, SIMPLE_FORM_KEY, normalizeNotionBill, simpleContractPdfName, simpleText } from "./contract-simple-workbench.types";
import { sanitizeContractHtml } from "./contract-html-sanitizer";
import {
  contractHtmlSourceFormSha256, recommendedContractHtmlTemplate, renderContractHtmlTemplate,
  richBodyContentSha256, type ContractHtmlForm
} from "./contract-html-template.renderer";

type Tx = Prisma.TransactionClient;
type VersionScope = { version: ContractVersion; contract: Contract };
const EMPTY_PDF = { pdfFileId: null, pdfSha256: null, pdfFileName: null, pdfSizeBytes: null };

function contentChanged() {
  return new ConflictException("合同正文已更新，请刷新后核对最新正文");
}

function canUseRichBody({ contract, version }: VersionScope) {
  if (hasDirectSigningInput(version.draftData)) return false;
  if (version.changeType === "change" || version.changeType === "supplement") return true;
  return contract.source === "system" && version.changeType === "original" && version.versionNo === 1;
}

function assertDraft(scope: VersionScope) {
  if (!SIMPLE_EDITABLE_STATUSES.includes(scope.version.status) || scope.contract.voidedAt || !canUseRichBody(scope)) {
    throw new ConflictException("当前合同不能编辑在线正文");
  }
}

function requireDocument(version: ContractVersion) {
  const document = readRichBodyDocument(version.draftData);
  if (!document) throw new NotFoundException("请先生成并保存合同正文");
  return document;
}

function sanitizedBody(title: string, html: string) {
  if (html.length > RICH_BODY_MAX_LENGTH) throw new BadRequestException("合同正文超出篇幅限制，请缩减后重试");
  const clean = sanitizeContractHtml(html);
  if (!clean.plainText) throw new BadRequestException("请输入合同正文后再保存");
  return {
    html: clean.html,
    plainTextExcerpt: Array.from(clean.plainText).slice(0, 200).join(""),
    contentSha256: richBodyContentSha256(title, clean.html)
  };
}

function publicPdf(document: ContractRichBodyDocument) {
  return {
    pdfFileId: document.pdfFileId!,
    pdfSha256: document.pdfSha256!,
    fileName: document.pdfFileName!,
    sizeBytes: document.pdfSizeBytes!,
    revision: document.revision,
    contentSha256: document.contentSha256
  };
}

@Injectable()
export class ContractHtmlDocumentService {
  private readonly logger = new Logger(ContractHtmlDocumentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly contractRead: ContractReadService,
    private readonly audit: AuditService,
    private readonly files: FileService,
    private readonly pdf: ContractHtmlPdfService,
    private readonly freeze: OperationalWriteFreezeService
  ) {}

  async get(id: string, actor: string) {
    return this.prisma.$transaction(async (tx) => {
      const scope = await this.loadScope(tx, id);
      await this.contractRead.assertCanReadVersionFile(tx, id, actor);
      const document = readRichBodyDocument(scope.version.draftData);
      const canEdit = SIMPLE_EDITABLE_STATUSES.includes(scope.version.status) && !scope.contract.voidedAt &&
        canUseRichBody(scope) && await this.canWrite(tx, scope, actor);
      return {
        document,
        canEdit,
        contractStatus: scope.version.status,
        recommendedTemplateKey: recommendedContractHtmlTemplate(scope),
        formChangedSinceGenerate: SIMPLE_EDITABLE_STATUSES.includes(scope.version.status) && document !== null &&
          document.sourceFormSha256 !== contractHtmlSourceFormSha256(await this.loadForm(tx, scope))
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async generate(id: string, actor: string, input: { templateKey?: ContractHtmlTemplateKey | SimpleContractBusinessTypeKey; expectedRevision?: number }) {
    const result = await this.prisma.$transaction(async (tx) => {
      const scope = await this.lockEditable(tx, id, actor);
      const previous = readRichBodyDocument(scope.version.draftData);
      this.assertRevision(previous, input.expectedRevision);
      const form = await this.loadForm(tx, scope);
      const templateKey = input.templateKey
        ? resolveContractHtmlTemplateKey(input.templateKey)
        : recommendedContractHtmlTemplate(form);
      const override = await findContractRichTemplateOverride(tx, templateKey);
      const { title, html, sourceFormSha256 } = renderContractHtmlTemplate(form, templateKey, override);
      const content = sanitizedBody(title, html);
      const now = new Date().toISOString();
      const document: ContractRichBodyDocument = {
        schemaVersion: 1, title, templateKey, sourceFormSha256, ...content,
        ...(previous?.contentSha256 === content.contentSha256 ? this.pdfFields(previous) : EMPTY_PDF),
        revision: scope.version.documentContentRevision + 1,
        generatedAt: now, updatedAt: now, updatedByUserId: actor
      };
      await this.saveContent(tx, scope.version, document, "contract.rich_body.generate");
      return { document, previous, formChangedSinceGenerate: false };
    });
    return this.completeContentWrite(result);
  }

  async save(id: string, actor: string, input: { html: string; title?: string; expectedRevision?: number }) {
    const result = await this.prisma.$transaction(async (tx) => {
      const scope = await this.lockEditable(tx, id, actor);
      const previous = requireDocument(scope.version);
      this.assertRevision(previous, input.expectedRevision);
      const title = input.title?.trim() ?? previous.title;
      if (!title) throw new BadRequestException("请输入合同正文标题");
      const content = sanitizedBody(title, input.html);
      const formChangedSinceGenerate = previous.sourceFormSha256 !== contractHtmlSourceFormSha256(await this.loadForm(tx, scope));
      if (content.contentSha256 === previous.contentSha256) {
        return { document: previous, previous, formChangedSinceGenerate };
      }
      const document = {
        ...previous, ...content, ...EMPTY_PDF, title,
        revision: scope.version.documentContentRevision + 1,
        updatedAt: new Date().toISOString(), updatedByUserId: actor
      };
      await this.saveContent(tx, scope.version, document, "contract.rich_body.save");
      return { document, previous, formChangedSinceGenerate };
    });
    return this.completeContentWrite(result);
  }

  async generatePdf(id: string, actor: string) {
    const { document } = await this.resolvePdf(id, actor, true);
    return publicPdf(document);
  }

  async readPdf(id: string, actor: string) {
    const { document, buffer, contractName } = await this.resolvePdf(id, actor, false);
    await this.audit.record(this.prisma, {
      actorUserId: actor, action: "contract.rich_body.pdf.read", businessType: "contract_version", businessId: id,
      metadata: { revision: document.revision, contentSha256: document.contentSha256 }
    });
    return { buffer, fileName: simpleContractPdfName(contractName, "合同正文") };
  }

  async readCounterpartyScan(id: string, fileId: string, actor: string) {
    return this.prisma.$transaction(async tx => {
      await this.contractRead.assertCanReadVersionFile(tx, id, actor);
      const { version } = await this.loadScope(tx, id);
      const snapshot = recordValue(version.readinessSnapshot);
      if (snapshot.bodySource !== "rich_html_pdf") throw new NotFoundException("未找到本轮乙方盖章回传件");
      const { counterpartySignedFiles } = await assertRichSubmissionFiles(tx, id, snapshot);
      const reference = counterpartySignedFiles.find(file => file.fileId === fileId);
      if (!reference) throw new NotFoundException("未找到本轮乙方盖章回传件");
      const { buffer } = await this.files.getFileBuffer(fileId, tx);
      if (buffer.length !== reference.sizeBytes) throw new ConflictException("乙方盖章回传件校验失败");
      await this.audit.record(tx, {
        actorUserId: actor, action: "contract.rich_body.counterparty_scan.read", businessType: "contract_version",
        businessId: id, metadata: { fileId }
      });
      return { buffer, fileName: reference.originalName, mimeType: reference.mimeType };
    });
  }

  private async resolvePdf(id: string, actor: string, requireWrite: boolean) {
    const snapshot = await this.prisma.$transaction(async (tx) => {
      const scope = await this.loadScope(tx, id);
      if (requireWrite) assertDraft(scope);
      const ownerCanWrite = SIMPLE_EDITABLE_STATUSES.includes(scope.version.status) && !scope.contract.voidedAt &&
        canUseRichBody(scope) && await this.canWrite(tx, scope, actor);
      if (requireWrite && !ownerCanWrite) throw new ForbiddenException("只有具备项目权限的合同经办人可以生成正文 PDF");
      if (!requireWrite) await this.contractRead.assertCanReadVersionFile(tx, id, actor);
      const frozen = recordValue(scope.version.readinessSnapshot);
      const submitted = !SIMPLE_EDITABLE_STATUSES.includes(scope.version.status) && frozen.bodySource === "rich_html_pdf";
      const document = submitted ? readRichBodyDocument(frozen.draftData) : requireDocument(scope.version);
      if (!document || submitted && !document.pdfFileId) throw new ConflictException("本轮冻结的合同正文 PDF 不可读取");
      const cutover = process.env.CONTRACT_CUTOVER_MODE?.trim() || "release-a";
      const persist = requireWrite || (ownerCanWrite && ["release-a", "release-b"].includes(cutover) &&
        !this.freeze.isFrozen("contract") && !this.freeze.isFrozen("files"));
      if (requireWrite) this.freeze.assertCanWrite("files");
      const draft = recordValue(submitted ? frozen.draftData : scope.version.draftData);
      const contractName = simpleText(recordValue(draft[SIMPLE_FORM_KEY]).contractName) ||
        simpleText(draft.contractName) || scope.contract.name || document.title;
      const qualificationFiles = !submitted && Object.hasOwn(draft, SIMPLE_FORM_KEY)
        ? (await readSimpleWorkbenchFiles(tx, id, scope.version.draftData)).qualificationFiles
        : [];
      return { document, persist, submitted, contractName, qualificationFiles };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const { document } = snapshot;
    const clean = sanitizedBody(document.title, document.html);
    if (clean.contentSha256 !== document.contentSha256) {
      throw new ConflictException("合同正文无法核对，请重新保存后再生成 PDF");
    }
    const cached = await this.readCachedPdf(id, document);
    if (cached) {
      if (requireWrite && cached.document.pdfSha256 !== document.pdfSha256) {
        await this.prisma.$transaction(async tx => {
          const { version } = await this.lockEditable(tx, id, actor);
          const current = requireDocument(version);
          if (current.contentSha256 !== document.contentSha256 || current.pdfFileId !== document.pdfFileId) throw contentChanged();
          await tx.contractVersion.update({ where: { id }, data: {
            draftData: this.mergeDocument(version.draftData, { ...current, pdfSha256: cached.document.pdfSha256 })
          } });
        });
      }
      return { ...cached, contractName: snapshot.contractName };
    }
    if (snapshot.submitted) throw new ConflictException("本轮冻结的合同正文 PDF 不可读取");

    const attachments: ContractPdfAttachment[] = [];
    for (const file of snapshot.qualificationFiles) {
      const officeExtension = resolveOfficePreviewExtension(file);
      if (
        (officeExtension === "xls" || officeExtension === "xlsx") &&
        typeof this.files.getOfficePreviewPdfBuffer === "function"
      ) {
        const previewPdf = await this.files.getOfficePreviewPdfBuffer(file.id);
        attachments.push({
          originalName: file.originalName,
          mimeType: file.mimeType,
          buffer: previewPdf,
          preConvertedPdf: true
        });
        continue;
      }
      const stored = await this.files.getFileBuffer(file.id);
      attachments.push({ originalName: file.originalName, mimeType: file.mimeType, buffer: stored.buffer });
    }
    const buffer = attachments.length ? await this.pdf.render(clean.html, attachments) : await this.pdf.render(clean.html);
    if (!snapshot.persist) return { document, buffer, contractName: snapshot.contractName };

    const file = await this.files.uploadPrivateFile({
      originalName: simpleContractPdfName(snapshot.contractName, "合同正文"),
      mimeType: "application/pdf", sizeBytes: buffer.length, uploadedByUserId: actor,
      buffer, contractRichBodyVersionId: id
    });
    let attached: ContractRichBodyDocument;
    try {
      attached = await this.prisma.$transaction(async (tx) => {
        const scope = await this.lockEditable(tx, id, actor);
        const current = requireDocument(scope.version);
        if (current.contentSha256 !== document.contentSha256) throw contentChanged();
        // Another instance may have published this PDF while Chromium was running.
        if (current.pdfFileId !== document.pdfFileId && await this.activePdfFile(tx, id, current)) return current;
        const withPdf = {
          ...current, pdfFileId: file.id, pdfSha256: file.contentSha256,
          pdfFileName: file.originalName, pdfSizeBytes: file.sizeBytes
        };
        await tx.contractVersion.update({
          where: { id }, data: { draftData: this.mergeDocument(scope.version.draftData, withPdf) }
        });
        await this.audit.record(tx, {
          actorUserId: actor, action: "contract.rich_body.pdf", businessType: "contract_version", businessId: id,
          metadata: { revision: withPdf.revision, contentSha256: withPdf.contentSha256, fileId: file.id, fileSha256: file.contentSha256 }
        });
        return withPdf;
      });
    } catch (error) {
      await this.discard(file.id);
      throw error;
    }
    if (attached.pdfFileId !== file.id) {
      await this.discard(file.id);
      const winner = await this.readCachedPdf(id, attached);
      if (!winner) throw contentChanged();
      return { ...winner, contractName: snapshot.contractName };
    }
    if (document.pdfFileId) await this.discard(document.pdfFileId);
    return { document: attached, buffer, contractName: snapshot.contractName };
  }

  private async activePdfFile(tx: Pick<Tx, "fileObject">, versionId: string, doc: ContractRichBodyDocument) {
    if (!doc.pdfFileId) return null;
    const file = await tx.fileObject.findUnique({ where: { id: doc.pdfFileId } });
    return this.isBoundPdf(file, versionId, doc) ? file : null;
  }

  private isBoundPdf(file: FileObject | null, versionId: string, doc: ContractRichBodyDocument) {
    return file?.storageStatus === "active" && file.mimeType === "application/pdf" &&
      file.objectKey.startsWith(contractRichBodyObjectPrefix(versionId)) &&
      file.originalName === doc.pdfFileName && file.sizeBytes === doc.pdfSizeBytes &&
      /^[a-f0-9]{64}$/u.test(file.contentSha256 ?? "") &&
      (file.contentSha256 === doc.pdfSha256 || doc.pdfSha256 === doc.contentSha256);
  }

  private async readCachedPdf(id: string, doc: ContractRichBodyDocument) {
    const file = await this.activePdfFile(this.prisma, id, doc);
    if (!file) return null;
    try {
      const stored = await this.files.getFileBuffer(file.id);
      if (!this.isBoundPdf(stored.file, id, doc) || stored.buffer.length !== file.sizeBytes ||
        createHash("sha256").update(stored.buffer).digest("hex") !== file.contentSha256) return null;
      return { document: { ...doc, pdfSha256: file.contentSha256 }, buffer: stored.buffer };
    } catch {
      this.logger.warn("已生成的合同正文 PDF 无法读取，将重新生成");
      return null;
    }
  }

  private assertRevision(document: ContractRichBodyDocument | null, expected?: number) {
    if (expected !== undefined && expected !== (document?.revision ?? 0)) throw contentChanged();
  }

  private async loadScope(tx: Tx, id: string): Promise<VersionScope> {
    const version = await tx.contractVersion.findUnique({ where: { id } });
    const contract = version ? await tx.contract.findUnique({ where: { id: version.contractId } }) : null;
    if (!version || !contract || version.status === "deleting") throw new NotFoundException("未找到合同版本，请刷新后重试");
    return { version, contract };
  }

  private async canWrite(tx: Tx, { contract }: VersionScope, actor: string) {
    if (contract.ownerUserId !== actor) return false;
    const [visible, roles] = await Promise.all([
      this.visibility.visibleRequestedProjectIdsInTransaction(tx, actor, [contract.projectId]),
      this.visibility.effectiveRoleScopesInTransaction(tx, actor, contract.projectId)
    ]);
    return visible.includes(contract.projectId) &&
      canPerform("contract.create", resolveEffectiveRoleKeys(roles.globalRoleKeys, roles.projectRoleKeys));
  }

  private async lockEditable(tx: Tx, id: string, actor: string) {
    const scope = await this.loadScope(tx, id);
    if (!await this.canWrite(tx, scope, actor)) throw new ForbiddenException("只有具备项目权限的合同经办人可以编辑正文");
    assertDraft(scope);
    const boundary = await lockContractDraftMutationBoundary(tx, id);
    if (!boundary || boundary.formalBlockers.length) throw new ConflictException("合同已有正式业务记录，不能编辑在线正文");
    const locked = await this.loadScope(tx, id);
    assertDraft(locked);
    if (locked.contract.ownerUserId !== actor) throw new ForbiddenException("只有当前合同经办人可以编辑正文");
    return locked;
  }

  private async loadForm(tx: Tx, scope: VersionScope): Promise<ContractHtmlForm> {
    const contractVersionId = scope.version.id;
    const draft = recordValue(scope.version.draftData);
    if (Object.hasOwn(draft, SIMPLE_FORM_KEY)) {
      const [form, project, files] = await Promise.all([
        readSimpleWorkbenchForm(tx, scope.contract, scope.version),
        tx.project.findUnique({ where: { id: scope.contract.projectId }, select: { name: true } }),
        readSimpleWorkbenchFiles(tx, contractVersionId, scope.version.draftData)
      ]);
      const link = recordValue(draft.simpleOriginalContract);
      const originalId = simpleText(link.id);
      const originalEffective = originalId
        ? await readOriginalContractEffectiveAmount(tx, originalId, scope.contract.projectId)
        : null;
      const original = originalId
        ? {
            name: simpleText(link.name) || originalEffective?.name || "",
            code: simpleText(link.code) || originalEffective?.code || "",
            ...(originalEffective
              ? {
                  currentEffectiveAmountYuan: originalEffective.currentEffectiveAmountYuan,
                  isUnlimited: originalEffective.isUnlimited
                }
              : {})
          }
        : undefined;
      return {
        ...scope, projectName: project?.name ?? "", parties: [], bills: [], paymentText: "", paymentStages: [],
        simple: {
          form,
          notionBill: normalizeNotionBill(draft[NOTION_BILL_KEY], form.taxRatePercent),
          qualificationFiles: files.qualificationFiles,
          ...(original ? { original } : {})
        }
      };
    }
    const [project, parties, bills, terms, baseVersion] = await Promise.all([
      tx.project.findUnique({ where: { id: scope.contract.projectId }, select: { name: true } }),
      tx.contractPartySnapshot.findMany({ where: { contractVersionId }, orderBy: [{ roleKey: "asc" }, { displayOrder: "asc" }] }),
      tx.contractBill.findMany({ where: { contractVersionId }, orderBy: { billKey: "asc" } }),
      tx.paymentTermsVersion.findFirst({ where: { contractVersionId }, orderBy: { versionNo: "desc" } }),
      scope.version.baseVersionId ? tx.contractVersion.findFirst({
        where: { id: scope.version.baseVersionId, contractId: scope.contract.id },
        select: { amountCents: true, amountYuan: true, amountLimitType: true }
      }) : null
    ]);
    const [rows, paymentStages] = await Promise.all([
      bills.length ? tx.contractBillRow.findMany({
        where: { contractBillId: { in: bills.map((bill) => bill.id) } },
        orderBy: [{ sortOrder: "asc" }, { rowKey: "asc" }]
      }) : [],
      terms ? tx.paymentTermsStage.findMany({
        where: { paymentTermsVersionId: terms.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }) : []
    ]);
    const byBill = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = byBill.get(row.contractBillId) ?? [];
      group.push(row);
      byBill.set(row.contractBillId, group);
    }
    return {
      ...scope, baseVersion, projectName: project?.name ?? "", parties,
      bills: bills.map((bill) => ({ ...bill, rows: byBill.get(bill.id) ?? [] })),
      paymentText: resolveContractPaymentAgreementText(scope.version, terms) ?? "", paymentStages
    };
  }

  private mergeDocument(draft: Prisma.JsonValue, document: ContractRichBodyDocument) {
    return { ...recordValue(draft), [RICH_BODY_KEY]: { ...document } } as Prisma.InputJsonObject;
  }

  private async saveContent(tx: Tx, version: ContractVersion, document: ContractRichBodyDocument, action: string) {
    await tx.contractVersion.update({
      where: { id: version.id },
      data: {
        draftData: this.mergeDocument(version.draftData, document),
        documentContentRevision: document.revision,
        documentContentFingerprint: document.contentSha256
      }
    });
    await this.audit.record(tx, {
      actorUserId: document.updatedByUserId, action, businessType: "contract_version", businessId: version.id,
      metadata: { revision: document.revision, contentSha256: document.contentSha256, templateKey: document.templateKey }
    });
  }

  private pdfFields({ pdfFileId, pdfSha256, pdfFileName, pdfSizeBytes }: ContractRichBodyDocument) {
    return { pdfFileId, pdfSha256, pdfFileName, pdfSizeBytes };
  }

  private async completeContentWrite(result: {
    document: ContractRichBodyDocument; previous: ContractRichBodyDocument | null; formChangedSinceGenerate: boolean;
  }) {
    const { document, previous, formChangedSinceGenerate } = result;
    if (previous?.pdfFileId && previous.pdfFileId !== document.pdfFileId) await this.discard(previous.pdfFileId);
    return { document, formChangedSinceGenerate };
  }

  private async discard(fileId: string) {
    try {
      await this.files.discardUnlinkedContractRichBodyPdf(fileId);
    } catch {
      this.logger.warn("合同正文 PDF 暂未完成清理");
    }
  }
}
