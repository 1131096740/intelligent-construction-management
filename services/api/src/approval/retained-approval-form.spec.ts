import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { ApprovalFormService } from "./approval-form.service";
import { resolveRetainedApprovalTargetPath, retainedApprovalSummary } from "./retained-approval-summary";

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

  it("enriches retainedApprovalSummary with company/payee/handler details for expense_claim, settlement, and spot_procurement_version", async () => {
    const expenseSummary = await retainedApprovalSummary(
      {
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "proj-1",
            claimType: "reimbursement",
            reason: "现场材料零星报销",
            requestedAmountCents: 50000n,
            companyEntityNameSnapshot: "中建测试建设公司",
            payeeNameSnapshot: "张三",
            handledByNameSnapshot: "李四"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ name: "湖里项目" }) }
      } as never,
      { businessType: "expense_claim", businessId: "exp-2", applicantUserId: "u1", frozenNodes: [] },
      null,
      "actor-1"
    );
    expect(expenseSummary).toEqual({
      subject: "现场材料零星报销",
      projectName: "湖里项目",
      handlerName: "李四",
      amount: { label: "申请金额", value: "500.00 元" },
      details: [
        { label: "类型", value: "费用报销" },
        { label: "承担公司", value: "中建测试建设公司" },
        { label: "收款对象", value: "张三" }
      ]
    });

    const settlementSummary = await retainedApprovalSummary(
      {
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "proj-1",
            contractId: "contract-1",
            periodLabel: "2026年11月进度结算",
            amountCents: 200000n,
            contractVersionId: "cv-1"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ name: "湖里项目" }) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ draftData: {} }) },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            name: "幕墙专业分包合同",
            companyEntityName: "我方建设公司",
            counterparty: "幕墙分包单位"
          })
        }
      } as never,
      { businessType: "settlement", businessId: "s-1", applicantUserId: "u1", frozenNodes: [] },
      null,
      "actor-1"
    );
    expect(settlementSummary).toEqual({
      subject: "幕墙专业分包合同 · 2026年11月进度结算",
      projectName: "湖里项目",
      amount: { label: "结算金额", value: "2,000.00 元" },
      details: [
        { label: "甲方", value: "我方建设公司" },
        { label: "乙方", value: "幕墙分包单位" }
      ]
    });
  });

  it("resolves original record targetPath for core and additional retained approval types", async () => {
    const prisma = {
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "ct-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ procurementId: "sp-1" }) },
      contractSealTask: { findUnique: jest.fn().mockResolvedValue({ contractVersionId: "cv-1" }) },
      spotProcurementReceiptReview: { findUnique: jest.fn().mockResolvedValue({ procurementId: "sp-2" }) }
    };
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "contract_version", "cv-1", null))
      .resolves.toBe("/合同管理/ct-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "settlement", "s-1", null))
      .resolves.toBe("/结算管理/s-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "payment_request", "p-1", null))
      .resolves.toBe("/付款管理/p-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "spot_procurement_version", "spv-1", null))
      .resolves.toBe("/零星采购/sp-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "spot_procurement_payment", "spp-1", null))
      .resolves.toBe("/零星材料付款/spp-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "expense_claim", "ec-1", null))
      .resolves.toBe("/费用与报销/ec-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "general_procurement", "gp-1", null))
      .resolves.toBe("/综合采购申请/gp-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "company_transfer", "tr-1", null))
      .resolves.toBe("/公司互转台账?transferId=tr-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "project_expense_request", "per-1", {
      title: "项目费用审批单", code: "PE-1", projectId: "proj-1", companyName: "", summary: []
    })).resolves.toBe("/项目支出/proj-1/per-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "contract_seal", "seal-1", null))
      .resolves.toBe("/合同管理/ct-1");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "spot_procurement_receipt", "rev-1", null))
      .resolves.toBe("/零星采购收货/sp-2");
    await expect(resolveRetainedApprovalTargetPath(prisma as never, "fund_execution_case", "case-1", null))
      .resolves.toBe("/资金执行案件");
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

  describe("ApprovalFormService.listForDownload server-side filters (6 params + cursor scan)", () => {
    function buildListFixture(instances: Array<{
      id: string;
      businessType: "expense_claim" | "settlement";
      businessId: string;
      applicantUserId: string;
      projectId: string;
      projectName: string;
      code: string;
      subject: string;
      payeeOrCounterparty: string;
      approvedAt: Date;
      allowed?: boolean;
    }>) {
      const byId = new Map(instances.map((item) => [item.id, item]));
      const byBusinessId = new Map(instances.map((item) => [item.businessId, item]));
      const prisma = {
        user: {
          findUnique: jest.fn(({ where }: { where: { id: string } }) =>
            Promise.resolve(
              where.id === "inactive-user"
                ? { isActive: false }
                : { isActive: true }
            )
          ),
          findMany: jest.fn().mockResolvedValue([
            { id: "u-zhang", name: "张三" },
            { id: "u-li", name: "李四" }
          ])
        },
        approvalInstance: {
          findMany: jest.fn(
            ({
              where,
              take,
              cursor,
              skip
            }: {
              where: { businessType: { in: string[] } };
              take: number;
              cursor?: { id: string };
              skip?: number;
            }) => {
              const filtered = instances.filter((item) =>
                where.businessType.in.includes(item.businessType)
              );
              let startIndex = 0;
              if (cursor?.id) {
                const foundIndex = filtered.findIndex((item) => item.id === cursor.id);
                startIndex = foundIndex >= 0 ? foundIndex + (skip ?? 0) : filtered.length;
              }
              return Promise.resolve(
                filtered.slice(startIndex, startIndex + take).map((item) => ({
                  id: item.id,
                  businessType: item.businessType,
                  businessId: item.businessId,
                  status: "approved",
                  applicantUserId: item.applicantUserId,
                  createdAt: new Date(item.approvedAt.getTime() - 3_600_000),
                  updatedAt: item.approvedAt,
                  frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }]
                }))
              );
            }
          ),
          findFirst: jest.fn(({ where }: { where: { businessId: string } }) => {
            const found = byBusinessId.get(where.businessId);
            return Promise.resolve(found ? { id: found.id } : null);
          })
        },
        approvalActionLog: {
          findMany: jest.fn(({ where }: { where: { approvalInstanceId: { in: string[] } } }) =>
            Promise.resolve(
              where.approvalInstanceId.in.map((instId) => ({
                id: `log-${instId}`,
                approvalInstanceId: instId,
                action: "approve",
                approvedRoleKey: "chairman",
                actorUserId: "u-chair",
                signatureFileIdSnapshot: "sig-file-1",
                signatureVersionIdSnapshot: "sig-ver-1",
                signatureSha256Snapshot: "a".repeat(64),
                createdAt: byId.get(instId)?.approvedAt ?? new Date("2026-07-10T02:00:00Z"),
                metadata: { approverName: "董事长乙" }
              }))
            )
          )
        },
        expenseClaim: {
          findUnique: jest.fn(({ where }: { where: { id: string } }) => {
            const item = byBusinessId.get(where.id);
            if (!item || item.businessType !== "expense_claim") return Promise.resolve(null);
            return Promise.resolve({
              id: item.businessId,
              code: item.code,
              projectId: item.projectId,
              claimType: "reimbursement",
              reason: item.subject,
              requestedAmountCents: 120_00n,
              companyEntityNameSnapshot: "云南建工",
              payeeNameSnapshot: item.payeeOrCounterparty,
              handledByNameSnapshot: "王经办"
            });
          })
        },
        settlement: {
          findUnique: jest.fn(({ where }: { where: { id: string } }) => {
            const item = byBusinessId.get(where.id);
            if (!item || item.businessType !== "settlement") return Promise.resolve(null);
            return Promise.resolve({
              id: item.businessId,
              code: item.code,
              projectId: item.projectId,
              contractId: `ct-${item.businessId}`,
              contractVersionId: `cv-${item.businessId}`,
              periodLabel: item.subject,
              amountCents: 500_00n
            });
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({ draftData: {} })
        },
        contract: {
          findUnique: jest.fn(({ where }: { where: { id: string } }) => {
            const businessId = where.id.replace(/^ct-/u, "");
            const item = byBusinessId.get(businessId);
            return Promise.resolve(
              item
                ? { name: "钢筋分包合同", companyEntityName: "云南建工", counterparty: item.payeeOrCounterparty }
                : null
            );
          })
        },
        project: {
          findUnique: jest.fn(({ where }: { where: { id: string } }) => {
            const match = instances.find((item) => item.projectId === where.id);
            return Promise.resolve(match ? { name: match.projectName } : null);
          })
        },
        pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      const files = {
        assertCanDownloadApprovalFormByBusiness: jest.fn(
          async (_type: string, businessId: string) => {
            const item = byBusinessId.get(businessId);
            if (item && item.allowed === false) {
              throw new ForbiddenException("无权下载该审批单");
            }
          }
        )
      };
      const service = new ApprovalFormService(prisma as never, files as never, { record: jest.fn() } as never);
      return { prisma, files, service };
    }

    it("filters by keyword, docType (key & display title), projectId, applicant (id & name), and Shanghai dateFrom/dateTo", async () => {
      const { prisma, service } = buildListFixture([
        {
          id: "inst-1",
          businessType: "expense_claim",
          businessId: "exp-1",
          applicantUserId: "u-zhang",
          projectId: "proj-a",
          projectName: "西山项目",
          code: "BX-2026-001",
          subject: "钢筋现场零星报销",
          payeeOrCounterparty: "德和建材",
          approvedAt: new Date("2026-07-10T16:30:00.000Z") // 2026-07-11 in Asia/Shanghai
        },
        {
          id: "inst-2",
          businessType: "settlement",
          businessId: "set-2",
          applicantUserId: "u-li",
          projectId: "proj-b",
          projectName: "草海项目",
          code: "JS-2026-002",
          subject: "2026年7月进度结算",
          payeeOrCounterparty: "檀筑经贸",
          approvedAt: new Date("2026-07-20T02:00:00.000Z") // 2026-07-20 in Asia/Shanghai
        },
        {
          id: "inst-secret",
          businessType: "expense_claim",
          businessId: "exp-secret",
          applicantUserId: "u-zhang",
          projectId: "proj-a",
          projectName: "西山项目",
          code: "BX-2026-SECRET",
          subject: "钢筋机密报销",
          payeeOrCounterparty: "德和建材",
          approvedAt: new Date("2026-07-11T02:00:00.000Z"),
          allowed: false
        }
      ]);

      // Blank/whitespace filters behave identically to unfiltered call (still hiding unauthorized item)
      const blank = await service.listForDownload("actor-1", "   ", {
        keyword: "   ",
        docType: "",
        projectId: " ",
        applicant: "",
        dateFrom: "",
        dateTo: "  "
      });
      expect(blank.items.map((i) => i.id)).toEqual(["inst-1", "inst-2"]);
      expect(blank.items[0].projectId).toBe("proj-a");

      // docType by canonical businessType key pushes into Prisma where
      const byDocKey = await service.listForDownload("actor-1", undefined, { docType: "expense_claim" });
      expect(byDocKey.items.map((i) => i.id)).toEqual(["inst-1"]);
      expect(prisma.approvalInstance.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { status: "approved", businessType: { in: ["expense_claim"] } }
        })
      );

      // docType by display title ("历史结算单" and "结算单")
      const byTitle = await service.listForDownload("actor-1", undefined, { docType: "历史结算单" });
      expect(byTitle.items.map((i) => i.id)).toEqual(["inst-2"]);

      // projectId filter
      const byProject = await service.listForDownload("actor-1", undefined, { projectId: "proj-b" });
      expect(byProject.items.map((i) => i.id)).toEqual(["inst-2"]);

      // applicant filter by userId and by display name
      const byApplicantId = await service.listForDownload("actor-1", undefined, { applicant: "u-li" });
      expect(byApplicantId.items.map((i) => i.id)).toEqual(["inst-2"]);
      const byApplicantName = await service.listForDownload("actor-1", undefined, { applicant: "张三" });
      expect(byApplicantName.items.map((i) => i.id)).toEqual(["inst-1"]);

      // Shanghai date boundary: 2026-07-10T16:30:00Z is 2026-07-11 in Asia/Shanghai
      const byDate = await service.listForDownload("actor-1", undefined, {
        dateFrom: "2026-07-11",
        dateTo: "2026-07-11"
      });
      expect(byDate.items.map((i) => i.id)).toEqual(["inst-1"]);

      // Combined 6-param filter + case-insensitive keyword (also verifies unauthorized inst-secret is never returned)
      const combined = await service.listForDownload("actor-1", undefined, {
        keyword: "bx-2026",
        docType: "费用申请审批单",
        projectId: "proj-a",
        applicant: "张三",
        dateFrom: "2026-07-11",
        dateTo: "2026-07-15"
      });
      expect(combined.items.map((i) => i.id)).toEqual(["inst-1"]);
      expect(combined.nextCursor).toBeNull();

      // Unauthorized record cannot be extracted by targeting its exact code
      const unauthorizedProbe = await service.listForDownload("actor-1", undefined, {
        keyword: "BX-2026-SECRET",
        projectId: "proj-a"
      });
      expect(unauthorizedProbe.items).toEqual([]);
    });

    it("scans past the first 50-row cursor batch when filters match older approval forms", async () => {
      const items = Array.from({ length: 65 }, (_, index) => ({
        id: `inst-${index + 1}`,
        businessType: "expense_claim" as const,
        businessId: `exp-${index + 1}`,
        applicantUserId: index >= 55 ? "u-li" : "u-zhang",
        projectId: index >= 55 ? "proj-target" : "proj-other",
        projectName: index >= 55 ? "目标项目" : "其他项目",
        code: `BX-${String(index + 1).padStart(3, "0")}`,
        subject: index >= 55 ? "深层目标报销" : "普通报销",
        payeeOrCounterparty: "测试收款方",
        approvedAt: new Date(Date.UTC(2026, 6, 30) - index * 3_600_000)
      }));
      const { prisma, service } = buildListFixture(items);

      const result = await service.listForDownload("actor-1", undefined, {
        projectId: "proj-target",
        keyword: "深层目标"
      });

      expect(result.items).toHaveLength(10);
      expect(result.items[0].id).toBe("inst-56");
      expect(result.items.at(-1)?.id).toBe("inst-65");
      expect(result.nextCursor).toBeNull();
      expect(prisma.approvalInstance.findMany).toHaveBeenCalledTimes(2);
    });

    it("stops cleanly at 50 matching items mid-batch and resumes without skipping or duplicating rows", async () => {
      // 70 records: indices 0..9 non-matching, indices 10..69 matching (60 matching total)
      const items = Array.from({ length: 70 }, (_, index) => ({
        id: `inst-${index + 1}`,
        businessType: "expense_claim" as const,
        businessId: `exp-${index + 1}`,
        applicantUserId: "u-zhang",
        projectId: index >= 10 ? "proj-hit" : "proj-miss",
        projectName: index >= 10 ? "命中项目" : "跳过项目",
        code: `BX-${String(index + 1).padStart(3, "0")}`,
        subject: "分批命中报销",
        payeeOrCounterparty: "测试收款方",
        approvedAt: new Date(Date.UTC(2026, 6, 30) - index * 3_600_000)
      }));
      const { service } = buildListFixture(items);

      const page1 = await service.listForDownload("actor-1", undefined, {
        projectId: "proj-hit"
      });
      expect(page1.items).toHaveLength(50);
      expect(page1.items[0].id).toBe("inst-11");
      expect(page1.items.at(-1)?.id).toBe("inst-60");
      expect(page1.nextCursor).toBe("inst-60");

      const page2 = await service.listForDownload("actor-1", page1.nextCursor ?? undefined, {
        projectId: "proj-hit"
      });
      expect(page2.items).toHaveLength(10);
      expect(page2.items[0].id).toBe("inst-61");
      expect(page2.items.at(-1)?.id).toBe("inst-70");
      expect(page2.nextCursor).toBeNull();
    });

    it("rejects invalid docType, malformed/reversed dates, and inactive actors", async () => {
      const { service } = buildListFixture([]);

      await expect(
        service.listForDownload("inactive-user", undefined, { keyword: "test" })
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.listForDownload("actor-1", undefined, { docType: "unknown_doc_type" })
      ).rejects.toThrow("不支持的单据类型筛选值");
      await expect(
        service.listForDownload("actor-1", undefined, { dateFrom: "2026-02-30" })
      ).rejects.toThrow("开始日期须为 YYYY-MM-DD 日期");
      await expect(
        service.listForDownload("actor-1", undefined, { dateTo: "not-a-date" })
      ).rejects.toThrow("结束日期须为 YYYY-MM-DD 日期");
      await expect(
        service.listForDownload("actor-1", undefined, {
          dateFrom: "2026-07-20",
          dateTo: "2026-07-10"
        })
      ).rejects.toThrow("开始日期不能晚于结束日期");
    });
  });
});
