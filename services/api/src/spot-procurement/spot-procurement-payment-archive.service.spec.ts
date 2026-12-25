import { SpotProcurementPaymentArchiveService } from "./spot-procurement-payment-archive.service";
import { PDFDocument } from "pdf-lib";
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import { sharedChromiumPool } from "../pdf/shared-chromium.service";

function extractPdfText(buffer: Buffer): string {
  return pdfPublicTextItems(buffer)
    .map((item) => item.text)
    .join("\n")
    .replace(/戶/gu, "户");
}

describe("SpotProcurementPaymentArchiveService", () => {
  afterAll(async () => {
    await sharedChromiumPool.close();
  });

  it("creates an append-only payment archive version with the A5 original first", async () => {
    const source = {
      payment: { code: "LXCG-001-V1-P001" },
      snapshot: {
        trigger: "payment.execution.record",
        paymentCode: "LXCG-001-V1-P001",
        projectName: "一号项目",
        merchantName: "利民建材店",
        payeeName: "利民建材店",
        merchantPayeeMismatchNote: null,
        payerCompanyName: "四川建工智管建筑工程有限公司",
        approvalAmountCents: "440000",
        paidAmountCents: "440000",
        refundAmountCents: "0",
        netPaidAmountCents: "440000",
        remainingAmountCents: "0",
        paymentStatus: "paid",
        generatedAt: "2026-07-18T08:00:00.000Z"
      },
      files: [
        {
          fileId: "a5-original",
          fileRole: "payment_approval_original_pdf",
          sortOrder: 0
        },
        { fileId: "voucher-1", fileRole: "payment_execution_voucher:1", sortOrder: 0 },
        { fileId: "invoice-1", fileRole: "payment_invoice", sortOrder: 0 }
      ],
      detail: {
        snapshot: {
          trigger: "payment.execution.record",
          paymentCode: "LXCG-001-V1-P001",
          projectName: "一号项目",
          merchantName: "利民建材店",
          payeeName: "利民建材店",
          merchantPayeeMismatchNote: null,
          payerCompanyName: "四川建工智管建筑工程有限公司",
          approvalAmountCents: "440000",
          paidAmountCents: "440000",
          refundAmountCents: "0",
          netPaidAmountCents: "440000",
          remainingAmountCents: "0",
          paymentStatus: "paid",
          generatedAt: "2026-07-18T08:00:00.000Z"
        },
        version: { reason: "新运粮河施工急需零星材料" },
        paymentLines: [
          {
            materialName: "钢筋",
            specification: "HRB400",
            unit: "吨",
            quantity: "2",
            unitPrice: "4000",
            amountCents: 440000n,
            expectedInvoiceCondition: "expected",
            vatRateLabel: "13%"
          }
        ],
        channels: [],
        attachmentDirectory: [],
        methods: ["bank_transfer"],
        executions: [],
        refund: null
      }
    };
    const archiveTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "payment-1" }]),
      spotProcurementPaymentArchive: {
        findFirst: jest.fn().mockResolvedValue({ versionNo: 2 }),
        create: jest.fn().mockResolvedValue({ id: "archive-3", versionNo: 3 })
      },
      spotProcurementPaymentArchiveFile: { createMany: jest.fn().mockResolvedValue({ count: 4 }) }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback({}))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(archiveTx))
    };
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const files = {
      uploadPrivateFile: jest
        .fn()
        .mockResolvedValueOnce({ id: "a4-detail" })
        .mockResolvedValueOnce({ id: "archive-package" }),
      getFileBuffer: jest.fn().mockResolvedValue({
        file: { id: "a5-original" },
        buffer: Buffer.from(await pdf.save())
      })
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new SpotProcurementPaymentArchiveService(
      prisma as never,
      files as never,
      audit as never
    );
    (service as unknown as { loadSource: jest.Mock }).loadSource = jest
      .fn()
      .mockResolvedValue(source);

    await expect(
      service.createVersion("payment-1", "finance-1", "payment.execution.record")
    ).resolves.toEqual({ id: "archive-3", versionNo: 3 });

    const detailUpload = files.uploadPrivateFile.mock.calls.find(
      ([input]) =>
        input.originalName === "项目零星付款明细附页-LXCG-001-V1-P001.pdf"
    )?.[0];
    expect(detailUpload).toBeDefined();
    const detailPdf = await PDFDocument.load(detailUpload!.buffer);
    expect(detailPdf.getPageCount()).toBe(1);
    expect(detailPdf.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
    expect(detailPdf.getPage(0).getHeight()).toBeCloseTo(841.89, 1);
    const firstDetailText = extractPdfText(detailUpload!.buffer).replace(/\s+/gu, "");
    expect(firstDetailText).toContain("当前状态公司付款已付");
    expect(firstDetailText).toContain("更新触发登记实付后自动更新");
    expect(firstDetailText).not.toContain("payment.execution.record");

    const packageUpload = files.uploadPrivateFile.mock.calls.find(
      ([input]) =>
        input.originalName === "项目零星付款凭证包-LXCG-001-V1-P001.pdf"
    )?.[0];
    expect(packageUpload).toBeDefined();
    const packagePdf = await PDFDocument.load(packageUpload!.buffer);
    expect(packagePdf.getPageCount()).toBe(2);

    expect(files.uploadPrivateFile).toHaveBeenCalledWith(
      expect.objectContaining({
        originalName: "项目零星付款明细附页-LXCG-001-V1-P001.pdf",
        mimeType: "application/pdf"
      })
    );
    expect(archiveTx.spotProcurementPaymentArchive.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paymentId: "payment-1",
        versionNo: 3,
        archiveTrigger: "payment.execution.record",
        generatedPackageFileId: "archive-package"
      })
    });
    expect(archiveTx.spotProcurementPaymentArchiveFile.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          archiveId: "archive-3",
          fileId: "a5-original",
          fileRole: "payment_approval_original_pdf"
        }),
        expect.objectContaining({
          archiveId: "archive-3",
          fileId: "a4-detail",
          fileRole: "payment_detail_pdf"
        }),
        expect.objectContaining({
          archiveId: "archive-3",
          fileId: "archive-package",
          fileRole: "payment_archive_package_pdf"
        })
      ])
    });
  });

  it("records only a safe retryable audit when a derived archive version fails", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new SpotProcurementPaymentArchiveService(
      { $transaction: jest.fn() } as never,
      { uploadPrivateFile: jest.fn() } as never,
      audit as never
    );
    jest.spyOn(service, "createVersion").mockRejectedValue(new Error("private token=secret"));

    await service.tryCreateVersion("payment-1", "finance-1", "payment.invoice.append");

    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "spot_procurement.payment_archive.generate_failed",
        metadata: expect.objectContaining({ retryable: true })
      })
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain("secret");
  });

  it("prints 经办人 and displays public_cash / pending payer channels cleanly in detail archive PDF", async () => {
    const buildTx = (payerAccountKind: "public_cash" | "pending", code: string) => ({
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-1",
          code,
          projectId: "proj-1",
          procurementId: "proc-1",
          procurementVersionId: "ver-1",
          factsFrozenAt: new Date("2026-12-15T00:00:00.000Z"),
          handlerUserId: "u-handler",
          createdByUserId: "u-creator",
          merchantNameSnapshot: "利民五金店",
          payeeNameSnapshot: "利民五金店",
          merchantPayeeMismatchNote: null,
          payerCompanyNameSnapshot: null,
          payerAccountKind,
          approvalAmountCents: 120_000n,
          status: "approved_pending_payment"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "西山示范项目" }) },
      spotProcurement: { findUnique: jest.fn().mockResolvedValue({ id: "proc-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ id: "ver-1", reason: "现场急用五金辅材" }) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue({ fileId: "a5-orig-1" }) },
      spotProcurementPaymentLine: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentChannel: {
        findMany: jest.fn().mockResolvedValue([
          {
            channelType: payerAccountKind,
            accountNameSnapshot: "王老板",
            accountNumberSnapshot: null,
            bankNameSnapshot: null,
            channelNote: null,
            isPrimary: true
          }
        ])
      },
      spotProcurementPaymentMethodOption: {
        findMany: jest.fn().mockResolvedValue([{ paymentMethod: payerAccountKind }])
      },
      spotProcurementPaymentAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findFirst: jest.fn().mockResolvedValue(null) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "物资经办员周" }) }
    });

    const a5 = await PDFDocument.create();
    a5.addPage();
    const a5Buffer = Buffer.from(await a5.save());

    for (const [kind, code, expectedLabel] of [
      ["public_cash", "LXFK-001", "公共现金"],
      ["pending", "LXFK-002", "待付款时确定"]
    ] as const) {
      const archiveTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "pay-1" }]),
        spotProcurementPaymentArchive: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: `archive-${kind}`, versionNo: 1 })
        },
        spotProcurementPaymentArchiveFile: { createMany: jest.fn().mockResolvedValue({ count: 3 }) }
      };
      const prisma = {
        $transaction: jest
          .fn()
          .mockImplementationOnce(async (cb: (tx: unknown) => unknown) => cb(buildTx(kind, code)))
          .mockImplementationOnce(async (cb: (tx: unknown) => unknown) => cb(archiveTx))
      };
      const files = {
        uploadPrivateFile: jest
          .fn()
          .mockResolvedValueOnce({ id: `detail-${kind}` })
          .mockResolvedValueOnce({ id: `pkg-${kind}` }),
        getFileBuffer: jest.fn().mockResolvedValue({ file: { id: "a5-orig-1" }, buffer: a5Buffer })
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const service = new SpotProcurementPaymentArchiveService(prisma as never, files as never, audit as never);

      await service.createVersion("pay-1", "finance-1", "payment.approve");

      const detailBuf = files.uploadPrivateFile.mock.calls[0][0].buffer as Buffer;
      expect((await PDFDocument.load(detailBuf)).getPageCount()).toBe(1);
      const compact = extractPdfText(detailBuf).replace(/\s+/gu, "");
      expect(compact).toContain("经办人物资经办员周");
      expect(compact).toContain("当前状态已批待付");
      expect(compact).toContain("更新触发审批通过自动生成");
      expect(compact).toContain(`付款主体${expectedLabel}`);
      expect(compact).toContain(`拟付款方式${expectedLabel}`);
      expect(compact).toContain(`1.${expectedLabel}（主渠道）`);
      expect(compact).not.toContain("approved_pending_payment");
      expect(compact).not.toContain("payment.approve");
      expect(compact).not.toContain(`付款主体${kind}`);
      expect(compact).not.toContain(`拟付款方式${kind}`);

      // Every inserted SpotProcurementPaymentArchiveFile row must satisfy DB CHECK ("sortOrder" > 0)
      const createdRows = archiveTx.spotProcurementPaymentArchiveFile.createMany.mock.calls[0]?.[0]?.data as Array<{
        archiveId: string;
        fileRole: string;
        sortOrder: number;
      }>;
      expect(createdRows.length).toBeGreaterThanOrEqual(3);
      for (const row of createdRows) {
        expect(Number.isInteger(row.sortOrder)).toBe(true);
        expect(row.sortOrder).toBeGreaterThanOrEqual(1);
      }
      const uniqueKeys = new Set(createdRows.map((row) => `${row.archiveId}:${row.fileRole}:${row.sortOrder}`));
      expect(uniqueKeys.size).toBe(createdRows.length);
    }
  });
});
