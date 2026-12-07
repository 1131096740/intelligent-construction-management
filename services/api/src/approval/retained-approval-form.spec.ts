import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { ApprovalFormService } from "./approval-form.service";
import { retainedApprovalSummary } from "./retained-approval-summary";

async function makeBlankPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

describe("ApprovalFormService.readRetainedForm & retainedApprovalSummary", () => {
  it("rejects missing or unknown businessType / expectedApprovalInstanceId with 400", async () => {
    const service = new ApprovalFormService({} as never, {} as never, { record: jest.fn() } as never);
    await expect(
      service.readRetainedForm("payment_request", "pay-1", "actor-1", "inline", "")
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.readRetainedForm("unknown_type", "pay-1", "actor-1", "inline", "inst-1")
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("rejects inactive user with 403 and mismatched/unapproved instance with 404", async () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValueOnce({ isActive: false, name: "停用用户" }).mockResolvedValue({ isActive: true, name: "张三" }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "inst-other", status: "approved" }) }
    };
    const service = new ApprovalFormService(prisma as never, {} as never, { record: jest.fn() } as never);

    await expect(
      service.readRetainedForm("expense_claim", "exp-1", "actor-1", "inline", "inst-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.readRetainedForm("expense_claim", "exp-1", "actor-1", "inline", "inst-1")
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("streams unwatermarked inline preview and watermarked attachment download with audit records", async () => {
    const rawPdf = await makeBlankPdfBuffer();
    const instance = {
      id: "inst-1",
      businessType: "expense_claim",
      businessId: "exp-1",
      status: "approved",
      applicantUserId: "user-1",
      updatedAt: new Date("2026-12-06T00:00:00Z"),
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }]
    };
    const archivedDoc = {
      id: "pdf-1",
      fileId: "file-1",
      approvalInstanceId: "inst-1"
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "张三" }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(archivedDoc) }
    };
    const files = {
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined),
      getFileBuffer: jest.fn().mockResolvedValue({
        file: { originalName: "费用报销审批单-BX-01.pdf" },
        buffer: rawPdf
      })
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    jest.spyOn(service, "downloadAvailability").mockResolvedValue({ available: true });

    const preview = await service.readRetainedForm("expense_claim", "exp-1", "actor-1", "inline", "inst-1");
    expect(preview.fileName).toBe("费用报销审批单-BX-01.pdf");
    expect(preview.buffer.equals(rawPdf)).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
      actorUserId: "actor-1",
      action: "approval.form.preview",
      businessType: "expense_claim",
      businessId: "exp-1",
      metadata: expect.objectContaining({ approvalInstanceId: "inst-1", deliveryMode: "retained_form" })
    }));

    const download = await service.readRetainedForm("expense_claim", "exp-1", "actor-1", "attachment", "inst-1");
    expect(download.fileName).toBe("费用报销审批单-BX-01.pdf");
    expect(download.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(download.buffer.equals(rawPdf)).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
      actorUserId: "actor-1",
      action: "approval.form.download",
      businessType: "expense_claim",
      businessId: "exp-1",
      metadata: expect.objectContaining({ approvalInstanceId: "inst-1", deliveryMode: "retained_form" })
    }));
  });

  it("fails closed with 409 Conflict when latest approval round changes during read", async () => {
    const rawPdf = await makeBlankPdfBuffer();
    const inst1 = {
      id: "inst-1",
      businessType: "expense_claim",
      businessId: "exp-1",
      status: "approved",
      applicantUserId: "user-1",
      updatedAt: new Date("2026-12-06T00:00:00Z"),
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }]
    };
    const inst2 = { ...inst1, id: "inst-2" };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "张三" }) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValueOnce(inst1).mockResolvedValueOnce(inst2)
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "file-1", approvalInstanceId: "inst-1" }) }
    };
    const files = {
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined),
      getFileBuffer: jest.fn().mockResolvedValue({
        file: { originalName: "费用报销审批单-BX-01.pdf" },
        buffer: rawPdf
      })
    };
    const audit = { record: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    jest.spyOn(service, "downloadAvailability").mockResolvedValue({ available: true });

    await expect(
      service.readRetainedForm("expense_claim", "exp-1", "actor-1", "inline", "inst-1")
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("extracts retained approval summary for expense_claim with project name and yuan amount", async () => {
    const prisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          reason: "现场办公用品采购报销",
          requestedAmountCents: 123450n
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ name: "厦门地铁三期工程" })
      }
    };
    const summary = await retainedApprovalSummary(
      prisma as never,
      { businessType: "expense_claim", businessId: "exp-1", applicantUserId: "u1", frozenNodes: [] },
      null,
      "actor-1"
    );
    expect(summary).toEqual({
      subject: "现场办公用品采购报销",
      projectName: "厦门地铁三期工程",
      amount: { label: "申请金额", value: "1,234.50 元" }
    });
  });

  it("batch-merges retained forms in order, stamps every page once, and preserves audit records", async () => {
    const makeSizedPdf = async (w: number, h: number) => {
      const doc = await PDFDocument.create();
      doc.addPage([w, h]);
      return Buffer.from(await doc.save());
    };
    const pdfsByFileId: Record<string, { file: { originalName: string }; buffer: Buffer }> = {
      "file-1": { file: { originalName: "审批单-1.pdf" }, buffer: await makeSizedPdf(595, 842) },
      "file-2": { file: { originalName: "审批单-2.pdf" }, buffer: await makeSizedPdf(595, 420) },
      "file-3": { file: { originalName: "审批单-3.pdf" }, buffer: await makeSizedPdf(595, 842) }
    };
    const instancesByBiz: Record<string, Record<string, unknown>> = {
      "exp-1": { id: "inst-1", businessType: "expense_claim", businessId: "exp-1", status: "approved", applicantUserId: "u1", updatedAt: new Date("2026-12-06T00:00:00Z"), frozenNodes: [] },
      "exp-2": { id: "inst-2", businessType: "expense_claim", businessId: "exp-2", status: "approved", applicantUserId: "u1", updatedAt: new Date("2026-12-06T00:00:00Z"), frozenNodes: [] },
      "exp-3": { id: "inst-3", businessType: "expense_claim", businessId: "exp-3", status: "approved", applicantUserId: "u1", updatedAt: new Date("2026-12-06T00:00:00Z"), frozenNodes: [] }
    };
    const docsByInst: Record<string, { id: string; fileId: string; approvalInstanceId: string }> = {
      "inst-1": { id: "pdf-1", fileId: "file-1", approvalInstanceId: "inst-1" },
      "inst-2": { id: "pdf-2", fileId: "file-2", approvalInstanceId: "inst-2" },
      "inst-3": { id: "pdf-3", fileId: "file-3", approvalInstanceId: "inst-3" }
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "财务甲" }) },
      approvalInstance: {
        findFirst: jest.fn(({ where }: { where: { businessId: string } }) =>
          Promise.resolve(instancesByBiz[where.businessId] ?? null)
        )
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn(({ where }: { where: { approvalInstanceId: string } }) =>
          Promise.resolve(docsByInst[where.approvalInstanceId] ?? null)
        )
      }
    };
    const files = {
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined),
      getFileBuffer: jest.fn((fileId: string) => Promise.resolve(pdfsByFileId[fileId]))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    jest.spyOn(service, "downloadAvailability").mockResolvedValue({ available: true });

    const merged = await service.mergeRetainedForms([
      { businessType: "expense_claim", businessId: "exp-1", expectedApprovalInstanceId: "inst-1" },
      { businessType: "expense_claim", businessId: "exp-2", expectedApprovalInstanceId: "inst-2" },
      { businessType: "expense_claim", businessId: "exp-3", expectedApprovalInstanceId: "inst-3" }
    ], "actor-finance");

    const loaded = await PDFDocument.load(merged.buffer);
    expect(loaded.getPageCount()).toBe(3);
    expect(loaded.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([
      [595, 842],
      [595, 420],
      [595, 842]
    ]);
    for (const page of loaded.getPages()) {
      const xObjects = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      expect(xObjects.keys()).toHaveLength(1);
    }
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
      actorUserId: "actor-finance",
      action: "approval.form.batch_download",
      metadata: { count: 3, approvalInstanceIds: ["inst-1", "inst-2", "inst-3"] }
    }));
  });
});
