import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ContractSignedChangeService } from "./contract-signed-change.service";

describe("ContractSignedChangeService", () => {
  function fixture({ director = false, amountYuan = "100.0123" }: {
    director?: boolean; amountYuan?: string | null;
  } = {}) {
    const version = {
      id: "version", contractId: "contract", status: "effective", numericProtocolVersion: 2,
      draftRevision: 1, amountCents: 10001n, pricingNature: "fixed_total", amountLimitType: "capped",
      amountYuan: amountYuan === null ? null : new Prisma.Decimal(amountYuan)
    };
    const appendix = {
      id: "appendix", contractVersionId: "version", purpose: "signed_change_appendix",
      status: "active", confirmedAt: null, uploadedByUserId: "staff", fileId: "file", contentSha256: "hash", pageCount: 2
    };
    const row = {
      id: "change", contractId: "contract", baseVersionId: "version", status: "pending_review",
      appendixFormalFileId: "appendix", summary: "调整完工范围", paymentAgreementText: "阶段验收后付款", sequenceNo: 1, submittedByUserId: "staff", createdAt: new Date(),
      amountDeltaYuan: new Prisma.Decimal("-0.0001"),
      precedingAmountYuan: version.amountYuan,
      effectiveAmountYuan: amountYuan === null ? null : new Prisma.Decimal("100.0122"),
      appendixFormalFile: appendix
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version" }]),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: "director-position" }) },
      projectMember: { findFirst: jest.fn().mockResolvedValue({ id: "contract-staff-position" }) },
      userPosition: { findFirst: jest.fn().mockResolvedValue(director ? { id: "director-grant" } : null) },
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract", projectId: "project" }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        findFirst: jest.fn().mockResolvedValue(version),
        update: jest.fn()
      },
      paymentRequest: { update: jest.fn(), findMany: jest.fn().mockResolvedValue([{ id: "payment" }]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([{ amountCents: 2_500n }]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([{ amountCents: 500n }]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue({
        historicalSettledCents: 1_000n, historicalPaidCents: 300n, historicalProxyPaidCents: 0n
      }) },
      auditLog: { create: jest.fn() },
      settlement: { update: jest.fn(), findMany: jest.fn().mockResolvedValue([{ id: "settlement", amountCents: 5_000n }]) },
      contractFormalFile: {
        create: jest.fn().mockResolvedValue(appendix),
        findUnique: jest.fn().mockResolvedValue(appendix),
        update: jest.fn()
      },
      contractSignedChange: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(row),
        findMany: jest.fn().mockResolvedValue([row]),
        update: jest.fn().mockResolvedValue({ ...row, status: "approved" })
      }
    };
    const prisma = { $transaction: jest.fn().mockImplementation(callback => callback(tx)) };
    const formalFiles = {
      inspectOwnedStoredPdf: jest.fn().mockResolvedValue({ sha256: "hash", pageCount: 2, fileSnapshot: { sizeBytes: 64 } }),
      inspectLinkedStoredPdf: jest.fn().mockResolvedValue({ sha256: "hash", pageCount: 2, fileSnapshot: { sizeBytes: 64 } })
    };
    const auth = { confirmPassword: jest.fn() };
    return {
      tx, formalFiles, auth, row,
      service: new ContractSignedChangeService(prisma as never, formalFiles as never, auth as never)
    };
  }

  it("stops before modifying records if the dedicated submit witness is unavailable", async () => {
    const { service, tx } = fixture();
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    try {
      await expect(service.submit("version", "staff", {
        fileId: "file", summary: "调整范围", amountDeltaYuan: "-0.0001"
      })).rejects.toBeInstanceOf(ServiceUnavailableException);
    } finally {
      if (oldKey !== undefined) process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
    expect(tx.contractFormalFile.create).not.toHaveBeenCalled();
    expect(tx.contractSignedChange.create).not.toHaveBeenCalled();
  });

  it("submits the inspected PDF through the witnessed transaction and leaves historical records untouched", async () => {
    const { service, tx, formalFiles, row } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
      .mockResolvedValueOnce([row]);
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      await expect(service.submit("version", "staff", {
        fileId: "file", summary: "调整完工范围", amountDeltaYuan: "-0.0001",
        paymentAgreementText: " 阶段验收后付款 "
      })).resolves.toMatchObject({
        status: "pending_review", precedingAmountYuan: "100.0123", effectiveAmountYuan: "100.0122"
      });
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
    expect(formalFiles.inspectOwnedStoredPdf).toHaveBeenCalledWith("file", "staff");
    expect(tx.$queryRaw).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_submit_contract_signed_change_v1")]),
      "project", "contract", "version", "staff", "file", "hash", 64, 2,
      "调整完工范围", "阶段验收后付款", "-0.0001", "1700000000", expect.stringMatching(/^[a-f0-9]{64}$/u)
    );
    expect(tx.contractFormalFile.create).not.toHaveBeenCalled();
    expect(tx.contractSignedChange.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("stops an authorized review before writing when the signed-change witness is absent", async () => {
    const { service, tx, row } = fixture({ director: true });
    tx.contractSignedChange.findFirst.mockResolvedValue(row);
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    try {
      await expect(service.review("version", "change", "director", { decision: "approve" }))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
    } finally {
      if (oldKey !== undefined) process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
    expect(tx.contractSignedChange.update).not.toHaveBeenCalled();
  });

  it("lets only the current supervisor approve an intact appendix through the witnessed transaction", async () => {
    const unauthorized = fixture();
    await expect(unauthorized.service.review("version", "change", "staff", { decision: "approve" })).rejects.toBeInstanceOf(ForbiddenException);
    expect(unauthorized.tx.$queryRaw).not.toHaveBeenCalled();

    const { row, service, tx, formalFiles } = fixture({ director: true });
    tx.$queryRaw
      .mockResolvedValueOnce([{ status: "pending_review", submittedByUserId: "staff", appendixFileId: "file", contentSha256: "hash", pageCount: 2 }])
      .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
      .mockResolvedValueOnce([{ ...row, status: "approved" }])
      .mockResolvedValueOnce([{ status: "approved" }]);
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      await expect(service.review("version", "change", "director", { decision: "approve" }))
        .resolves.toMatchObject({ status: "approved", effectiveAmountYuan: "100.0122" });
      expect(formalFiles.inspectLinkedStoredPdf).toHaveBeenCalledWith("file", "hash", 2);
      expect(tx.$queryRaw).toHaveBeenLastCalledWith(
        expect.arrayContaining([expect.stringContaining("jg_review_contract_signed_change_v1")]),
        "project", "contract", "version", "change", "director", "approve", null, null,
        "file", "hash", 64, 2, "1700000000", expect.stringMatching(/^[a-f0-9]{64}$/u)
      );
      await expect(service.review("version", "change", "director", { decision: "approve" })).rejects.toBeInstanceOf(ConflictException);
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
    expect(tx.contractFormalFile.update).not.toHaveBeenCalled();
    expect(tx.contractSignedChange.update).not.toHaveBeenCalled();
  });

  it("needs a reason and current password before signing self-review", async () => {
    const { service, tx, auth } = fixture({ director: true });
    const change = { status: "pending_review", submittedByUserId: "director", appendixFileId: "file", contentSha256: "hash", pageCount: 2 };
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      tx.$queryRaw.mockResolvedValueOnce([change]);
      await expect(service.review("version", "change", "director", { decision: "approve" })).rejects.toBeInstanceOf(BadRequestException);
      tx.$queryRaw.mockResolvedValueOnce([change]);
      await expect(service.review("version", "change", "director", { decision: "approve", selfReviewReason: "业务留痕" }))
        .rejects.toBeInstanceOf(BadRequestException);
      tx.$queryRaw.mockResolvedValueOnce([change]);
      auth.confirmPassword.mockRejectedValueOnce(new BadRequestException("当前密码不正确"));
      await expect(service.review("version", "change", "director", {
        decision: "approve", selfReviewReason: "业务留痕", confirmationPassword: "wrong"
      })).rejects.toThrow("当前密码不正确");
      expect(auth.confirmPassword).toHaveBeenCalledWith("director", "wrong", tx);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
  });

  it("rejects an unrelated user before opening the signed change list", async () => {
    const { service, tx } = fixture();
    tx.projectMember.findFirst.mockResolvedValue(null);
    await expect(service.list("version", "outsider")).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("keeps the original total until approval and displays the effective precise total afterward", async () => {
    const { service, tx, row } = fixture();
    tx.contractSignedChange.findMany.mockRejectedValue(new Error("42501"));
    tx.$queryRaw.mockResolvedValue([{ ...row, appendixFileId: "file" }]);
    await expect(service.list("version", "staff")).resolves.toMatchObject({
      originalAmountYuan: "100.0123", effectiveAmountYuan: "100.0123",
      currentPaymentAgreementText: null,
      totalEffectiveSettlementYuan: "60.0000",
      cumulativePaidYuan: "33.0000",
      belowSettled: false,
      belowPaid: false,
      changes: [expect.objectContaining({ status: "pending_review", appendixFileId: "file" })]
    });
    tx.$queryRaw.mockResolvedValue([{ ...row, status: "approved", appendixFileId: "file" }]);
    await expect(service.list("version", "staff")).resolves.toMatchObject({
      originalAmountYuan: "100.0123", effectiveAmountYuan: "100.0122", currentPaymentAgreementText: "阶段验收后付款"
    });
  });

  it("returns the registration-time settled/paid comparison without blocking below-balance input", async () => {
    const { service, tx, row } = fixture();
    tx.$queryRaw.mockResolvedValue([{ ...row, appendixFileId: "file" }]);
    tx.settlement.findMany.mockResolvedValue([{ id: "settlement", amountCents: 20_000n }]);
    tx.paymentExecution.findMany.mockResolvedValue([{ amountCents: 15_000n }]);
    await expect(service.list("version", "staff")).resolves.toMatchObject({
      effectiveAmountYuan: "100.0123",
      totalEffectiveSettlementYuan: "210.0000",
      cumulativePaidYuan: "158.0000",
      belowSettled: true,
      belowPaid: true
    });
  });

  it("records an auditable snapshot when a registered change is below settled/paid but still submits", async () => {
    const { service, tx, row, formalFiles } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
      .mockResolvedValueOnce([row]);
    tx.settlement.findMany.mockResolvedValue([{ id: "settlement", amountCents: 20_000n }]);
    tx.paymentExecution.findMany.mockResolvedValue([{ amountCents: 15_000n }]);
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      await expect(service.submit("version", "staff", {
        fileId: "file", summary: "低于累计结算的如实登记", amountDeltaYuan: "-0.0001"
      })).resolves.toMatchObject({ status: "pending_review", effectiveAmountYuan: "100.0122" });
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
    expect(formalFiles.inspectOwnedStoredPdf).toHaveBeenCalledWith("file", "staff");
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "staff",
        action: "contract.signed_change.balance_check",
        businessType: "contract_version",
        businessId: "version",
        metadata: expect.objectContaining({
          changeId: "change",
          contractId: "contract",
          effectiveAmountYuan: "100.0122",
          totalEffectiveSettlementYuan: "210.0000",
          cumulativePaidYuan: "158.0000",
          belowSettled: true,
          belowPaid: true
        })
      })
    });
  });

  it("appends operating ledger source on approved non-zero signed change and skips on rejection or zero delta", async () => {
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null)
    };
    const { row, tx, formalFiles, auth } = fixture({ director: true });
    const prisma = { $transaction: jest.fn().mockImplementation(callback => callback(tx)) };
    const service = new ContractSignedChangeService(
      prisma as never,
      formalFiles as never,
      auth as never,
      operatingSources as never
    );

    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      tx.$queryRaw
        .mockResolvedValueOnce([{ status: "pending_review", submittedByUserId: "staff", appendixFileId: "file", contentSha256: "hash", pageCount: 2 }])
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([{ ...row, status: "approved" }]);

      await service.review("version", "change", "director", { decision: "approve" });
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
        tx,
        { projectId: "project", sourceType: "contract_signed_change", sourceBusinessId: "change" },
        "director"
      );

      operatingSources.appendConfirmedSourceIfEnabledInTransaction.mockClear();
      tx.$queryRaw
        .mockResolvedValueOnce([{ status: "pending_review", submittedByUserId: "staff", appendixFileId: "file", contentSha256: "hash", pageCount: 2 }])
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([{ ...row, status: "approved", amountDeltaYuan: new Prisma.Decimal("0.0000") }]);

      await service.review("version", "change", "director", { decision: "approve" });
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();

      tx.$queryRaw
        .mockResolvedValueOnce([{ status: "pending_review", submittedByUserId: "staff", appendixFileId: "file", contentSha256: "hash", pageCount: 2 }])
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([{ ...row, status: "rejected", reviewReason: "金额不符" }]);

      await service.review("version", "change", "director", { decision: "reject", reason: "金额不符" });
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
  });

  it("blocks dual-role super_admin + contract_director/contract_staff from list, submit, and review", async () => {
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      const { service, tx, formalFiles, auth } = fixture({ director: true });
      (tx.userPosition as Record<string, jest.Mock>).findMany = jest.fn().mockResolvedValue([
        { positionId: "pos-super-admin" },
        { positionId: "director-position" }
      ]);
      (tx.position as Record<string, jest.Mock>).findMany = jest.fn().mockResolvedValue([
        { id: "pos-super-admin", key: "super_admin" },
        { id: "director-position", key: "contract_director" }
      ]);

      await expect(service.list("version", "dual-admin")).rejects.toEqual(
        new ForbiddenException("技术管理员不能办理或复核补充协议")
      );
      await expect(
        service.submit("version", "dual-admin", {
          fileId: "file",
          summary: "越权提交补充协议",
          amountDeltaYuan: "100.0000"
        })
      ).rejects.toEqual(
        new ForbiddenException("技术管理员不能办理或复核补充协议")
      );
      await expect(
        service.review("version", "change", "dual-admin", {
          decision: "approve"
        })
      ).rejects.toEqual(
        new ForbiddenException("技术管理员不能办理或复核补充协议")
      );

      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(formalFiles.inspectOwnedStoredPdf).not.toHaveBeenCalled();
      expect(formalFiles.inspectLinkedStoredPdf).not.toHaveBeenCalled();
      expect(auth.confirmPassword).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
  });

  it("queues pending duty SMS on submit and rejection SMS on reject (not on approve), dispatching after commit", async () => {
    const notifications = {
      queueDuty: jest.fn().mockResolvedValue(true),
      queueRejection: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const { row, tx, formalFiles, auth } = fixture({ director: true });
    const prisma = { $transaction: jest.fn().mockImplementation(callback => callback(tx)) };
    const service = new ContractSignedChangeService(
      prisma as never,
      formalFiles as never,
      auth as never,
      undefined,
      notifications as never
    );

    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      tx.$queryRaw
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([row]);

      await service.submit("version", "staff", {
        fileId: "file",
        summary: "调整完工范围",
        amountDeltaYuan: "-0.0001"
      });
      expect(notifications.queueDuty).toHaveBeenCalledWith(tx, {
        changeId: "change",
        contractId: "contract",
        projectId: "project",
        baseVersionId: "version",
        sequenceNo: 1,
        actorUserId: "staff"
      });
      expect(notifications.afterCommit).toHaveBeenCalledTimes(1);

      notifications.afterCommit.mockClear();
      tx.$queryRaw
        .mockResolvedValueOnce([{ status: "pending_review", submittedByUserId: "staff", appendixFileId: "file", contentSha256: "hash", pageCount: 2 }])
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([{ ...row, status: "rejected", reviewReason: "条款待核对" }]);

      await service.review("version", "change", "director", {
        decision: "reject",
        reason: "条款待核对"
      });
      expect(notifications.queueRejection).toHaveBeenCalledWith(tx, {
        changeId: "change",
        contractId: "contract",
        projectId: "project",
        baseVersionId: "version",
        sequenceNo: 1,
        recipientUserId: "staff",
        actorUserId: "director",
        eventKey: expect.stringMatching(/^reject:/)
      });
      expect(notifications.afterCommit).toHaveBeenCalledTimes(1);

      notifications.queueRejection.mockClear();
      notifications.afterCommit.mockClear();
      tx.$queryRaw
        .mockResolvedValueOnce([{ status: "pending_review", submittedByUserId: "staff", appendixFileId: "file", contentSha256: "hash", pageCount: 2 }])
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([{ ...row, status: "approved" }]);

      await service.review("version", "change", "director", { decision: "approve" });
      expect(notifications.queueRejection).not.toHaveBeenCalled();
      expect(notifications.afterCommit).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
  });

  it("wraps image appendix into a PDF via prepareOwnedSignedChangeAppendix and discards unused copy on error", async () => {
    const { service, tx, row, formalFiles } = fixture();
    const prepareOwnedSignedChangeAppendix = jest.fn().mockResolvedValue({
      fileId: "wrapped-pdf-file",
      sha256: "wrapped-sha256",
      pageCount: 1,
      fileSnapshot: {
        id: "wrapped-pdf-file",
        bucket: "private",
        objectKey: "uploads/wrapped-pdf-file.pdf",
        originalName: "补充协议.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4096,
        contentSha256: "wrapped-sha256"
      },
      createdCopyFileId: "wrapped-pdf-file"
    });
    const discardUnusedAppendixCopy = jest.fn().mockResolvedValue(undefined);
    Object.assign(formalFiles, { prepareOwnedSignedChangeAppendix, discardUnusedAppendixCopy });

    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      tx.$queryRaw
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([row]);

      await expect(service.submit("version", "staff", {
        fileId: "image-file-1",
        summary: "图片版已签补充协议",
        amountDeltaYuan: "10.0000"
      })).resolves.toMatchObject({ status: "pending_review" });
      expect(prepareOwnedSignedChangeAppendix).toHaveBeenCalledWith("image-file-1", "staff");
      expect(discardUnusedAppendixCopy).not.toHaveBeenCalled();

      // When DB submit fails, orphan wrapped PDF copy is discarded cleanly
      tx.$queryRaw.mockRejectedValueOnce(new Error("23505"));
      await expect(service.submit("version", "staff", {
        fileId: "image-file-1",
        summary: "冲突提交",
        amountDeltaYuan: "10.0000"
      })).rejects.toThrow();
      expect(discardUnusedAppendixCopy).toHaveBeenCalledWith("wrapped-pdf-file", "staff");
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
  });

  it("includes appendixFileName and appendixMimeType in list() for seamless inline preview of PDF and image-wrapped appendices", async () => {
    const { service, tx, row } = fixture();
    Object.assign(tx, {
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "wrapped-pdf-file", originalName: "扫描照片.pdf", mimeType: "application/pdf" }
        ])
      }
    });
    tx.$queryRaw.mockResolvedValue([{ ...row, appendixFileId: "wrapped-pdf-file" }]);

    const listed = await service.list("version", "staff");
    expect(listed.changes).toEqual([
      expect.objectContaining({
        appendixFileId: "wrapped-pdf-file",
        appendixFileName: "扫描照片.pdf",
        appendixMimeType: "application/pdf"
      })
    ]);
  });

  it("prepares image appendix ONCE outside SERIALIZABLE transaction retry loop (no duplicate COS wrap or orphan PDF leak)", async () => {
    const { service, tx, row, formalFiles } = fixture();
    const prepareOwnedSignedChangeAppendix = jest.fn().mockResolvedValue({
      fileId: "wrapped-pdf-once",
      sha256: "wrapped-once-sha256",
      pageCount: 1,
      fileSnapshot: {
        id: "wrapped-pdf-once",
        bucket: "private",
        objectKey: "uploads/wrapped-pdf-once.pdf",
        originalName: "补充协议.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        contentSha256: "wrapped-once-sha256"
      },
      createdCopyFileId: "wrapped-pdf-once"
    });
    const discardUnusedAppendixCopy = jest.fn().mockResolvedValue(undefined);
    Object.assign(formalFiles, { prepareOwnedSignedChangeAppendix, discardUnusedAppendixCopy });

    const serializationErr = Object.assign(new Error("could not serialize access"), {
      code: "P2034"
    });
    const oldKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "a".repeat(64);
    try {
      tx.$queryRaw
        .mockRejectedValueOnce(serializationErr)
        .mockResolvedValueOnce([{ database: "db", role: "app", xid: "1", backend: "2", expires: "1700000000" }])
        .mockResolvedValueOnce([row]);

      await expect(service.submit("version", "staff", {
        fileId: "image-retry-1",
        summary: "并发重试测试",
        amountDeltaYuan: "5.0000"
      })).resolves.toMatchObject({ status: "pending_review" });

      expect(prepareOwnedSignedChangeAppendix).toHaveBeenCalledTimes(1);
      expect(discardUnusedAppendixCopy).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
      else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldKey;
    }
  });
});
