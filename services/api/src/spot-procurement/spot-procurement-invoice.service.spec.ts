import { ConflictException, ForbiddenException } from "@nestjs/common";
import { SpotProcurementInvoiceService, deriveInvoiceStatus } from "./spot-procurement-invoice.service";

const now = new Date("2026-07-18T08:00:00.000Z");

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: "payment-1",
    projectId: "project-1",
    procurementId: "procurement-1",
    procurementVersionId: "version-1",
    status: "approved_pending_payment",
    paymentType: "company_direct",
    factsFrozenAt: now,
    handlerUserId: "handler-1",
    invalidatedAt: null,
    ...overrides
  };
}

function procurement(overrides: Record<string, unknown> = {}) {
  return {
    id: "procurement-1",
    projectId: "project-1",
    currentVersionId: "version-1",
    status: "approved_in_progress",
    ...overrides
  };
}

function context(roleKey = "material_staff") {
  const invoices: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: jest.fn(),
    spotProcurementPayment: {
      findUnique: jest.fn().mockResolvedValue({
        id: "payment-1",
        procurementId: "procurement-1"
      })
    },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
    },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentInvoice: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => {
        const invoice = {
          id: `invoice-${invoices.length + 1}`,
          createdAt: now,
          invalidatedAt: null,
          invalidatedByUserId: null,
          invalidationReason: null,
          ...data
        };
        invoices.push(invoice);
        return Promise.resolve(invoice);
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurementPaymentLine: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentExecution: {
      findFirst: jest.fn().mockResolvedValue({ id: "execution-1" })
    },
    fileObject: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const prisma = { $transaction: jest.fn(async (operation) => operation(tx)) };
  const files = {
    assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
      id: "file-1",
      mimeType: "application/pdf",
      uploadedByUserId: "handler-1",
      storageStatus: "active"
    })
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const pilot = { assertEnabled: jest.fn() };
  return {
    service: new SpotProcurementInvoiceService(
      prisma as never,
      audit as never,
      files as never,
      pilot as never
    ),
    prisma,
    tx,
    files,
    audit,
    invoices
  };
}

describe("SpotProcurementInvoiceService", () => {
  it("derives the lightweight payment-level invoice status from expected conditions and active files", () => {
    expect(deriveInvoiceStatus(["no_invoice"], 0)).toBe("not_required");
    expect(deriveInvoiceStatus(["vat_general", "no_invoice"], 0)).toBe("pending");
    expect(deriveInvoiceStatus(["no_invoice"], 1)).toBe("uploaded");
  });

  it("lets the handler append one image or PDF without structured invoice facts", async () => {
    const { service, tx, audit } = context();
    tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);

    const result = await service.append("payment-1", "handler-1", {
      fileId: "file-1"
    });

    expect(result).toMatchObject({
      paymentId: "payment-1",
      fileId: "file-1",
      status: "active",
      uploadedByUserId: "handler-1"
    });
    expect(String((tx.$queryRaw.mock.calls[0]?.[0] as { sql?: string })?.sql ?? "")).toContain(
      'FROM "SpotProcurement"'
    );
    expect(String((tx.$queryRaw.mock.calls[1]?.[0] as { sql?: string })?.sql ?? "")).toContain(
      'FROM "SpotProcurementPayment"'
    );
    expect(
      tx.spotProcurementPaymentExecution.findFirst
    ).toHaveBeenCalledWith({
      where: { paymentId: "payment-1", voidedAt: null },
      select: { id: true }
    });
    expect(tx.spotProcurementPaymentInvoice.create).toHaveBeenCalledWith({
      data: {
        paymentId: "payment-1",
        fileId: "file-1",
        status: "active",
        uploadedByUserId: "handler-1"
      }
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "spot_procurement.invoice.append" })
    );
  });

  it("allows project finance director but rejects accountant, cashier and another material user", async () => {
    const finance = context("finance_director");
    finance.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    finance.files.assertFileHasNoBusinessBinding.mockResolvedValue({
      id: "file-2",
      mimeType: "image/jpeg",
      uploadedByUserId: "finance-1",
      storageStatus: "active"
    });
    await expect(
      finance.service.append("payment-1", "finance-1", { fileId: "file-2" })
    ).resolves.toMatchObject({ uploadedByUserId: "finance-1" });

    const accountant = context("finance_accountant");
    accountant.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    await expect(
      accountant.service.append("payment-1", "accountant-1", { fileId: "file-2" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    const cashier = context("finance_staff");
    cashier.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    await expect(
      cashier.service.append("payment-1", "cashier-1", { fileId: "file-2" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    const otherMaterial = context("material_staff");
    otherMaterial.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    await expect(
      otherMaterial.service.append("payment-1", "other-material-1", {
        fileId: "file-1"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects a revoked handler role and a payment without active execution before any file or invoice write", async () => {
    const revokedHandler = context("employee");
    revokedHandler.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    await expect(
      revokedHandler.service.append("payment-1", "handler-1", {
        fileId: "file-1"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      revokedHandler.files.assertFileHasNoBusinessBinding
    ).not.toHaveBeenCalled();
    expect(
      revokedHandler.tx.spotProcurementPaymentInvoice.create
    ).not.toHaveBeenCalled();
    expect(revokedHandler.audit.record).not.toHaveBeenCalled();

    const unpaid = context();
    unpaid.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    unpaid.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue(
      null
    );
    await expect(
      unpaid.service.append("payment-1", "handler-1", {
        fileId: "file-1"
      })
    ).rejects.toEqual(
      new ConflictException("付款申请尚无有效实际付款，不能追加发票附件")
    );
    expect(
      unpaid.files.assertFileHasNoBusinessBinding
    ).not.toHaveBeenCalled();
    expect(
      unpaid.tx.spotProcurementPaymentInvoice.create
    ).not.toHaveBeenCalled();
    expect(unpaid.audit.record).not.toHaveBeenCalled();
  });

  it("allows pre-closure invalidation but keeps closed procurements append-only", async () => {
    const open = context();
    const existing = {
      id: "invoice-1",
      paymentId: "payment-1",
      fileId: "file-1",
      status: "active",
      uploadedByUserId: "handler-1",
      invalidatedAt: null,
      invalidatedByUserId: null,
      invalidationReason: null,
      createdAt: now
    };
    open.tx.$queryRaw
      .mockResolvedValueOnce([procurement()])
      .mockResolvedValueOnce([payment()]);
    open.tx.spotProcurementPaymentInvoice.findFirst.mockResolvedValue(existing);
    await expect(
      open.service.invalidate("payment-1", "invoice-1", "handler-1", {
        reason: "上传了错误图片"
      })
    ).resolves.toMatchObject({ status: "invalidated" });

    const closed = context();
    closed.tx.$queryRaw
      .mockResolvedValueOnce([procurement({ status: "closed" })])
      .mockResolvedValueOnce([payment()]);
    await expect(
      closed.service.invalidate("payment-1", "invoice-1", "handler-1", {
        reason: "办结后不应作废"
      })
    ).rejects.toEqual(
      new ConflictException("采购完成或异常终止后只能追加发票，不能作废既有附件")
    );
  });

  it("locks SpotProcurement before SpotProcurementPayment, rejects procurementId drift, and retries 40P01 to 409", async () => {
    const drifted = context();
    drifted.tx.$queryRaw
      .mockResolvedValueOnce([procurement({ id: "procurement-1" })])
      .mockResolvedValueOnce([payment({ procurementId: "procurement-2" })]);
    await expect(
      drifted.service.append("payment-1", "handler-1", { fileId: "file-1" })
    ).rejects.toEqual(new ConflictException("付款申请关联的当前采购事实不一致"));

    const deadlocked = context();
    deadlocked.prisma.$transaction.mockRejectedValue({
      code: "P2010",
      meta: { code: "40P01", message: "deadlock detected" }
    });
    await expect(
      deadlocked.service.append("payment-1", "handler-1", { fileId: "file-1" })
    ).rejects.toEqual(new ConflictException("付款发票附件数据已变化，请刷新后重试"));
    expect(deadlocked.prisma.$transaction).toHaveBeenCalledTimes(3);
  });
});
