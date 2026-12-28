import { BadRequestException, ForbiddenException } from "@nestjs/common";
import PizZip from "pizzip";
import { watermarkApprovalPdf } from "../approval/approval-pdf-watermark";
import { contractQualificationObjectPrefix } from "../file/contract-rich-body-file";
import { ArchiveBundleService } from "./archive-bundle.service";
import { ArchiveController } from "./archive.controller";

jest.mock("../approval/approval-pdf-watermark");

function fixture() {
  jest.mocked(watermarkApprovalPdf).mockResolvedValue(Buffer.from("PDF"));
  const contract = { id: "contract-a", projectId: "project-a", code: "HT-01", name: "施工合同", temporaryCode: null };
  const project = { id: "project-a", code: "XM-01", name: "东区项目" };
  const file = (id: string, originalName = id) => ({
    id, originalName, storageStatus: "active", mimeType: "application/pdf",
    sizeBytes: 3, contentSha256: "sha"
  });
  const objects = new Map([
    ["word", file("word", "正文.pdf")],
    ["scan", file("scan", "乙方回传.pdf")],
    ["signed-a", file("signed-a", "../\\归档.pdf")],
    ["signed-b", file("signed-b", "../\\归档.pdf")],
    ["approval", file("approval", "审批单.pdf")],
    ["settlement-file", file("settlement-file", "结算.pdf")],
    ["settlement-pdf", file("settlement-pdf", "结算归档.pdf")],
    ["voucher", file("voucher", "付款.pdf")],
    ["expense", file("expense", "发票附件.pdf")],
    ["invoice", file("invoice", "采购发票.pdf")],
    ["inactive", { ...file("inactive"), storageStatus: "discarded" }]
  ]);
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "归档员" }) },
    contract: { findUnique: jest.fn().mockResolvedValue(contract), findMany: jest.fn().mockResolvedValue([contract]) },
    project: { findUnique: jest.fn().mockResolvedValue(project) },
    contractVersion: {
      findMany: jest.fn().mockResolvedValue([{ id: "version-a", draftData: {}, readinessSnapshot: {} }])
    },
    contractGeneratedDocument: { findFirst: jest.fn().mockResolvedValue({ pdfFileId: "word" }) },
    contractFormalFile: { findMany: jest.fn().mockResolvedValue([{ fileId: "scan", contentSha256: "sha" }]) },
    contractArchiveFile: { findMany: jest.fn().mockResolvedValue([
      { id: "old", contractVersionId: "version-a", archiveProtocolVersion: 1, fileId: "signed-a" },
      { id: "new", contractVersionId: "version-a", archiveProtocolVersion: 2, fileId: null }
    ]) },
    contractArchiveEvidenceFile: { findMany: jest.fn().mockResolvedValue([
      { archiveFileId: "new", contractVersionId: "version-a", fileId: "signed-b", mimeType: "application/pdf", sizeBytes: 3, contentSha256: "sha" },
      { archiveFileId: "new", contractVersionId: "other-version", fileId: "other-project-file" }
    ]) },
    approvalInstance: { findMany: jest.fn().mockImplementation(({ where }) => Promise.resolve(
      where.businessType === "contract_version" ? [{ id: "round-a", status: "approved", businessId: "version-a" }] : []
    )) },
    pdfDocument: { findMany: jest.fn().mockImplementation(({ where }) => Promise.resolve(
      where.businessType === "contract_version" ? [{ fileId: "approval", approvalInstanceId: "round-a", businessId: "version-a" }] : []
    )) },
    settlement: { findMany: jest.fn().mockResolvedValue([{ id: "settlement-a" }]) },
    settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([{ fileId: "settlement-file" }]) },
    settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
    signedContractSettlementAttachment: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "payment-a" }]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([{ id: "execution-a", voucherFileId: "voucher" }]) },
    registeredPaymentVoucher: { findUnique: jest.fn() },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([{ id: "expense-a" }]) },
    expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([{ fileId: "expense" }]) },
    expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
    projectExpenseExecution: { findMany: jest.fn().mockResolvedValue([]) },
    archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
    invoiceRecord: { findMany: jest.fn().mockResolvedValue([{ fileId: "invoice" }]) },
    spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementReceipt: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
    fileObject: { findUnique: jest.fn().mockImplementation(({ where }) => Promise.resolve(objects.get(where.id))) }
  };
  const visibility = {
    visibleProjectIds: jest.fn().mockResolvedValue([project.id]),
    effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["contract_staff"] })
  };
  const files = {
    assertCanDownloadFileById: jest.fn(),
    assertCanDownloadApprovalFormByBusiness: jest.fn(),
    getFileBuffer: jest.fn(async (id: string) => ({ file: objects.get(id), buffer: Buffer.from("PDF") }))
  };
  const audit = { record: jest.fn() };
  const service = new ArchiveBundleService(
    prisma as never, visibility as never, files as never, audit as never,
    { assertCanReadVersionFile: jest.fn() } as never, {} as never
  );
  return { service, contract, project, prisma, visibility, files, audit, file, objects };
}

describe("ArchiveBundleService", () => {
  it("checks bundle permission for the requested scope without reading files or recording a download", async () => {
    const { service, contract, project, visibility, files, audit } = fixture();
    await expect(service.getDownloadCapability("contract", contract.id, "actor")).resolves.toEqual({ canDownload: true });
    await expect(service.getDownloadCapability("project", project.id, "actor")).resolves.toEqual({ canDownload: true });
    await expect(service.getDownloadCapability("project", "another-project", "actor")).rejects.toBeInstanceOf(ForbiddenException);
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] });
    await expect(service.getDownloadCapability("contract", contract.id, "actor")).rejects.toBeInstanceOf(ForbiddenException);
    expect(files.getFileBuffer).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("exports frozen version-bound qualifications in both bundle scopes", async () => {
    const { service, contract, project, prisma, file, objects, files } = fixture();
    objects.set("qualification", { ...file("qualification", "营业材料.pdf"),
      ...{ objectKey: contractQualificationObjectPrefix("version-a") + "supplied.pdf" } });
    objects.set("foreign", { ...file("foreign", "跨合同.pdf"),
      ...{ objectKey: contractQualificationObjectPrefix("version-b") + "foreign.pdf" } });
    prisma.contractVersion.findMany.mockResolvedValue([{ id: "version-a",
      draftData: { simpleQualificationFileIds: ["different"] },
      readinessSnapshot: {
        bodySource: "rich_html_pdf", draftData: { simpleQualificationFileIds: ["qualification", "foreign"] },
        qualificationFiles: ["qualification", "foreign"].map(fileId => ({ fileId, mimeType: "application/pdf", sizeBytes: 3, contentSha256: "sha" }))
      }
    }]);
    const contractArchive = await service.downloadContract(contract.id, "actor");
    const projectArchive = await service.downloadProject(project.id, "actor");
    expect(new PizZip(contractArchive.buffer).file("04-资质与参考附件/营业材料.pdf")).not.toBeNull();
    expect(new PizZip(projectArchive.buffer).file("01-合同档案/HT-01-施工合同/04-资质与参考附件/营业材料.pdf")).not.toBeNull();
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("foreign");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("different");
  });

  it("returns both bundles as private ZIP attachments with their UTF-8 names", async () => {
    const { service, contract, project } = fixture();
    const controller = new ArchiveController({} as never, {} as never, service);
    const actor = { id: "actor", name: "归档员", phone: null };
    const response = { set: jest.fn() };
    const contractZip = await controller.downloadContractBundle(contract.id, actor, response);
    expect(response.set).toHaveBeenLastCalledWith(expect.objectContaining({
      "Content-Type": "application/zip", "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("合同档案-HT-01.zip")}`
    }));
    const projectZip = await controller.downloadProjectBundle(project.id, actor, response);
    expect(response.set).toHaveBeenLastCalledWith(expect.objectContaining({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("项目档案-XM-01.zip")}`
    }));
    for (const [download, manifestName] of [[contractZip, "档案清单.json"], [projectZip, "项目档案清单.json"]] as const) {
      const chunks: Buffer[] = [];
      for await (const chunk of download.getStream()) chunks.push(chunk);
      expect(new PizZip(Buffer.concat(chunks)).file(manifestName)).not.toBeNull();
    }
  });

  it("writes readable contract ZIP bytes, deduplicates paths, and reports skipped records", async () => {
    const { service, contract, prisma, files, audit } = fixture();
    prisma.contractFormalFile.findMany.mockResolvedValue([
      { fileId: "scan", contentSha256: "sha" }, { fileId: "inactive" }, { fileId: "missing" }
    ]);
    files.assertCanDownloadFileById.mockImplementation(async (id: string) => {
      if (id === "voucher") throw new ForbiddenException();
    });
    const bundle = await service.downloadContract(contract.id, "actor");
    expect(bundle.fileName).toBe("合同档案-HT-01.zip");
    const zip = new PizZip(bundle.buffer);
    const manifest = JSON.parse(zip.file("档案清单.json")!.asText());
    expect(manifest.contract).toEqual(contract);
    expect(manifest.included.map(({ path }: { path: string }) => path)).toEqual([
      "01-合同正文/正文.pdf", "02-乙方盖章回传件/乙方回传.pdf",
      "03-双方盖章归档件/___归档.pdf", "03-双方盖章归档件/___归档 (2).pdf",
      "04-合同审批单/审批单.pdf", "05-关联结算与付款凭证/结算.pdf"
    ]);
    expect(zip.file("03-双方盖章归档件/___归档.pdf")!.asText()).toBe("PDF");
    expect(manifest.skipped).toHaveLength(4);
    expect(watermarkApprovalPdf).toHaveBeenCalledWith(
      Buffer.from("PDF"),
      expect.arrayContaining(["归档员", "建工智管·内部机密"])
    );
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("inactive");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("voucher");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("other-project-file");
    expect(audit.record).toHaveBeenCalledWith(prisma, {
      actorUserId: "actor", action: "archive.bundle.download", businessType: "contract", businessId: contract.id,
      metadata: { fileCount: 6, totalBytes: 18 }
    });
  });

  it("groups project records by business and scopes settlement, payment and invoice reads", async () => {
    const { service, project, prisma } = fixture();
    prisma.archiveRecord.findMany.mockImplementation(async ({ where }) =>
      where.businessType === "settlement" ? [{ fileId: "settlement-pdf" }] : []
    );
    const bundle = await service.downloadProject(project.id, "actor");
    const zip = new PizZip(bundle.buffer);
    expect(bundle.fileName).toBe("项目档案-XM-01.zip");
    expect(zip.file("01-合同档案/HT-01-施工合同/01-合同正文/正文.pdf")).not.toBeNull();
    expect(zip.file("02-结算资料/结算.pdf")).not.toBeNull();
    expect(zip.file("02-结算资料/结算归档.pdf")).not.toBeNull();
    expect(zip.file("03-付款凭证/付款.pdf")).not.toBeNull();
    expect(zip.file("04-费用报销/发票附件.pdf")).not.toBeNull();
    expect(zip.file("05-发票与零星采购/采购发票.pdf")).not.toBeNull();
    expect(JSON.parse(zip.file("项目档案清单.json")!.asText()).project).toEqual(project);
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ projectId: project.id }) }));
    expect(prisma.settlement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ projectId: project.id }) }));
    expect(prisma.invoiceRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ projectId: project.id }) }));
  });

  it.each(["inactive", "invisible", "unqualified"])("rejects %s access before reading sensitive records", async (reason) => {
    const { service, contract, project, prisma, visibility, files, audit } = fixture();
    if (reason === "inactive") prisma.user.findUnique.mockResolvedValue({ isActive: false });
    if (reason === "invisible") visibility.visibleProjectIds.mockResolvedValue(["another-project"]);
    if (reason === "unqualified") visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] });
    await expect(service.downloadProject(project.id, "actor")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.downloadContract(contract.id, "actor")).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.contractVersion.findMany).not.toHaveBeenCalled();
    expect(files.getFileBuffer).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects an entirely unreadable export without recording a download", async () => {
    const { service, contract, files, audit } = fixture();
    files.getFileBuffer.mockRejectedValue(new Error("storage unavailable"));
    await expect(service.downloadContract(contract.id, "actor")).rejects.toThrow("当前暂无可打包下载的归档资料");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects a file that would exceed the byte limit before fetching it", async () => {
    const { service, contract, objects, file, files, audit } = fixture();
    objects.set("word", { ...file("word"), sizeBytes: 150 * 1024 * 1024 + 1 });
    await expect(service.downloadContract(contract.id, "actor")).rejects.toThrow("档案超过 150 MB");
    expect(files.getFileBuffer).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects a 201st downloadable file without reading its bytes or recording a download", async () => {
    const { service, contract, prisma, objects, file, files, audit } = fixture();
    prisma.contractFormalFile.findMany.mockResolvedValue(
      Array.from({ length: 201 }, (_, index) => {
        const fileId = `scan-${index}`;
        objects.set(fileId, file(fileId));
        return { fileId };
      })
    );
    await expect(service.downloadContract(contract.id, "actor")).rejects.toBeInstanceOf(BadRequestException);
    expect(files.getFileBuffer).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("includes only confirmed signed_change_appendix files in deterministic order across contract and project bundles", async () => {
    const { service, contract, project, prisma, objects, file, files } = fixture();
    objects.set("appendix-1", file("appendix-1", "第1号补充协议.pdf"));
    objects.set("appendix-2", file("appendix-2", "第2号补充协议.pdf"));
    objects.set("appendix-pending", file("appendix-pending", "待复核补充协议.pdf"));
    objects.set("appendix-rejected", file("appendix-rejected", "已驳回补充协议.pdf"));
    objects.set("appendix-invalidated", file("appendix-invalidated", "已失效补充协议.pdf"));
    objects.set("appendix-tampered", { ...file("appendix-tampered", "哈希不一致补充协议.pdf"), contentSha256: "other-sha" });

    // Intentionally return mixed statuses and unsorted timestamps to verify both query shape and JS defense-in-depth
    prisma.contractFormalFile.findMany.mockResolvedValue([
      {
        id: "ff-scan",
        purpose: "counterparty_signed",
        fileId: "scan",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: null,
        confirmedAt: null,
        confirmedByUserId: null,
        createdAt: new Date("2026-11-01T00:00:00.000Z")
      },
      {
        id: "ff-appendix-2",
        purpose: "signed_change_appendix",
        fileId: "appendix-2",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: null,
        confirmedAt: new Date("2026-11-20T00:00:00.000Z"),
        confirmedByUserId: "director-1",
        createdAt: new Date("2026-11-19T00:00:00.000Z")
      },
      {
        id: "ff-appendix-1",
        purpose: "signed_change_appendix",
        fileId: "appendix-1",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: null,
        confirmedAt: new Date("2026-11-10T00:00:00.000Z"),
        confirmedByUserId: "director-1",
        createdAt: new Date("2026-11-09T00:00:00.000Z")
      },
      {
        id: "ff-pending",
        purpose: "signed_change_appendix",
        fileId: "appendix-pending",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: null,
        confirmedAt: null,
        confirmedByUserId: null,
        createdAt: new Date("2026-11-21T00:00:00.000Z")
      },
      {
        id: "ff-rejected",
        purpose: "signed_change_appendix",
        fileId: "appendix-rejected",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: null,
        confirmedAt: null,
        confirmedByUserId: "director-1",
        createdAt: new Date("2026-11-22T00:00:00.000Z")
      },
      {
        id: "ff-invalidated",
        purpose: "signed_change_appendix",
        fileId: "appendix-invalidated",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: new Date("2026-11-23T00:00:00.000Z"),
        confirmedAt: new Date("2026-11-22T12:00:00.000Z"),
        confirmedByUserId: "director-1",
        createdAt: new Date("2026-11-22T00:00:00.000Z")
      },
      {
        id: "ff-tampered",
        purpose: "signed_change_appendix",
        fileId: "appendix-tampered",
        contentSha256: "sha",
        status: "active",
        invalidatedAt: null,
        confirmedAt: new Date("2026-11-25T00:00:00.000Z"),
        confirmedByUserId: "director-1",
        createdAt: new Date("2026-11-24T00:00:00.000Z")
      }
    ]);

    const contractBundle = await service.downloadContract(contract.id, "actor");
    const contractZip = new PizZip(contractBundle.buffer);
    const manifest = JSON.parse(contractZip.file("档案清单.json")!.asText());
    const signedEntries = manifest.included
      .map(({ path }: { path: string }) => path)
      .filter((entry: string) => entry.startsWith("03-双方盖章归档件/"));

    expect(prisma.contractFormalFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "active",
          invalidatedAt: null,
          OR: expect.arrayContaining([
            { purpose: "counterparty_signed" },
            {
              purpose: "signed_change_appendix",
              confirmedAt: { not: null },
              confirmedByUserId: { not: null }
            }
          ])
        })
      })
    );
    expect(signedEntries).toEqual([
      "03-双方盖章归档件/___归档.pdf",
      "03-双方盖章归档件/___归档 (2).pdf",
      "03-双方盖章归档件/第1号补充协议.pdf",
      "03-双方盖章归档件/第2号补充协议.pdf"
    ]);
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("appendix-pending");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("appendix-rejected");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("appendix-invalidated");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("appendix-tampered");

    const projectBundle = await service.downloadProject(project.id, "actor");
    const projectZip = new PizZip(projectBundle.buffer);
    expect(projectZip.file("01-合同档案/HT-01-施工合同/03-双方盖章归档件/第1号补充协议.pdf")).not.toBeNull();
    expect(projectZip.file("01-合同档案/HT-01-施工合同/03-双方盖章归档件/第2号补充协议.pdf")).not.toBeNull();
    expect(projectZip.file("01-合同档案/HT-01-施工合同/03-双方盖章归档件/待复核补充协议.pdf")).toBeNull();
  });

  it("records archive.bundle.download audit BEFORE streaming bytes and destroys streams cleanly on early client abort", async () => {
    const { service, contract, prisma, audit } = fixture();
    const abortController = new AbortController();

    const streamed = await service.streamContract(contract.id, "actor", {
      signal: abortController.signal
    });

    // Audit MUST already be persisted before the client reads even 1 byte!
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(prisma, {
      actorUserId: "actor",
      action: "archive.bundle.download",
      businessType: "contract",
      businessId: contract.id,
      metadata: { fileCount: 7, totalBytes: 21 }
    });

    // Client disconnects immediately before finishing the archive
    const streamError = new Promise<unknown>((resolve) => {
      streamed.stream.once("error", resolve);
      streamed.stream.once("close", () => resolve(null));
    });
    abortController.abort();
    streamed.stream.destroy();
    await streamError;
  });

  it("excludes unsubmitted private draft contract names and temporary codes from project bundle ZIP manifest (P1-10)", async () => {
    const { service, contract, project, prisma } = fixture();
    const draftContract = {
      id: "contract-draft-secret",
      projectId: project.id,
      code: null,
      temporaryCode: "TMP-SECRET-DRAFT-001",
      name: "机密未提交私人草稿合同"
    };
    prisma.contract.findMany.mockResolvedValue([contract, draftContract]);
    prisma.contractVersion.findMany.mockImplementation(async ({ where }: { where: { contractId: string } }) =>
      where.contractId === contract.id
        ? [{ id: "version-a", draftData: {}, readinessSnapshot: {} }]
        : []
    );

    const bundle = await service.downloadProject(project.id, "actor");
    const zip = new PizZip(bundle.buffer);
    const allEntryNames = Object.keys(zip.files);
    const manifestText = zip.file("项目档案清单.json")!.asText();

    expect(allEntryNames.some((entry) => entry.includes("HT-01-施工合同"))).toBe(true);
    expect(allEntryNames.some((entry) => entry.includes("TMP-SECRET-DRAFT-001"))).toBe(false);
    expect(allEntryNames.some((entry) => entry.includes("机密未提交私人草稿合同"))).toBe(false);
    expect(manifestText).not.toContain("TMP-SECRET-DRAFT-001");
    expect(manifestText).not.toContain("机密未提交私人草稿合同");
  });

  it("excludes reversed expenseClaimPaymentExecution vouchers and unpaid claim ArchiveRecords from project archive ZIP while keeping confirmed vouchers", async () => {
    const { service, project, prisma, objects, file, files } = fixture();
    objects.set("voucher-confirmed", file("voucher-confirmed", "已生效报销凭证.pdf"));
    objects.set("voucher-batch-confirmed", file("voucher-batch-confirmed", "已生效批量报销凭证.pdf"));
    objects.set("voucher-reversed", file("voucher-reversed", "已冲销报销凭证.pdf"));
    objects.set("voucher-batch-reversed", file("voucher-batch-reversed", "已冲销批量报销凭证.pdf"));
    objects.set("final-pdf-paid", file("final-pdf-paid", "已付讫报销归档单.pdf"));
    objects.set("final-pdf-reversed-stale", file("final-pdf-reversed-stale", "待付残留旧归档单.pdf"));

    prisma.expenseClaim.findMany.mockResolvedValue([
      { id: "expense-paid", status: "paid" },
      { id: "expense-reversed", status: "approved_pending_payment" }
    ]);
    // Return mixed confirmed + reversed executions to verify both DB where clause and JS defense-in-depth
    prisma.expenseClaimPaymentExecution.findMany.mockResolvedValue([
      { status: "confirmed", voucherFileId: "voucher-confirmed", paymentBatch: null },
      { status: "confirmed", voucherFileId: null, paymentBatch: { voucherFileId: "voucher-batch-confirmed" } },
      { status: "reversed", voucherFileId: "voucher-reversed", paymentBatch: null },
      { status: "reversed", voucherFileId: null, paymentBatch: { voucherFileId: "voucher-batch-reversed" } }
    ]);
    prisma.archiveRecord.findMany.mockImplementation(async ({ where }: { where?: { OR?: Array<{ businessType: string; businessId?: { in?: string[] } }> } }) => {
      const expenseClause = where?.OR?.find((clause) => clause.businessType === "expense_claim");
      const allowedIds = expenseClause?.businessId?.in ?? [];
      const rows = [
        { businessId: "expense-paid", fileId: "final-pdf-paid" },
        { businessId: "expense-reversed", fileId: "final-pdf-reversed-stale" }
      ];
      return rows.filter((row) => allowedIds.includes(row.businessId)).map(({ fileId }) => ({ fileId }));
    });

    const bundle = await service.downloadProject(project.id, "actor");
    const zip = new PizZip(bundle.buffer);

    expect(prisma.expenseClaimPaymentExecution.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { expenseClaimId: { in: ["expense-paid", "expense-reversed"] }, status: "confirmed" }
      })
    );
    expect(prisma.archiveRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: expect.arrayContaining([
            { businessType: "expense_claim", businessId: { in: ["expense-paid"] } }
          ])
        }
      })
    );

    expect(zip.file("04-费用报销/已生效报销凭证.pdf")).not.toBeNull();
    expect(zip.file("04-费用报销/已生效批量报销凭证.pdf")).not.toBeNull();
    expect(zip.file("04-费用报销/已付讫报销归档单.pdf")).not.toBeNull();
    expect(zip.file("04-费用报销/已冲销报销凭证.pdf")).toBeNull();
    expect(zip.file("04-费用报销/已冲销批量报销凭证.pdf")).toBeNull();
    expect(zip.file("04-费用报销/待付残留旧归档单.pdf")).toBeNull();

    expect(files.getFileBuffer).not.toHaveBeenCalledWith("voucher-reversed");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("voucher-batch-reversed");
    expect(files.getFileBuffer).not.toHaveBeenCalledWith("final-pdf-reversed-stale");
  });
});
