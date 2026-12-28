import { ArchiveService } from "./archive.service";

function emptySpotArchivePrisma() {
  return {
    spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementReceipt: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementReceiptReview: {
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentInvoice: {
      findMany: jest.fn().mockResolvedValue([])
    },
    invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
    invoiceLine: { findMany: jest.fn().mockResolvedValue([]) },
    invoiceAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
    invoiceExceptionConfirmation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
    approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) }
  };
}

describe("ArchiveService", () => {
  it("loads governed settlement evidence only after applying project visibility", async () => {
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-visible",
            projectId: "project-visible",
            code: "JS-001",
            periodLabel: "2026-07"
          }
        ])
      },
      settlementDraft: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "draft-visible",
            submittedSettlementId: "settlement-visible"
          }
        ])
      },
      settlementSignedDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "original-1",
            settlementId: null,
            settlementDraftId: "draft-visible",
            purpose: "counterparty_signed_original",
            fileId: "file-original",
            status: "active",
            generationStatus: "not_applicable",
            uploadedByUserId: "staff-1",
            generatedByUserId: null,
            confirmedByUserId: null,
            confirmedAt: null,
            createdAt: new Date("2026-07-17T01:00:00.000Z")
          },
          {
            id: "final-1",
            settlementId: "settlement-visible",
            settlementDraftId: null,
            purpose: "final_internal_signed_copy",
            fileId: "file-final",
            status: "active",
            generationStatus: "completed",
            uploadedByUserId: null,
            generatedByUserId: "system-user",
            confirmedByUserId: "director-1",
            confirmedAt: new Date("2026-07-17T03:00:00.000Z"),
            createdAt: new Date("2026-07-17T02:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-original",
            originalName: "乙方原件.pdf",
            sizeBytes: 100,
            storageStatus: "active"
          },
          {
            id: "file-final",
            originalName: "签名合成件.pdf",
            sizeBytes: 120,
            storageStatus: "active"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "staff-1", name: "合同员" },
          { id: "system-user", name: "系统任务" },
          { id: "director-1", name: "合同部主管" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-visible", name: "可见项目" }
        ])
      }
    };
    const service = new ArchiveService(prisma as never) as unknown as {
      findGovernedSettlementEvidence(projectIds: string[]): Promise<
        Array<{ documentType: string; fileId: string; canDownload: boolean }>
      >;
    };

    const rows = await service.findGovernedSettlementEvidence(["project-visible"]);

    expect(prisma.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          governanceVersion: 1,
          projectId: { in: ["project-visible"] }
        }
      })
    );
    expect(prisma.settlementSignedDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: expect.arrayContaining([
            expect.objectContaining({
              settlementId: { in: ["settlement-visible"] }
            }),
            expect.objectContaining({
              settlementDraftId: { in: ["draft-visible"] }
            })
          ])
        }
      })
    );
    expect(rows).toEqual([
      expect.objectContaining({
        documentType: "结算乙方签章原件",
        fileId: "file-original",
        canDownload: true
      }),
      expect.objectContaining({
        documentType: "结算我方签名合成件",
        fileId: "file-final",
        canDownload: true
      })
    ]);
  });

  it("lists contract archives, payment vouchers, and pdf archives as one ledger", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-archive-1",
            contractVersionId: "version-1",
            fileId: "file-contract",
            uploadedByUserId: "user-contract",
            confirmedByUserId: "user-director",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-1",
            paymentRequestId: "payment-1",
            voucherFileId: "file-voucher",
            executedByUserId: "user-finance",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "archive-record-1",
            businessType: "payment_request",
            businessId: "payment-1",
            fileId: "file-pdf",
            departmentScope: "finance",
            createdAt: new Date("2026-07-01T11:00:00.000Z")
          },
          {
            id: "archive-record-expense-1",
            businessType: "project_expense_request",
            businessId: "expense-1",
            fileId: "file-expense-pdf",
            departmentScope: "finance",
            createdAt: new Date("2026-07-01T11:30:00.000Z")
          },
          {
            id: "archive-record-spot-purchase-1",
            businessType: "project_expense_request",
            businessId: "expense-2",
            fileId: "file-spot-purchase-pdf",
            departmentScope: "finance",
            createdAt: new Date("2026-07-01T11:45:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-1", contractId: "contract-1", versionNo: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-001",
            temporaryCode: null,
            name: "材料采购合同",
            counterparty: "四川钢材供应商"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([{ id: "payment-1", projectId: "project-1", code: "FK-001" }])
      },
      projectExpenseRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "expense-1", projectId: "project-1", code: "BX-001", expenseType: "reimbursement" },
          { id: "expense-2", projectId: "project-1", code: "CG-001", expenseType: "spot_purchase" }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-contract", originalName: "盖章合同.pdf", sizeBytes: 1024 },
          { id: "file-voucher", originalName: "银行回单.pdf", sizeBytes: 2048 },
          { id: "file-pdf", originalName: "付款留档.pdf", sizeBytes: 4096 },
          { id: "file-expense-pdf", originalName: "报销留档.pdf", sizeBytes: 1024 },
          { id: "file-spot-purchase-pdf", originalName: "零星采购留档.pdf", sizeBytes: 1024 }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-director", name: "合同主管" },
          { id: "user-finance", name: "出纳" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20);

    expect(prisma.archiveRecord.findMany).toHaveBeenCalledWith({
      take: 20,
      orderBy: { createdAt: "desc" },
      where: { NOT: { businessType: { endsWith: "__superseded" } } }
    });
    expect(result.rows.map((row) => row.documentType)).toEqual([
      "零星采购凭证 PDF",
      "报销凭证 PDF",
      "付款凭证 PDF",
      "付款凭证",
      "合同归档件"
    ]);
    expect(result.rows[0]).toMatchObject({
      businessRef: "CG-001",
      project: "一号项目",
      fileId: "file-spot-purchase-pdf",
      fileSizeBytes: 1024,
      canDownload: true,
      archiveStatus: "已入库"
    });
    expect(result.rows[1]).toMatchObject({
      businessRef: "BX-001",
      project: "一号项目",
      fileId: "file-expense-pdf",
      fileSizeBytes: 1024,
      canDownload: true,
      archiveStatus: "已入库"
    });
    expect(result.rows[4]).toMatchObject({
      businessRef: "HT-001 / v1",
      project: "一号项目",
      fileId: "file-contract",
      fileSizeBytes: 1024,
      canDownload: true,
      disabledReason: null,
      archiveStatus: "已确认",
      confirmedBy: "合同主管"
    });
    expect(result.summary).toMatchObject({
      total: 5,
      contractArchives: 1,
      paymentFiles: 2
    });
    expect(result.rows[4]).toMatchObject({
      contractNo: "HT-001",
      contractName: "材料采购合同",
      counterpartyName: "四川钢材供应商"
    });

    const byContract = await service.listRecent(20, undefined, { contract: "HT-001" });
    expect(byContract.rows.map((row) => row.fileId)).toEqual(["file-contract"]);
    expect(byContract.summary).toMatchObject({ total: 1, contractArchives: 1 });

    const byCounterparty = await service.listRecent(20, undefined, { counterparty: "钢材" });
    expect(byCounterparty.rows.map((row) => row.fileId)).toEqual(["file-contract"]);

    const byBusinessNumber = await service.listRecent(20, undefined, { keyword: "CG-001" });
    expect(byBusinessNumber.rows.map((row) => row.fileId)).toEqual(["file-spot-purchase-pdf"]);
    expect(byBusinessNumber.summary.paymentFiles).toBe(0);

    const byFileKeyword = await service.listRecent(20, undefined, { keyword: "银行回单" });
    expect(byFileKeyword.rows.map((row) => row.fileId)).toEqual(["file-voucher"]);

    const byProjectAndType = await service.listRecent(20, undefined, {
      project: "一号",
      documentType: "合同归档件",
      dateFrom: "2026-07-01",
      dateTo: "2026-07-01"
    });
    expect(byProjectAndType.rows.map((row) => row.fileId)).toEqual(["file-contract"]);

    const noMatch = await service.listRecent(20, undefined, { contract: "HT-404" });
    expect(noMatch.rows).toEqual([]);
    expect(noMatch.summary).toMatchObject({ total: 0, contractArchives: 0, paymentFiles: 0 });
  });

  it("does not expose internal user accounts when archive ledger operator names are unavailable", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-archive-1",
            contractVersionId: "version-1",
            fileId: "file-contract",
            uploadedByUserId: "user-contract",
            confirmedByUserId: "confirm-internal-id",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-1",
            paymentRequestId: "payment-1",
            voucherFileId: "file-voucher",
            executedByUserId: "executor-internal-id",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-1", contractId: "contract-1", versionNo: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-001",
            temporaryCode: null,
            name: "材料采购合同"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([{ id: "payment-1", projectId: "project-1", code: "FK-001" }])
      },
      projectExpenseRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-contract", originalName: "盖章合同.pdf", sizeBytes: 1024 },
          { id: "file-voucher", originalName: "银行回单.pdf", sizeBytes: 2048 }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20);

    expect(result.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          documentType: "付款凭证",
          confirmedBy: "经办人未读取"
        }),
        expect.objectContaining({
          documentType: "合同归档件",
          confirmedBy: "确认人未读取"
        })
      ])
    );
  });

  it("does not expose internal archive status or department values", () => {
    const service = new ArchiveService({} as never);
    const privateMethods = service as unknown as {
      statusLabel(status: string): string;
      departmentLabel(scope: string): string;
    };

    expect(privateMethods.statusLabel("internal_status")).toBe("归档状态未读取");
    expect(privateMethods.departmentLabel("internal_department")).toBe("部门未读取");
  });

  it("filters archive ledger by visible projects", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-archive-1",
            contractVersionId: "version-1",
            fileId: "file-contract",
            uploadedByUserId: "user-contract",
            confirmedByUserId: null,
            confirmedAt: null,
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-1", contractId: "contract-1", versionNo: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-hidden",
            code: "HT-001",
            temporaryCode: null,
            name: "材料采购合同"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-contract", originalName: "盖章合同.pdf", sizeBytes: 1024 }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-hidden", name: "隐藏项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, ["project-visible"]);

    expect(result.rows).toEqual([]);
    expect(result.summary.total).toBe(0);
  });

  it("lists historical takeover evidence by project visibility", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "archive-record-takeover-1",
            businessType: "contract_takeover",
            businessId: "takeover-1",
            fileId: "file-takeover",
            departmentScope: "contract",
            createdAt: new Date("2026-07-01T11:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-OLD-001",
            temporaryCode: null,
            name: "历史幕墙合同"
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "takeover-1",
            projectId: "project-1",
            contractId: "contract-1"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectExpenseRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-takeover", originalName: "历史合同扫描件.pdf", sizeBytes: 1024 }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, ["project-1"]);

    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "历史接管资料",
        businessRef: "HT-OLD-001 / 历史接管",
        project: "一号项目",
        fileId: "file-takeover",
        canDownload: true,
        archiveStatus: "已入库"
      })
    ]);
    expect(result.summary.total).toBe(1);
  });

  it("does not let hidden takeover evidence crowd out visible takeover evidence", async () => {
    const archiveRecords = [
      {
        id: "archive-hidden",
        businessType: "contract_takeover",
        businessId: "takeover-hidden",
        fileId: "file-hidden",
        departmentScope: "contract",
        createdAt: new Date("2026-07-01T12:00:00.000Z")
      },
      {
        id: "archive-visible",
        businessType: "contract_takeover",
        businessId: "takeover-visible",
        fileId: "file-visible",
        departmentScope: "contract",
        createdAt: new Date("2026-07-01T11:00:00.000Z")
      }
    ];
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: {
        findMany: jest.fn(async (args?: { where?: { OR?: Array<{ businessId?: { in: string[] } }> }; take?: number }) => {
          const visibleIds = args?.where?.OR?.flatMap((item) => item.businessId?.in ?? []) ?? [];
          if (visibleIds.length) {
            return archiveRecords.filter((record) => visibleIds.includes(record.businessId));
          }
          return archiveRecords.slice(0, args?.take ?? archiveRecords.length);
        })
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-visible",
            projectId: "project-visible",
            code: "HT-VISIBLE",
            temporaryCode: null,
            name: "可见历史合同"
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn(async (args: { where: { projectId?: { in: string[] }; id?: { in: string[] } } }) => {
          if (args.where.projectId) {
            return [{ id: "takeover-visible", projectId: "project-visible", contractId: "contract-visible" }];
          }
          return [{ id: "takeover-visible", projectId: "project-visible", contractId: "contract-visible" }];
        })
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-visible", originalName: "当前项目历史合同.pdf", sizeBytes: 1024 }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-visible", name: "可见项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(1, ["project-visible"]);

    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "历史接管资料",
        businessRef: "HT-VISIBLE / 历史接管",
        project: "可见项目",
        fileId: "file-visible"
      })
    ]);
    expect(result.summary.total).toBe(1);
  });

  it("does not mark pending business archive files as downloadable", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-archive-1",
            contractVersionId: "version-1",
            fileId: "file-contract",
            uploadedByUserId: "user-contract",
            confirmedByUserId: null,
            confirmedAt: null,
            status: "pending_confirm",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-archive-1",
            settlementId: "settlement-1",
            fileId: "file-settlement",
            uploadedByUserId: "user-contract",
            confirmedByUserId: null,
            confirmedAt: null,
            status: "pending_confirm",
            createdAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "version-1", contractId: "contract-1", versionNo: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-001",
            temporaryCode: null,
            name: "材料采购合同"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            projectId: "project-1",
            code: "JS-001",
            periodLabel: "2026-07"
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-contract", originalName: "盖章合同.pdf", sizeBytes: 1024 },
          { id: "file-settlement", originalName: "签章结算单.pdf", sizeBytes: 2048 }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20);

    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "结算归档件",
        archiveStatus: "待确认",
        canDownload: false,
        disabledReason: "归档确认后开放下载"
      }),
      expect.objectContaining({
        documentType: "合同归档件",
        archiveStatus: "待确认",
        canDownload: false,
        disabledReason: "归档确认后开放下载"
      })
    ]);
    expect(result.summary.pending).toBe(2);
  });

  it("excludes spot procurement approval PDFs from GET /archives while preserving real spot payment vouchers and attachments", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-procurement-visible",
            projectId: "project-visible",
            code: "LXCG-001",
            supplierNameSnapshot: "甲材料店"
          }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-payment-approved",
            projectId: "project-visible",
            procurementId: "spot-procurement-visible",
            code: "LXFK-001",
            status: "paid"
          },
          {
            id: "spot-payment-pending",
            projectId: "project-visible",
            procurementId: "spot-procurement-visible",
            code: "LXFK-002",
            status: "approval_pending"
          }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            businessType: "spot_procurement_payment",
            businessId: "spot-payment-approved"
          }
        ])
      },
      // Even if a mock returns spot approval-form PDF rows, ArchiveService MUST ignore them
      pdfDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pdf-spot-version-orig",
            businessType: "spot_procurement_version",
            businessId: "spot-version-approved",
            fileId: "file-spot-version-pdf",
            templateKey: "spot_procurement_approval_original_v1",
            createdAt: new Date("2026-07-17T02:00:00.000Z")
          },
          {
            id: "pdf-spot-payment-approval",
            businessType: "spot_procurement_payment",
            businessId: "spot-payment-approved",
            fileId: "file-spot-payment-pdf",
            templateKey: "approval_form",
            createdAt: new Date("2026-07-17T03:00:00.000Z")
          }
        ])
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-execution-active",
            paymentId: "spot-payment-approved",
            voucherFileId: "file-spot-payment-voucher",
            executedByUserId: "finance-1",
            createdAt: new Date("2026-07-17T04:00:00.000Z"),
            voidedAt: null
          },
          {
            id: "spot-execution-unapproved",
            paymentId: "spot-payment-pending",
            voucherFileId: "file-spot-payment-voucher-pending",
            executedByUserId: "finance-1",
            createdAt: new Date("2026-07-17T04:30:00.000Z"),
            voidedAt: null
          }
        ])
      },
      spotProcurementPaymentInvoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-payment-invoice-1",
            paymentId: "spot-payment-approved",
            fileId: "file-spot-payment-invoice",
            uploadedByUserId: "finance-1",
            createdAt: new Date("2026-07-17T03:50:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-spot-version-pdf", originalName: "零星采购申请审批单.pdf", sizeBytes: 1024 },
          { id: "file-spot-payment-pdf", originalName: "零星材料付款审批单.pdf", sizeBytes: 2048 },
          { id: "file-spot-payment-voucher", originalName: "银行付款回单.pdf", sizeBytes: 4096 },
          { id: "file-spot-payment-invoice", originalName: "材料付款发票.pdf", sizeBytes: 3072 }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "finance-1", name: "财务甲" }]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-visible", name: "可见项目" }])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, ["project-visible"]);

    expect(prisma.spotProcurementVersion.findMany).not.toHaveBeenCalled();
    expect(prisma.pdfDocument.findMany).toHaveBeenCalledWith({
      where: {
        templateKey: "spot_procurement_receipt_v1",
        businessType: "spot_procurement_receipt"
      },
      orderBy: { createdAt: "desc" },
      take: 80
    });
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith({
      where: {
        status: "approved",
        businessType: "spot_procurement_payment",
        businessId: { in: ["spot-payment-approved", "spot-payment-pending"] }
      },
      orderBy: { updatedAt: "desc" },
      take: 160,
      select: { businessType: true, businessId: true }
    });
    expect(prisma.spotProcurementPaymentExecution.findMany).toHaveBeenCalledWith({
      where: { voidedAt: null },
      orderBy: { createdAt: "desc" },
      take: 80
    });
    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "零星材料付款凭证",
        businessRef: "LXFK-001",
        project: "可见项目",
        fileId: "file-spot-payment-voucher",
        confirmedBy: "财务甲",
        canDownload: true
      }),
      expect.objectContaining({
        documentType: "零星材料付款发票",
        businessRef: "LXFK-001",
        project: "可见项目",
        fileId: "file-spot-payment-invoice",
        confirmedBy: "财务甲",
        canDownload: true
      })
    ]);
    expect(result.rows.map((row) => row.documentType)).not.toEqual(
      expect.arrayContaining(["零星采购申请审批单", "零星材料付款审批单"])
    );
    expect(result.rows.map((row) => row.fileId)).not.toEqual(
      expect.arrayContaining([
        "file-spot-version-pdf",
        "file-spot-payment-pdf",
        "file-spot-payment-voucher-pending"
      ])
    );
  });

  it("excludes __superseded ArchiveRecord rows (both expense_claim__superseded and payment_request__superseded) from GET /archives", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      // Return active + superseded records to verify both DB where and JS defense-in-depth
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "arch-payment-active",
            businessType: "payment_request",
            businessId: "payment-1",
            fileId: "file-payment-active",
            departmentScope: "finance",
            createdAt: new Date("2026-12-28T03:00:00.000Z")
          },
          {
            id: "arch-payment-superseded",
            businessType: "payment_request__superseded",
            businessId: "payment-1",
            fileId: "file-payment-superseded",
            departmentScope: "finance",
            createdAt: new Date("2026-12-28T02:00:00.000Z")
          },
          {
            id: "arch-expense-superseded",
            businessType: "expense_claim__superseded",
            businessId: "claim-1",
            fileId: "file-expense-superseded",
            departmentScope: "finance",
            createdAt: new Date("2026-12-28T01:00:00.000Z")
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "payment-1", projectId: "project-1", contractVersionId: null, code: "FK-2026-001" }
        ])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-payment-active", originalName: "付款归档最新.pdf", sizeBytes: 2048 },
          { id: "file-payment-superseded", originalName: "付款归档已失效.pdf", sizeBytes: 1024 },
          { id: "file-expense-superseded", originalName: "报销付讫已失效.pdf", sizeBytes: 1024 }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }]) }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20);

    expect(prisma.archiveRecord.findMany).toHaveBeenCalledWith({
      take: 20,
      orderBy: { createdAt: "desc" },
      where: { NOT: { businessType: { endsWith: "__superseded" } } }
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      documentType: "付款凭证 PDF",
      businessRef: "FK-2026-001",
      fileId: "file-payment-active"
    });
    expect(result.rows.map((row) => row.fileId)).not.toEqual(
      expect.arrayContaining(["file-payment-superseded", "file-expense-superseded"])
    );
  });

  it("lists only the current formally reviewed receipt PDF and hides returned or revoked receipt pointers", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectExpenseRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      pdfDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pdf-receipt-reviewed",
            businessType: "spot_procurement_receipt",
            businessId: "receipt-reviewed",
            fileId: "file-receipt-reviewed",
            templateKey: "spot_procurement_receipt_v1",
            createdAt: new Date(
              "2026-07-17T10:00:00.000Z"
            )
          },
          {
            id: "pdf-receipt-revoked",
            businessType: "spot_procurement_receipt",
            businessId: "receipt-revoked",
            fileId: "file-receipt-revoked",
            templateKey: "spot_procurement_receipt_v1",
            createdAt: new Date(
              "2026-07-17T09:00:00.000Z"
            )
          }
        ])
      },
      spotProcurementReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "receipt-reviewed",
            projectId: "project-visible",
            procurementId: "procurement-reviewed",
            status: "reviewed",
            currentRevisionNo: 1
          },
          {
            id: "receipt-revoked",
            projectId: "project-visible",
            procurementId: "procurement-revoked",
            status: "review_revoked",
            currentRevisionNo: 2
          }
        ])
      },
      spotProcurementReceiptReview: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "review-approved",
            receiptId: "receipt-reviewed",
            receiptRevisionNo: 1,
            decision: "approved"
          },
          {
            id: "review-revoked",
            receiptId: "receipt-revoked",
            receiptRevisionNo: 1,
            decision: "revoked"
          }
        ])
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            businessId: "receipt-reviewed",
            metadata: {
              pdfDocumentId: "pdf-receipt-reviewed",
              newFileId: "file-receipt-reviewed",
              templateKey: "spot_procurement_receipt_v1",
              sourceSnapshotToken: {
                receiptId: "receipt-reviewed",
                receiptStatus: "reviewed",
                currentRevisionNo: 1,
                sourceRevisionNo: 1,
                reviewId: "review-approved",
                latestReviewId: "review-approved"
              }
            }
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "procurement-reviewed",
            projectId: "project-visible",
            code: "LXCG-RECEIPT-001",
            supplierNameSnapshot: "甲材料店"
          },
          {
            id: "procurement-revoked",
            projectId: "project-visible",
            code: "LXCG-RECEIPT-002",
            supplierNameSnapshot: "乙材料店"
          }
        ])
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-receipt-reviewed",
            originalName: "项目零星材料收货确认单.pdf",
            sizeBytes: 8192
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "project-visible",
            name: "可见项目"
          }
        ])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, [
      "project-visible"
    ]);

    expect(
      prisma.spotProcurementReceipt.findMany
    ).toHaveBeenCalledWith({
      where: {
        id: {
          in: ["receipt-reviewed", "receipt-revoked"]
        },
        projectId: { in: ["project-visible"] }
      },
      select: {
        id: true,
        projectId: true,
        procurementId: true,
        status: true,
        currentRevisionNo: true
      }
    });
    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "项目零星材料历史收货单",
        businessRef: "LXCG-RECEIPT-001",
        targetPath: "/零星采购/procurement-reviewed",
        project: "可见项目",
        fileId: "file-receipt-reviewed",
        archiveStatus: "收货复核已通过",
        canDownload: true,
        createdAt: expect.any(String)
      })
    ]);
    expect(result.rows.map((row) => row.fileId)).not.toContain(
      "file-receipt-revoked"
    );
  });

  it("archives only allocated active invoices and confirmed invoice evidence in visible projects", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "invoice-active",
            projectId: "project-visible",
            fileId: "file-invoice-active",
            sourceProcurementId: "procurement-1",
            uploadedByUserId: "finance-uploader",
            createdAt: new Date("2026-07-17T10:00:00.000Z")
          },
          {
            id: "invoice-without-allocation",
            projectId: "project-visible",
            fileId: "file-invoice-without-allocation",
            sourceProcurementId: "procurement-1",
            uploadedByUserId: "finance-uploader",
            createdAt: new Date("2026-07-17T13:00:00.000Z")
          }
        ])
      },
      invoiceLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "invoice-line-active",
            projectId: "project-visible",
            invoiceRecordId: "invoice-active"
          },
          {
            id: "invoice-line-without-allocation",
            projectId: "project-visible",
            invoiceRecordId: "invoice-without-allocation"
          }
        ])
      },
      invoiceAllocation: {
        findMany: jest.fn().mockResolvedValue([
          {
            invoiceLineId: "invoice-line-active",
            projectId: "project-visible",
            procurementId: "procurement-1"
          }
        ])
      },
      noInvoiceConfirmation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "no-invoice-confirmed",
            projectId: "project-visible",
            procurementId: "procurement-1",
            proofFileId: "file-no-invoice",
            submittedByUserId: "handler-1",
            reviewedByUserId: "finance-director",
            reviewedAt: new Date("2026-07-17T11:00:00.000Z"),
            createdAt: new Date("2026-07-17T10:30:00.000Z")
          }
        ])
      },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "invoice-exception-confirmed",
            projectId: "project-visible",
            procurementId: "procurement-1",
            proofFileId: "file-invoice-exception",
            submittedByUserId: "handler-1",
            reviewedByUserId: "finance-director",
            reviewedAt: new Date("2026-07-17T12:00:00.000Z"),
            createdAt: new Date("2026-07-17T11:30:00.000Z")
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "procurement-1",
            projectId: "project-visible",
            code: "LXCG-001",
            supplierNameSnapshot: "甲材料店"
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-invoice-active",
            originalName: "增值税发票.pdf",
            sizeBytes: 1024
          },
          {
            id: "file-no-invoice",
            originalName: "无票替代证明.jpg",
            sizeBytes: 2048
          },
          {
            id: "file-invoice-exception",
            originalName: "票据异常证明.pdf",
            sizeBytes: 4096
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "finance-uploader", name: "财务甲" },
          { id: "finance-director", name: "财务主管" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-visible", name: "可见项目" }
        ])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, ["project-visible"]);

    expect(prisma.invoiceRecord.findMany).toHaveBeenCalledWith({
      where: {
        status: "active",
        sourceBusinessType: "spot_procurement",
        sourceProcurementId: { not: null },
        projectId: { in: ["project-visible"] }
      },
      orderBy: { createdAt: "desc" },
      take: 80,
      select: {
        id: true,
        projectId: true,
        fileId: true,
        sourceProcurementId: true,
        uploadedByUserId: true,
        createdAt: true
      }
    });
    expect(prisma.invoiceAllocation.findMany).toHaveBeenCalledWith({
      where: {
        invoiceLineId: {
          in: ["invoice-line-active", "invoice-line-without-allocation"]
        },
        invalidatedAt: null,
        projectId: { in: ["project-visible"] }
      },
      select: {
        invoiceLineId: true,
        projectId: true,
        procurementId: true
      }
    });
    expect(prisma.noInvoiceConfirmation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: "confirmed",
          projectId: { in: ["project-visible"] }
        }
      })
    );
    expect(
      prisma.invoiceExceptionConfirmation.findMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: "confirmed",
          projectId: { in: ["project-visible"] }
        }
      })
    );
    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "零星采购票据异常证明",
        businessRef: "LXCG-001",
        fileId: "file-invoice-exception",
        archiveStatus: "票据异常已确认",
        confirmedBy: "财务主管"
      }),
      expect.objectContaining({
        documentType: "零星采购无票替代证明",
        businessRef: "LXCG-001",
        fileId: "file-no-invoice",
        archiveStatus: "无票已确认",
        confirmedBy: "财务主管"
      }),
      expect.objectContaining({
        documentType: "零星采购发票",
        businessRef: "LXCG-001",
        fileId: "file-invoice-active",
        archiveStatus: "有效发票",
        confirmedBy: "财务甲"
      })
    ]);
    expect(result.rows.map((row) => row.fileId)).not.toContain(
      "file-invoice-without-allocation"
    );
  });

  it("lists a lightweight active payment invoice as a spot-payment archive fact", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-invoice-1",
            paymentId: "spot-payment-1",
            fileId: "file-payment-invoice-1",
            uploadedByUserId: "handler-1",
            createdAt: new Date("2026-07-18T04:00:00.000Z")
          }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-payment-1",
            projectId: "project-visible",
            procurementId: "spot-procurement-1",
            code: "LXFK-2026-001",
            status: "approved_pending_payment"
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-procurement-1",
            projectId: "project-visible",
            code: "LXCG-2026-001",
            supplierNameSnapshot: null
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-payment-invoice-1",
            originalName: "商家发票.pdf",
            sizeBytes: 1024
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "handler-1", name: "采购经办人" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-visible", name: "试点项目" }
        ])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, ["project-visible"]);

    expect(prisma.spotProcurementPaymentInvoice.findMany).toHaveBeenCalledWith({
      where: { status: "active" },
      orderBy: { createdAt: "desc" },
      take: 80,
      select: {
        id: true,
        paymentId: true,
        fileId: true,
        uploadedByUserId: true,
        createdAt: true
      }
    });
    expect(result.rows).toEqual([
      expect.objectContaining({
        documentType: "零星材料付款发票",
        businessRef: "LXFK-2026-001",
        fileId: "file-payment-invoice-1",
        archiveStatus: "已上传",
        confirmedBy: "采购经办人"
      })
    ]);
  });

  it("lists confirmed contract signed_change_appendix files while excluding unconfirmed, rejected, invalidated, or invisible-project rows", async () => {
    const confirmedAt = new Date("2026-11-15T06:00:00.000Z");
    const prisma = {
      ...emptySpotArchivePrisma(),
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "appendix-confirmed",
            contractVersionId: "cv-visible",
            purpose: "signed_change_appendix",
            fileId: "file-appendix-ok",
            status: "active",
            invalidatedAt: null,
            uploadedByUserId: "u-staff",
            confirmedByUserId: "u-director",
            confirmedAt,
            createdAt: new Date("2026-11-14T06:00:00.000Z")
          },
          {
            id: "appendix-pending",
            contractVersionId: "cv-visible",
            purpose: "signed_change_appendix",
            fileId: "file-appendix-pending",
            status: "active",
            invalidatedAt: null,
            uploadedByUserId: "u-staff",
            confirmedByUserId: null,
            confirmedAt: null,
            createdAt: new Date("2026-11-16T06:00:00.000Z")
          },
          {
            id: "appendix-invalidated",
            contractVersionId: "cv-visible",
            purpose: "signed_change_appendix",
            fileId: "file-appendix-invalidated",
            status: "active",
            invalidatedAt: new Date("2026-11-16T07:00:00.000Z"),
            uploadedByUserId: "u-staff",
            confirmedByUserId: "u-director",
            confirmedAt,
            createdAt: new Date("2026-11-14T06:00:00.000Z")
          },
          {
            id: "appendix-other-project",
            contractVersionId: "cv-hidden",
            purpose: "signed_change_appendix",
            fileId: "file-appendix-hidden",
            status: "active",
            invalidatedAt: null,
            uploadedByUserId: "u-staff",
            confirmedByUserId: "u-director",
            confirmedAt,
            createdAt: new Date("2026-11-14T06:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-visible", contractId: "c-visible", versionNo: 1, signingSubjectType: "our_company" },
          { id: "cv-hidden", contractId: "c-hidden", versionNo: 1, signingSubjectType: "our_company" }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-visible",
            projectId: "project-visible",
            code: "HT-2026-100",
            temporaryCode: null,
            name: "钢结构施工合同",
            counterparty: "钢结构分包商",
            voidedAt: null
          },
          {
            id: "c-hidden",
            projectId: "project-hidden",
            code: "HT-2026-999",
            temporaryCode: null,
            name: "隐藏项目合同",
            counterparty: "其他单位",
            voidedAt: null
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-appendix-ok",
            originalName: "补充协议一.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            storageStatus: "active"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-staff", name: "合同员" },
          { id: "u-director", name: "合同部主管" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-visible", name: "可见项目" }
        ])
      }
    };
    const service = new ArchiveService(prisma as never);

    const result = await service.listRecent(20, ["project-visible"]);

    expect(prisma.contractFormalFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          purpose: "signed_change_appendix",
          status: "active",
          invalidatedAt: null,
          confirmedAt: { not: null },
          confirmedByUserId: { not: null }
        }
      })
    );
    expect(result.rows).toEqual([
      expect.objectContaining({
        id: "contract-signed-change-appendix-confirmed",
        contractId: "c-visible",
        contractNo: "HT-2026-100",
        documentType: "合同补充协议原件",
        businessRef: "HT-2026-100 / v1",
        fileId: "file-appendix-ok",
        fileSource: "补充协议一.pdf",
        archiveStatus: "已复核归档",
        confirmedBy: "合同部主管",
        canDownload: true,
        disabledReason: null
      })
    ]);
    expect(result.summary.contractArchives).toBe(1);
  });

  it("enforces per-project role scoping and domain isolation for contract_staff (P1-8)", async () => {
    const prisma = {
      ...emptySpotArchivePrisma(),
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办人" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-a", positionKey: "contract_staff" },
          { projectId: "project-b", positionKey: "employee" }
        ])
      },
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ca-a",
            contractVersionId: "cv-a",
            fileId: "file-ca-a",
            uploadedByUserId: "u-1",
            confirmedByUserId: "u-1",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          },
          {
            id: "ca-b",
            contractVersionId: "cv-b",
            fileId: "file-ca-b",
            uploadedByUserId: "u-1",
            confirmedByUserId: "u-1",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ar-expense-a",
            businessType: "project_expense_request",
            businessId: "exp-a",
            fileId: "file-exp-a",
            departmentScope: "finance",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-a", contractId: "c-a", versionNo: 1 },
          { id: "cv-b", contractId: "c-b", versionNo: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-a", projectId: "project-a", code: "HT-A", name: "A合同", counterparty: "甲" },
          { id: "c-b", projectId: "project-b", code: "HT-B", name: "B合同", counterparty: "乙" }
        ])
      },
      projectExpenseRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exp-a", projectId: "project-a", code: "FY-A", category: "reimbursement" }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-ca-a", originalName: "A合同.pdf", mimeType: "application/pdf", sizeBytes: 100 },
          { id: "file-ca-b", originalName: "B合同.pdf", mimeType: "application/pdf", sizeBytes: 100 },
          { id: "file-exp-a", originalName: "A报销.pdf", mimeType: "application/pdf", sizeBytes: 100 }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-a", name: "项目A" },
          { id: "project-b", name: "项目B" }
        ])
      }
    };
    const service = new ArchiveService(prisma as never);

    const contractResult = await service.listRecent(20, ["project-a", "project-b"], {}, "staff-a");
    expect(contractResult.rows.map((r) => r.id)).toEqual(["contract-ca-a"]);
    expect(prisma.spotProcurement.findMany).not.toHaveBeenCalled();

    // Now test finance_staff on project-a (and employee on project-b) can see expense archive of project-a, still not project-b
    prisma.projectMember.findMany.mockResolvedValue([
      { projectId: "project-a", positionKey: "finance_staff" },
      { projectId: "project-b", positionKey: "employee" }
    ]);
    const financeResult = await service.listRecent(20, ["project-a", "project-b"], {}, "finance-a");
    expect(financeResult.rows.map((r) => r.id).sort()).toEqual(["archive-ar-expense-a", "contract-ca-a"]);
  });

  it("enforces sensitiveBusinessReadAllowed on settlement archive rows for contract_staff, grants comprehensive_staff/director global full archive access, and isolates project_manager by project", async () => {
    const buildPrisma = (opts: {
      globalRoles?: string[];
      projectMembers?: Array<{ projectId: string; positionKey: string }>;
    }) => ({
      ...emptySpotArchivePrisma(),
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办人" }])
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { projectId: string | null } }) =>
          where.projectId === null
            ? (opts.globalRoles ?? []).map((key) => ({ positionId: `pos-${key}` }))
            : []
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-contract_staff", key: "contract_staff" },
          { id: "pos-comprehensive_staff", key: "comprehensive_staff" },
          { id: "pos-comprehensive_director", key: "comprehensive_director" },
          { id: "pos-project_manager", key: "project_manager" }
        ])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue(opts.projectMembers ?? [])
      },
      contractArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ca-a",
            contractVersionId: "cv-a",
            fileId: "file-ca-a",
            uploadedByUserId: "u-1",
            confirmedByUserId: "u-1",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          },
          {
            id: "ca-b",
            contractVersionId: "cv-b",
            fileId: "file-ca-b",
            uploadedByUserId: "u-1",
            confirmedByUserId: "u-1",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sa-a",
            settlementId: "set-a",
            fileId: "file-sa-a",
            uploadedByUserId: "u-1",
            confirmedByUserId: "u-1",
            confirmedAt: new Date("2026-07-01T09:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T08:30:00.000Z")
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ar-set-a",
            businessType: "settlement",
            businessId: "set-a",
            fileId: "file-ar-set-a",
            departmentScope: "contract",
            createdAt: new Date("2026-07-01T09:30:00.000Z")
          },
          {
            id: "ar-exp-a",
            businessType: "project_expense_request",
            businessId: "exp-a",
            fileId: "file-exp-a",
            departmentScope: "finance",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-a", contractId: "c-a", versionNo: 1 },
          { id: "cv-b", contractId: "c-b", versionNo: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-a", projectId: "project-a", code: "HT-A", name: "A合同", counterparty: "甲" },
          { id: "c-b", projectId: "project-b", code: "HT-B", name: "B合同", counterparty: "乙" }
        ])
      },
      settlement: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where?: { governanceVersion?: number } }) => {
          if (where?.governanceVersion === 1) return [];
          return [
            {
              id: "set-a",
              projectId: "project-a",
              contractVersionId: "cv-a",
              code: "JS-A",
              periodLabel: "第一期",
              preparedByUserId: "other-preparer"
            }
          ];
        })
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exp-a", projectId: "project-a", code: "FY-A", expenseType: "reimbursement" }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-ca-a", originalName: "A合同.pdf", mimeType: "application/pdf", sizeBytes: 100 },
          { id: "file-ca-b", originalName: "B合同.pdf", mimeType: "application/pdf", sizeBytes: 100 },
          { id: "file-sa-a", originalName: "A结算.pdf", mimeType: "application/pdf", sizeBytes: 100 },
          { id: "file-ar-set-a", originalName: "A结算留档.pdf", mimeType: "application/pdf", sizeBytes: 100 },
          { id: "file-exp-a", originalName: "A报销.pdf", mimeType: "application/pdf", sizeBytes: 100 }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-a", name: "项目A" },
          { id: "project-b", name: "项目B" }
        ])
      }
    });

    // 1) contract_staff: contract archive downloadable, settlement archive/record NOT downloadable
    const csResult = await new ArchiveService(
      buildPrisma({ globalRoles: ["contract_staff"] }) as never
    ).listRecent(20, ["project-a", "project-b"], {}, "cs-1");
    expect(csResult.rows.find((r) => r.id === "contract-ca-a")?.canDownload).toBe(true);
    expect(csResult.rows.find((r) => r.id === "settlement-sa-a")?.canDownload).toBe(false);
    expect(csResult.rows.find((r) => r.id === "archive-ar-set-a")?.canDownload).toBe(false);

    // 2) comprehensive_staff & comprehensive_director: global full archive access + downloadable settlement
    for (const role of ["comprehensive_staff", "comprehensive_director"]) {
      const result = await new ArchiveService(
        buildPrisma({ globalRoles: [role] }) as never
      ).listRecent(20, ["project-a", "project-b"], {}, `u-${role}`);
      expect(result.rows.map((r) => r.id).sort()).toEqual([
        "archive-ar-exp-a",
        "archive-ar-set-a",
        "contract-ca-a",
        "contract-ca-b",
        "settlement-sa-a"
      ]);
      expect(result.rows.find((r) => r.id === "settlement-sa-a")?.canDownload).toBe(true);
      expect(result.rows.find((r) => r.id === "archive-ar-set-a")?.canDownload).toBe(true);
    }

    // 3) project_manager on project-a ONLY: sees project-a (incl. non-contract expense & settlement), NEVER project-b
    const pmResult = await new ArchiveService(
      buildPrisma({
        projectMembers: [{ projectId: "project-a", positionKey: "project_manager" }]
      }) as never
    ).listRecent(20, ["project-a", "project-b"], {}, "pm-a");
    expect(pmResult.rows.map((r) => r.id).sort()).toEqual([
      "archive-ar-exp-a",
      "archive-ar-set-a",
      "contract-ca-a",
      "settlement-sa-a"
    ]);
    expect(pmResult.rows.some((r) => r.id === "contract-ca-b")).toBe(false);
    expect(pmResult.rows.find((r) => r.id === "settlement-sa-a")?.canDownload).toBe(true);
  });
});
