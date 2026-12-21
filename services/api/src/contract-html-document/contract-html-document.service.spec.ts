import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { ContractVersion, Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { ContractHtmlDocumentService } from "./contract-html-document.service";
import { readRichBodyDocument } from "./contract-html-document.types";
import { contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";
import { lockContractDraftMutationBoundary } from "../contract/contract-draft-lifecycle";

jest.mock("../contract/contract-draft-lifecycle", () => ({
  lockContractDraftMutationBoundary: jest.fn(async () => ({ formalBlockers: [] }))
}));

const ID = "e1cefad5-94c9-42d4-87f6-6d745a970c83";
const OWNER = "经办人员";
const PDF = Buffer.from("%PDF-模拟字节");

function fixture() {
  const contract = {
    id: "contract", source: "system", projectId: "project", ownerUserId: OWNER, voidedAt: null,
    name: "钢材采购合同", contractTypeKey: "material_purchase", code: null as string | null, temporaryCode: "暂-001",
    counterparty: "", companyEntityName: ""
  };
  const version = {
    id: ID, contractId: contract.id, status: "draft", versionNo: 1, changeType: "original",
    baseVersionId: null as string | null, changeReason: null as string | null, signingSubjectType: "our_company",
    draftData: { fieldValues: { deliveryLocation: "东区" }, workbenchReferences: {} } as Prisma.JsonValue,
    clauseSnapshot: [], amountCents: 10000n, amountYuan: null, amountLimitType: "capped",
    invoiceType: null, defaultTaxRatePercent: null, taxMode: "single_rate",
    documentContentRevision: 7, documentContentFingerprint: null
  };
  const stored: Record<string, {
    id: string; originalName: string; sizeBytes: number; mimeType: string;
    storageStatus: string; objectKey: string; contentSha256: string;
  }> = {};
  const tx = {
    contractBusinessTemplate: { findUnique: jest.fn(async () => null) },
    contract: { findUnique: jest.fn(async () => ({ ...contract })) },
    contractVersion: {
      findUnique: jest.fn(async () => ({ ...version })),
      findFirst: jest.fn(async () => ({ amountCents: 120000n, amountYuan: null, amountLimitType: "capped" })),
      update: jest.fn(async ({ data }: { data: Partial<ContractVersion> }) => Object.assign(version, data))
    },
    project: { findUnique: jest.fn(async () => ({ name: "施工项目" })) },
    contractPartySnapshot: { findMany: jest.fn(async () => []) },
    contractBill: { findMany: jest.fn(async () => []) },
    paymentTermsVersion: { findFirst: jest.fn(async () => null) },
    fileObject: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => stored[where.id] ?? null) }
  };
  const prisma = { ...tx, $transaction: <Result>(work: (client: typeof tx) => Promise<Result>) => work(tx) };
  const visibility = {
    visibleRequestedProjectIdsInTransaction: jest.fn(async () => ["project"]),
    effectiveRoleScopesInTransaction: jest.fn(async () => ({ globalRoleKeys: [], projectRoleKeys: ["contract_staff"] }))
  };
  const read = { assertCanReadVersionFile: jest.fn<Promise<void>, [unknown, string, string]>().mockResolvedValue(undefined) };
  const audit = { record: jest.fn<Promise<void>, [unknown, { action: string }]>().mockResolvedValue(undefined) };
  const files = {
    uploadPrivateFile: jest.fn(async (input: { originalName: string; sizeBytes: number; mimeType: string; contractRichBodyVersionId: string }) => {
      const id = String(Object.keys(stored).length + 1);
      const file = {
        id, originalName: input.originalName, sizeBytes: input.sizeBytes, mimeType: input.mimeType,
        storageStatus: "active", objectKey: `${contractRichBodyObjectPrefix(input.contractRichBodyVersionId)}${id}.pdf`,
        contentSha256: createHash("sha256").update(PDF).digest("hex")
      };
      stored[id] = file;
      return file;
    }),
    getFileBuffer: jest.fn(async (id: string) => ({ file: stored[id], buffer: PDF })),
    discardUnlinkedContractRichBodyPdf: jest.fn(async (id: string) => { stored[id].storageStatus = "discarded"; })
  };
  const pdf = { render: jest.fn<Promise<Buffer>, [string]>().mockResolvedValue(PDF) };
  const freeze = { isFrozen: jest.fn(() => false), assertCanWrite: jest.fn() };
  const service = new ContractHtmlDocumentService(
    prisma as never, visibility as never, read as never, audit as never, files as never, pdf as never, freeze as never
  );
  return { contract, version, stored, tx, visibility, read, audit, files, pdf, freeze, service };
}

describe("在线合同正文服务", () => {
  beforeEach(() => jest.clearAllMocks());

  it("生成并保存严格清理的正文，保留既有表单字段并同步版本、摘要和审计", async () => {
    const { service, version, audit } = fixture();
    const generated = await service.generate(ID, OWNER, { expectedRevision: 0 });
    expect(generated.document).toMatchObject({ title: "钢材采购合同", templateKey: "material_purchase", revision: 8 });
    const saved = await service.save(ID, OWNER, { html: '<h2 onclick="x()">双方确认</h2><script>secret()</script>', expectedRevision: 8 });
    expect(saved.document).toMatchObject({ html: "<h2>双方确认</h2>", plainTextExcerpt: "双方确认", revision: 9 });
    expect(version.draftData).toMatchObject({ fieldValues: { deliveryLocation: "东区" }, workbenchReferences: {} });
    expect(version.documentContentRevision).toBe(9);
    expect(version.documentContentFingerprint).toBe(saved.document.contentSha256);
    expect(audit.record.mock.calls.map((call) => call[1].action)).toEqual(["contract.rich_body.generate", "contract.rich_body.save"]);
    expect(lockContractDraftMutationBoundary).toHaveBeenCalledTimes(2);

    version.draftData = { ...(version.draftData as object), fieldValues: { deliveryLocation: "西区" } };
    expect(await service.get(ID, OWNER)).toMatchObject({ formChangedSinceGenerate: true });
    await expect(service.save(ID, OWNER, { html: "<p>改动</p>", expectedRevision: 8 })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.save(ID, OWNER, { html: "<p>&nbsp;</p>", expectedRevision: 9 })).rejects.toThrow("请输入合同正文");
    expect(version.documentContentRevision).toBe(9);
  });

  it.each(["change", "supplement"])("从 %s 草稿生成补充协议并保存、生成和读取 PDF", async changeType => {
    const { service, version, contract, tx } = fixture();
    Object.assign(version, { changeType, versionNo: 2, changeReason: "调整钢筋数量", baseVersionId: "base", amountCents: 200000n });
    contract.code = "HT-001";
    expect(await service.get(ID, OWNER)).toMatchObject({ canEdit: true, recommendedTemplateKey: "change_supplement" });
    const { document } = await service.generate(ID, OWNER, { expectedRevision: 0 });
    expect(document.templateKey).toBe("change_supplement");
    for (const value of ["HT-001", "钢材采购合同", "调整钢筋数量", "变更前金额", "壹仟贰佰元整", "变更后金额", "贰仟元整", "甲方盖章", "乙方盖章"]) {
      expect(document.html).toContain(value);
    }
    expect(tx.contractVersion.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "base", contractId: contract.id } }));
    const saved = await service.save(ID, OWNER, { html: document.html + "<p>调整后的交货期限</p>", expectedRevision: document.revision });
    expect(saved.document.html).toContain("调整后的交货期限");
    expect(await service.generatePdf(ID, OWNER)).toMatchObject({ revision: saved.document.revision, fileName: "《钢材采购合同》-合同正文.pdf" });
    expect(await service.readPdf(ID, OWNER)).toEqual({ fileName: "《钢材采购合同》-合同正文.pdf", buffer: PDF });
  });

  it.each(["affiliate", "upward"])("保留 %s 新签草稿的在线正文权限", async subject => {
    const { service, version } = fixture();
    version.signingSubjectType = subject;
    expect(await service.get(ID, OWNER)).toMatchObject({ canEdit: true });
    expect((await service.generate(ID, OWNER, {})).document.templateKey).toBe("material_purchase");
    await expect(service.generatePdf(ID, OWNER)).resolves.toMatchObject({ fileName: "《钢材采购合同》-合同正文.pdf" });
  });

  it("经办权限和草稿状态同时成立才允许修改或生成", async () => {
    const { service, version, visibility } = fixture();
    await service.generate(ID, OWNER, {});
    await expect(service.generate(ID, "其他人员", {})).rejects.toBeInstanceOf(ForbiddenException);
    visibility.visibleRequestedProjectIdsInTransaction.mockResolvedValueOnce([]);
    await expect(service.save(ID, OWNER, { html: "<p>改动</p>" })).rejects.toBeInstanceOf(ForbiddenException);
    version.status = "in_approval";
    await expect(service.save(ID, OWNER, { html: "<p>改动</p>" })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.generatePdf(ID, OWNER)).rejects.toBeInstanceOf(ConflictException);
    expect(await service.get(ID, OWNER)).toMatchObject({ canEdit: false, contractStatus: "in_approval" });
  });

  it("复用当前正文的私有文件，正文改动时失效，并从冻结正文读取", async () => {
    const { service, version, files, audit, pdf, read } = fixture();
    await service.generate(ID, OWNER, {});
    const first = await service.generatePdf(ID, OWNER);
    expect(first).toMatchObject({ pdfFileId: "1", pdfSha256: createHash("sha256").update(PDF).digest("hex"), revision: 8 });
    expect(await service.generatePdf(ID, OWNER)).toEqual(first);
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(pdf.render).toHaveBeenCalledTimes(1);

    await service.save(ID, OWNER, { html: "<p>定稿正文</p>", expectedRevision: 8 });
    expect(readRichBodyDocument(version.draftData)?.pdfFileId).toBeNull();
    expect(files.discardUnlinkedContractRichBodyPdf).toHaveBeenCalledWith("1");
    const next = await service.readPdf(ID, OWNER);
    expect(next).toEqual({ fileName: "《钢材采购合同》-合同正文.pdf", buffer: PDF });
    expect(readRichBodyDocument(version.draftData)?.pdfFileId).toBe("2");

    version.status = "effective";
    expect(await service.readPdf(ID, "有权查看的财务人员")).toEqual(next);
    expect(read.assertCanReadVersionFile).toHaveBeenLastCalledWith(expect.anything(), ID, "有权查看的财务人员");
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(2);
    expect(audit.record.mock.calls.map((call) => call[1].action)).toEqual([
      "contract.rich_body.generate", "contract.rich_body.pdf", "contract.rich_body.save",
      "contract.rich_body.pdf", "contract.rich_body.pdf.read", "contract.rich_body.pdf.read"
    ]);
    read.assertCanReadVersionFile.mockRejectedValueOnce(new ForbiddenException());
    await expect(service.readPdf(ID, "无权人员")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("读取旧缓存时返回真实 PDF 字节摘要，复用原私有文件", async () => {
    const { service, version, files } = fixture();
    await service.generate(ID, OWNER, {});
    const pdf = await service.generatePdf(ID, OWNER);
    version.draftData = {
      ...version.draftData as Prisma.JsonObject,
      richBodyDocument: { ...readRichBodyDocument(version.draftData)!, pdfSha256: pdf.contentSha256 }
    };
    expect(await service.generatePdf(ID, OWNER)).toEqual(pdf);
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
  });

  it("正文在打印期间变化时不绑定旧文件，冻结后的首次读取不改写合同", async () => {
    const { service, version, files, pdf } = fixture();
    await service.generate(ID, OWNER, {});
    pdf.render.mockImplementationOnce(async () => {
      await service.save(ID, OWNER, { html: "<p>打印期间保存的新内容</p>" });
      return PDF;
    });
    await expect(service.generatePdf(ID, OWNER)).rejects.toBeInstanceOf(ConflictException);
    expect(files.discardUnlinkedContractRichBodyPdf).toHaveBeenCalledWith("1");
    expect(readRichBodyDocument(version.draftData)?.pdfFileId).toBeNull();
    version.status = "effective";
    await service.readPdf(ID, OWNER);
    expect(pdf.render).toHaveBeenLastCalledWith("<p>打印期间保存的新内容</p>");
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
  });

  it("拼入 Excel 资质附件时优先复用 getOfficePreviewPdfBuffer 预览缓存", async () => {
    const { service, version, tx, files, pdf } = fixture();
    const excelFileId = "f2a4b6c8-1111-4222-8333-444455556666";
    const previewPdf = Buffer.from("%PDF-preview-cache");
    const getOfficePreviewPdfBuffer = jest.fn(async () => previewPdf);
    (files as unknown as { getOfficePreviewPdfBuffer: jest.Mock }).getOfficePreviewPdfBuffer = getOfficePreviewPdfBuffer;
    (tx.fileObject as unknown as { findMany: jest.Mock }).findMany = jest.fn(async () => [
      {
        id: excelFileId,
        originalName: "报价清单.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 1234,
        contentSha256: "a".repeat(64),
        objectKey: `uploads/contract-qualification/${ID}/quote.xlsx`
      }
    ]);
    (tx as unknown as { contractDraftAttachment: { findMany: jest.Mock } }).contractDraftAttachment = {
      findMany: jest.fn(async () => [])
    };
    (tx as unknown as { contractFormalFile: { findMany: jest.Mock } }).contractFormalFile = {
      findMany: jest.fn(async () => [])
    };
    version.draftData = {
      simpleForm: { contractName: "钢材采购合同", taxRatePercent: 13 },
      simpleQualificationFileIds: [excelFileId]
    };

    await service.generate(ID, OWNER, {});
    await service.generatePdf(ID, OWNER);

    expect(getOfficePreviewPdfBuffer).toHaveBeenCalledWith(excelFileId);
    expect(files.getFileBuffer).not.toHaveBeenCalledWith(excelFileId);
    expect(pdf.render).toHaveBeenCalledWith(
      expect.any(String),
      [
        {
          originalName: "报价清单.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: previewPdf,
          preConvertedPdf: true
        }
      ]
    );
  });
});
