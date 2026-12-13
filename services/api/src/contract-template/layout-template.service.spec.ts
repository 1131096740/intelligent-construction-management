import PizZip from "pizzip";
import { PrismaService } from "../database/prisma.service";
import { buildSyntheticZip } from "../file/bounded-xlsx.test-support";
import { LayoutTemplateService } from "./layout-template.service";

describe("LayoutTemplateService", () => {
  const audit = { record: jest.fn() };
  const files = { getFileBuffer: jest.fn() };

  beforeEach(() => {
    audit.record.mockReset();
    files.getFileBuffer.mockReset();
    files.getFileBuffer.mockResolvedValue({ buffer: docx("{合同名称}{草稿编号}{文档水印}") });
    process.env.DOC_ALLOWED_FONTS = "Noto Sans CJK SC,宋体,仿宋,黑体";
  });

  afterAll(() => {
    delete process.env.DOC_ALLOWED_FONTS;
  });

  function docx(
    documentXml: string,
    stylesXml = "",
    extraXml: Record<string, string> = {}
  ) {
    const zip = new PizZip();
    const namespace = ' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const namespaced = (xml: string) => /xmlns:w=/.test(xml) ? xml : xml.replace(/<w:[A-Za-z]+/, value => value + namespace);
    let content = documentXml.replace(/^<w:document[^>]*>|<\/w:document>$/g, "");
    if (!content.includes("<w:t")) content = `<w:p><w:r><w:t>${content}</w:t></w:r></w:p>`;
    else if (!/<w:p[ >]/.test(content)) content = `<w:p><w:r>${content}</w:r></w:p>`;
    if (!content.includes("<w:body")) content = `<w:body>${content}</w:body>`;
    zip.file("word/document.xml", `<w:document${namespace}>${content}</w:document>`);
    if (stylesXml) zip.file("word/styles.xml", namespaced(stylesXml));
    for (const [path, xml] of Object.entries(extraXml)) zip.file(path, namespaced(xml));
    return zip.generate({ type: "nodebuffer" });
  }

  // Transition-unit precondition: a confirmation was persisted by the separate
  // real HTTP/Word/worker flow. These cases do not certify source parsing/hash creation.
  function confirmedCoordinates(revision: number) {
    const sourceFileId = "source-file";
    const sourceSha256 = "a".repeat(64);
    const fingerprint = "b".repeat(64);
    return { docxFileId: sourceFileId, placeholderSchema: { sourceMapping: {
      protocolVersion: 1, sourceFileId, sourceSha256, draftRevision: revision, fingerprint, bindings: [],
      confirmation: { sourceFileId, sourceSha256, draftRevision: revision, mappingFingerprint: fingerprint, previewJobId: "confirmed-preview", previewPdfFileId: "file-preview" }
    } } };
  }

  function roleTx(role: string) {
    return {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: role }]) },
      auditLog: { create: jest.fn() }
    };
  }

  it("rejects a non-DOCX source extension", async () => {
    const tx = {
      ...roleTx("contract_director"),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          originalName: "layout.pdf",
          uploadedByUserId: "staff-1"
        })
      },
      contractLayoutTemplate: { create: jest.fn() },
      contractLayoutTemplateVersion: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(
      service.createLayout("staff-1", {
        name: "采购合同",
        contractTypeKey: "procurement",
        docxFileId: "file-1",
        placeholderSchema: { bills: [] }
      })
    ).rejects.toThrow("版式源文件必须是 DOCX 文件");
  });

  it("rejects a DOCX uploaded by another user", async () => {
    const tx = {
      ...roleTx("contract_director"),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          originalName: "layout.docx",
          uploadedByUserId: "other-user"
        })
      },
      contractLayoutTemplate: { create: jest.fn() },
      contractLayoutTemplateVersion: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(
      service.createLayout("staff-1", {
        name: "采购合同",
        contractTypeKey: "procurement",
        docxFileId: "file-1",
        placeholderSchema: { bills: [] }
      })
    ).rejects.toThrow("只能使用本人上传的版式源文件");
    expect(tx.contractLayoutTemplate.create).not.toHaveBeenCalled();
  });

  it("audits create against the layout version", async () => {
    const tx = {
      ...roleTx("contract_director"),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          originalName: "layout.docx",
          uploadedByUserId: "staff-1"
        })
      },
      contractLayoutTemplate: {
        create: jest.fn().mockResolvedValue({ id: "template-1" })
      },
      contractLayoutTemplateVersion: {
        create: jest.fn().mockResolvedValue({ id: "version-1", status: "draft" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await service.createLayout("staff-1", {
      name: "采购合同",
      contractTypeKey: "procurement",
      docxFileId: "file-1",
      placeholderSchema: { bills: [] }
    });

    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        businessType: "contract_layout_template_version",
        businessId: "version-1"
      })
    );
  });

  it("extracts placeholders from word/document.xml", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      draftRevision: 2,
      docxFileId: "file-1",
      placeholderSchema: { bills: [] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const buffer = docx(
      "<w:document>{{contract.name}} {{contract.temporaryCode}} {{document.watermark}}</w:document>"
    );
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-1" }, buffer });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.inspectVersion("version-1", "staff-1");

    expect(files.getFileBuffer).toHaveBeenCalledWith("file-1", tx);
    expect(result.placeholders).toEqual([
      "contract.name",
      "contract.temporaryCode",
      "document.watermark"
    ]);
    expect(result.blockingErrors).toEqual([]);
    expect(result.sourceRevision).toBe(2);
    expect(tx.contractLayoutTemplateVersion.updateMany).toHaveBeenCalledWith({
      where: { id: "version-1", status: "draft", draftRevision: 2 },
      data: expect.objectContaining({ inspectionRevision: 2 })
    });
  });

  it("accepts Chinese business placeholders and bill loops", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      docxFileId: "file-1",
      placeholderSchema: { bills: [{ key: "materials" }] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const buffer = docx(
      "<w:document>{合同名称} {草稿编号} {文档水印} {#材料清单}{名称}{规格}{单位}{数量}{/材料清单}</w:document>"
    );
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-1" }, buffer });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.inspectVersion("version-1", "staff-1");

    expect(result.placeholders).toEqual([
      "contract.name",
      "contract.temporaryCode",
      "document.watermark"
    ]);
    expect(result.hasBillLoop).toBe(true);
    expect(result.unknownPlaceholders).toEqual([]);
    expect(result.blockingErrors).toEqual([]);
  });

  it("reports unknown placeholders", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      docxFileId: "file-1",
      placeholderSchema: { bills: [] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const buffer = docx(
      "<w:document>{{contract.name}} {{contract.temporaryCode}} {{document.watermark}} {{unknown.value}}</w:document>"
    );
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-1" }, buffer });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.inspectVersion("version-1", "staff-1");

    expect(result.unknownPlaceholders).toEqual(["unknown.value"]);
    expect(result.blockingErrors).toContain("Unknown placeholders: unknown.value");
  });

  it("recognizes a Docxtemplater bill loop marker", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      docxFileId: "file-1",
      placeholderSchema: { bills: [{ key: "materials" }] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const buffer = docx(
      "<w:document>{{contract.name}} {{contract.temporaryCode}} {{document.watermark}} {#bill.materials}{itemName}{/bill.materials}</w:document>"
    );
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-1" }, buffer });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.inspectVersion("version-1", "staff-1");

    expect(result.hasBillLoop).toBe(true);
    expect(result.blockingErrors).toEqual([]);
  });

  it("extracts split placeholders and bill loops from visible Word text", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      docxFileId: "file-1",
      placeholderSchema: { bills: [{ key: "materials" }] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const buffer = docx(
      [
        "<w:document><w:body><w:p>",
        "<w:r><w:t>{{contract.</w:t></w:r><w:r><w:t>name}}</w:t></w:r>",
        "<w:r><w:t>{{contract.temporary</w:t></w:r><w:r><w:t>Code}}</w:t></w:r>",
        "<w:r><w:t>{#bill.</w:t></w:r><w:r><w:t>materials}</w:t></w:r>",
        "<w:r><w:t>{/bill.materials}</w:t></w:r>",
        "<w:r><w:t>甲方 &amp; 乙方</w:t></w:r>",
        "</w:p></w:body></w:document>"
      ].join(""),
      "",
      {
        "word/header1.xml":
          "<w:hdr><w:p><w:r><w:t>{{document.water</w:t></w:r><w:r><w:t>mark}}</w:t></w:r></w:p></w:hdr>"
      }
    );
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-1" }, buffer });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.inspectVersion("version-1", "staff-1");

    expect(result.placeholders).toEqual([
      "contract.name",
      "contract.temporaryCode",
      "document.watermark"
    ]);
    expect(result.hasBillLoop).toBe(true);
    expect(result.unknownPlaceholders).toEqual([]);
    expect(result.blockingErrors).toEqual([]);
  });

  it("rejects DOCX target XML that exceeds the inspection limit", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      docxFileId: "file-1",
      placeholderSchema: { bills: [] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const buffer = docx(`<w:document><w:body><w:p><w:r><w:t>${"x".repeat(2_100_000)}</w:t></w:r></w:p></w:body></w:document>`);
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-1" }, buffer });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.inspectVersion("version-1", "staff-1")).rejects.toThrow(
      "合同 DOCX 正文内容过大"
    );
    expect(tx.contractLayoutTemplateVersion.updateMany).not.toHaveBeenCalled();
  });

  it("queues a layout preview with saved sample data", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "draft",
          docxFileId: "source-file", placeholderSchema: { bills: [] },
          draftRevision: 3
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractLayoutPreviewJob: {
        create: jest.fn().mockResolvedValue({ id: "job-1", status: "queued" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);
    const sampleData = { contract: { name: "示例合同" } };

    const result = await service.queuePreview("version-1", "staff-1", sampleData);

    expect(result).toMatchObject({ id: "job-1", status: "queued" });
    expect(files.getFileBuffer).toHaveBeenCalledWith("source-file", tx);
    expect(tx.contractLayoutPreviewJob.create).toHaveBeenCalledWith({
      data: {
        layoutTemplateVersionId: "version-1",
        status: "queued",
        sampleData,
        sourceRevision: 3,
        createdByUserId: "staff-1"
      }
    });
  });

  it("rejects preview queueing after submission", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "version-1", status: "submitted" }),
        updateMany: jest.fn()
      },
      contractLayoutPreviewJob: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.queuePreview("version-1", "staff-1", {})).rejects.toThrow(
      "只有草稿状态的合同版式可以生成预览"
    );
    expect(tx.contractLayoutPreviewJob.create).not.toHaveBeenCalled();
  });

  it("allows contract staff to read the exact published frozen preview", async () => {
    const tx = {
      ...roleTx("contract_staff"),
      contractLayoutTemplateVersion: { findUnique: jest.fn().mockResolvedValue({ id: "version-1", status: "published", draftRevision: 2, previewPdfFileId: "published-sample" }) },
      contractLayoutPreviewJob: {
        findFirst: jest.fn().mockResolvedValue({
          id: "job-1",
          status: "succeeded",
          sourceRevision: 2,
          previewPdfFileId: "published-sample",
          sampleData: { contract: { name: "示例合同" } }
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.getLatestPreview("version-1", "staff-1")).resolves.toMatchObject({
      id: "job-1"
    });
    expect(tx.contractLayoutPreviewJob.findFirst).toHaveBeenCalledWith({
      where: { layoutTemplateVersionId: "version-1" },
      orderBy: { createdAt: "desc" }
    });
  });

  it("allows a contract director to read the latest preview", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: { findUnique: jest.fn().mockResolvedValue({ id: "version-1", status: "published", draftRevision: 2, previewPdfFileId: "published-sample" }) },
      contractLayoutPreviewJob: { findFirst: jest.fn().mockResolvedValue({ id: "job-1" }) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.getLatestPreview("version-1", "director-1")).resolves.toMatchObject({
      id: "job-1"
    });
  });

  it("rejects preview reads without a contract template role", async () => {
    const tx = {
      ...roleTx("finance_staff"),
      contractLayoutPreviewJob: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.getLatestPreview("version-1", "finance-1")).rejects.toThrow(
      "只有合同主管可以维护模板，合同员可选择已发布模板"
    );
    expect(tx.contractLayoutPreviewJob.findFirst).not.toHaveBeenCalled();
  });

  it("rejects submission when inspection belongs to an older draft revision", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "draft",
          ...confirmedCoordinates(4),
          draftRevision: 4,
          inspectionRevision: 3,
          inspectionReport: { blockingErrors: [] }
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.submitVersion("version-1", "staff-1")).rejects.toThrow(
      "版式检查仍有阻断项，请处理后再提交或发布"
    );
    expect(tx.contractLayoutTemplateVersion.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.contractLayoutTemplateVersion.updateMany).toHaveBeenCalledWith({ where: { id: "version-1", status: "draft" }, data: { status: "draft" } });
  });

  it("publishes only when inspection has no blocking errors and the latest preview succeeded", async () => {
    const version = {
      id: "version-1",
      status: "submitted",
      ...confirmedCoordinates(3),
      draftRevision: 3,
      inspectionRevision: 3,
      inspectionReport: { blockingErrors: [] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractLayoutPreviewJob: {
        findFirst: jest.fn().mockResolvedValue({
          id: "job-1",
          status: "succeeded",
          sourceRevision: 3,
          previewPdfFileId: "file-preview"
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await service.publishVersion("version-1", "director-1", "首发");

    expect(tx.contractLayoutPreviewJob.findFirst).toHaveBeenCalledWith({
      where: { layoutTemplateVersionId: "version-1", sourceRevision: 3 },
      orderBy: { createdAt: "desc" }
    });
    expect(tx.contractLayoutTemplateVersion.updateMany).toHaveBeenCalledWith({
      where: { id: "version-1", status: "submitted", draftRevision: 3 },
      data: expect.objectContaining({
        status: "published",
        previewPdfFileId: "file-preview",
        changeSummary: "首发"
      })
    });

    tx.contractLayoutTemplateVersion.findUnique.mockResolvedValue({
      ...version,
      inspectionReport: { blockingErrors: ["Missing required placeholder"] }
    });
    await expect(
      service.publishVersion("version-1", "director-1", "blocked")
    ).rejects.toThrow("版式检查仍有阻断项，请处理后再提交或发布");
  });

  it("rejects publication when the expected status changed concurrently", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "submitted",
          ...confirmedCoordinates(3),
          draftRevision: 3,
          inspectionRevision: 3,
          inspectionReport: { blockingErrors: [] }
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractLayoutPreviewJob: {
        findFirst: jest.fn().mockResolvedValue({
          status: "succeeded",
          previewPdfFileId: "file-preview"
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.publishVersion("version-1", "director-1", "首发")).rejects.toThrow(
      "合同版式状态已变化，请刷新后重试"
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("lists published version details with each layout", async () => {
    const prisma = {
      contractLayoutTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-2",
            layoutTemplateId: "template-1",
            versionNo: 2,
            previewPdfFileId: "preview-2",
            publishedAt: new Date("2026-06-25T00:00:00.000Z")
          }
        ])
      },
      contractLayoutTemplate: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "template-1",
            name: "采购合同",
            contractTypeKey: "procurement",
            createdAt: new Date("2026-06-24T00:00:00.000Z")
          }
        ])
      }
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.listPublishedLayouts("procurement");

    expect(result).toEqual([
      expect.objectContaining({
        id: "template-1",
        name: "采购合同",
        layoutTemplateVersionId: "version-2",
        versionNo: 2,
        previewPdfFileId: "preview-2",
        publishedAt: new Date("2026-06-25T00:00:00.000Z")
      })
    ]);
  });

  it("keeps a published layout immutable", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "published",
          docxFileId: "file-1"
        }),
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.inspectVersion("version-1", "staff-1")).rejects.toThrow(
      "只有草稿状态的合同版式可以检查"
    );
    expect(tx.contractLayoutTemplateVersion.updateMany).not.toHaveBeenCalled();
  });

  it("returns supervisor layout versions newest-first with each current-revision preview", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplate: {
        findUnique: jest.fn().mockResolvedValue({ id: "template-1", name: "采购合同" })
      },
      contractLayoutTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-2", versionNo: 2, status: "draft", draftRevision: 3 },
          { id: "version-1", versionNo: 1, status: "published", draftRevision: 1 }
        ])
      },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      contractGeneratedDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      contractLayoutPreviewJob: {
        findMany: jest.fn().mockResolvedValue([
          { id: "job-2", layoutTemplateVersionId: "version-2", sourceRevision: 3 }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    const result = await service.getLayoutTemplate("template-1", "staff-1");
    expect(result).toEqual({
      template: { id: "template-1", name: "采购合同" },
      versions: [
        expect.objectContaining({ id: "version-2", latestPreview: expect.objectContaining({ id: "job-2" }) }),
        expect.objectContaining({ id: "version-1", latestPreview: null })
      ]
    });
    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({ key: "discard_version", enabled: true })
    );
    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        enabled: false,
        disabledReason: expect.stringContaining("只有已发布的合同版式版本可以风险停用")
      })
    );
    expect(result.versions[1]?.availableActions).toContainEqual(
      expect.objectContaining({ key: "discard_version", enabled: false })
    );
    expect(result.versions[1]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        enabled: true,
        disabledReason: null
      })
    );
    expect(tx.contractLayoutTemplateVersion.findMany).toHaveBeenCalledWith({
      where: { layoutTemplateId: "template-1", status: { not: "discarded" } },
      orderBy: { versionNo: "desc" }
    });
  });

  it("enables the server risk-stop action for a director viewing a published layout", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplate: {
        findUnique: jest.fn().mockResolvedValue({ id: "template-1", name: "采购合同" })
      },
      contractLayoutTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-1", versionNo: 1, status: "published", draftRevision: 1 }
        ])
      },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      contractGeneratedDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      contractLayoutPreviewJob: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new LayoutTemplateService(
      { $transaction: jest.fn(async (callback) => callback(tx)) } as never,
      audit as never,
      files as never
    );

    const result = await service.getLayoutTemplate("template-1", "director-1");

    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        label: "风险停用",
        kind: "danger",
        enabled: true,
        disabledReason: null
      })
    );
  });

  it("stops a published layout only for a director and records the immutable version audit", async () => {
    const version = {
      id: "version-1",
      status: "published",
      stoppedAt: null,
      revokedAt: null
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const service = new LayoutTemplateService(
      { $transaction: jest.fn(async (callback) => callback(tx)) } as never,
      audit as never,
      files as never
    );

    const result = await service.stopVersion("version-1", "director-1");

    expect(result).toMatchObject({ id: "version-1", status: "stopped" });
    expect(tx.contractLayoutTemplateVersion.updateMany).toHaveBeenCalledWith({
      where: { id: "version-1", status: "published" },
      data: {
        status: "stopped",
        stoppedAt: expect.any(Date)
      }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "director-1",
        action: "contract_layout.stopped",
        businessType: "contract_layout_template_version",
        businessId: "version-1"
      })
    );
  });

  it("rejects layout risk-stop for non-directors, non-published versions, and a lost status CAS", async () => {
    const staffTx = {
      ...roleTx("contract_staff"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn(),
        updateMany: jest.fn()
      }
    };
    const staffService = new LayoutTemplateService(
      { $transaction: jest.fn(async (callback) => callback(staffTx)) } as never,
      audit as never,
      files as never
    );
    await expect(
      staffService.stopVersion("version-1", "staff-1")
    ).rejects.toThrow("只有合同主管可以维护模板，合同员可选择已发布模板");
    expect(staffTx.contractLayoutTemplateVersion.findUnique).not.toHaveBeenCalled();

    const draftTx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "draft"
        }),
        updateMany: jest.fn()
      }
    };
    const draftService = new LayoutTemplateService(
      { $transaction: jest.fn(async (callback) => callback(draftTx)) } as never,
      audit as never,
      files as never
    );
    await expect(
      draftService.stopVersion("version-1", "director-1")
    ).rejects.toThrow("只有已发布的合同版式可以停用或撤回");
    expect(draftTx.contractLayoutTemplateVersion.updateMany).not.toHaveBeenCalled();

    const staleTx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "published"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    };
    const staleService = new LayoutTemplateService(
      { $transaction: jest.fn(async (callback) => callback(staleTx)) } as never,
      audit as never,
      files as never
    );
    await expect(
      staleService.stopVersion("version-1", "director-1")
    ).rejects.toThrow("合同版式状态已变化，请刷新后重试");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("updates only the expected draft revision and invalidates old inspection and preview", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      draftRevision: 4,
      docxFileId: "file-old",
      placeholderSchema: { bills: [] }
    };
    const tx = {
      ...roleTx("contract_director"),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-new",
          originalName: "layout-v2.docx",
          uploadedByUserId: "staff-1"
        })
      },
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractLayoutPreviewJob: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(
      service.updateDraftVersion("version-1", "staff-1", {
        expectedRevision: 4,
        docxFileId: "file-new"
      })
    ).resolves.toMatchObject({ draftRevision: 5, docxFileId: "file-new" });
    expect(tx.contractLayoutTemplateVersion.updateMany).toHaveBeenCalledWith({
      where: { id: "version-1", status: "draft", draftRevision: 4 },
      data: expect.objectContaining({
        draftRevision: { increment: 1 },
        docxFileId: "file-new",
        inspectionReport: expect.anything(),
        inspectionRevision: null,
        previewPdfFileId: null
      })
    });
    expect(tx.contractLayoutPreviewJob.updateMany).toHaveBeenCalledWith({
      where: {
        layoutTemplateVersionId: "version-1",
        sourceRevision: 4,
        status: { in: ["queued", "processing", "succeeded"] }
      },
      data: { status: "stale" }
    });
  });

  it("rejects a stale draft save without invalidating current results", async () => {
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          status: "draft",
          draftRevision: 5,
          docxFileId: "file-1",
          placeholderSchema: { bills: [] }
        }),
        updateMany: jest.fn()
      },
      contractLayoutPreviewJob: { updateMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(
      service.updateDraftVersion("version-1", "staff-1", {
        expectedRevision: 4,
        placeholderSchema: { bills: [{ key: "materials" }] }
      })
    ).rejects.toThrow("版式草稿已被更新，请刷新后重试");
    expect(tx.contractLayoutPreviewJob.updateMany).not.toHaveBeenCalled();
  });

  it("permanently removes retired layout discard and revoke methods", () => {
    expect("discardVersion" in LayoutTemplateService.prototype).toBe(false);
    expect("revokeVersion" in LayoutTemplateService.prototype).toBe(false);
  });

  it("rejects DOCX inspection bombs with forged ZIP uncompressedSize headers without trusting _data.uncompressedSize", async () => {
    const version = {
      id: "version-1",
      status: "draft",
      draftRevision: 1,
      docxFileId: "file-bomb",
      placeholderSchema: { bills: [] }
    };
    const tx = {
      ...roleTx("contract_director"),
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;

    // 2.5 MiB word/styles.xml with ZIP header spoofed to 16 bytes uncompressedSize
    const padding = " ".repeat(2_500_000);
    const bomb = buildSyntheticZip([
      {
        name: "word/document.xml",
        content: Buffer.from(
          '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{合同名称}{草稿编号}{文档水印}</w:t></w:r></w:p></w:body></w:document>',
          "utf8"
        )
      },
      {
        name: "word/styles.xml",
        content: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${padding}</w:styles>`,
          "utf8"
        ),
        declaredUncompressedBytes: 16
      }
    ]);
    files.getFileBuffer.mockResolvedValue({ file: { id: "file-bomb" }, buffer: bomb });
    const service = new LayoutTemplateService(prisma, audit as never, files as never);

    await expect(service.inspectVersion("version-1", "staff-1")).rejects.toThrow(
      "Word 模板结构无法安全解析"
    );
    expect(tx.contractLayoutTemplateVersion.updateMany).not.toHaveBeenCalled();

    // Also verify private inspectDocx rejects oversized styles.xml directly when not filtered by source-positions
    const directOversizedStyles = buildSyntheticZip([
      {
        name: "word/document.xml",
        content: Buffer.from(
          '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{合同名称}{草稿编号}{文档水印}</w:t></w:r></w:p></w:body></w:document>',
          "utf8"
        )
      },
      {
        name: "word/styles.xml",
        content: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${padding}</w:styles>`,
          "utf8"
        )
      }
    ]);
    expect(() =>
      (service as unknown as { inspectDocx(buf: Buffer, schema: unknown): unknown }).inspectDocx(
        directOversizedStyles,
        { bills: [] }
      )
    ).toThrow("DOCX 版式内容过大，无法完成检查");
  });
});
