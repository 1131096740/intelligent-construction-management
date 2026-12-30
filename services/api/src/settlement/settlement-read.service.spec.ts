import { Decimal } from "@prisma/client/runtime/library";
import * as ExcelJS from "exceljs";
import { SettlementReadService } from "./settlement-read.service";

describe("SettlementReadService", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-07-08T00:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("exports only the visible settlement ledger rows and records the export audit", async () => {
    jest.useRealTimers();
    const prisma = {};
    const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 1000,
        channelsNotified: []
      })
    };
    const service = new SettlementReadService(
      prisma as never,
      undefined,
      audit as never,
      undefined,
      undefined,
      undefined,
      downloadAnomalyMonitor as never
    );
    jest.spyOn(service, "workbenchLedger").mockResolvedValue({
      rows: [
        {
          id: "JS-2026-031",
          settlementNo: "JS-2026-031",
          contractNo: "HT-2026-009",
          contractName: "总部综合楼施工合同",
          signingParty: "四川建工智管建筑工程有限公司",
          counterparty: "承建单位甲",
          initiatorName: "合同员甲",
          project: "总部综合楼",
          period: "2026-06",
          amount: "¥580,000.00",
          paymentTermsVersion: "v2",
          currentNode: "待归档确认",
          nodeTone: "primary",
          ownerDepartment: "合同部",
          pendingOwner: "合同部",
          stalledFor: "1 天",
          returnReason: "-",
          nextAction: "确认归档",
          createdAt: "2026-07-08T00:00:00.000Z",
          updatedAt: "2026/7/8 08:00:00"
        }
      ],
      meta: { page: 1, pageSize: 1, total: 1, totalPages: 1 },
      summary: {
        pending_action: 0,
        my_drafts: 0,
        in_approval: 0,
        pending_archive: 1,
        effective: 0,
        all: 1
      }
    });

    const result = await service.exportLedger(["project-1"], "finance-user");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);

    expect(service.workbenchLedger).toHaveBeenCalledWith(
      "effective",
      1,
      10_000,
      ["project-1"],
      "finance-user",
      undefined,
      { unpaged: true }
    );
    expect(result.fileName).toMatch(/^结算台账-\d{8}\.xlsx$/);
    expect(workbook.getWorksheet("结算台账")?.getRow(2).getCell(1).value).toBe(
      "JS-2026-031"
    );
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        actorUserId: "finance-user",
        action: "settlement.ledger.export",
        businessType: "settlement_ledger"
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "finance-user",
      fileCount: 1,
      totalBytes: result.buffer.length,
      source: "ledger_export",
      targetLabel: "结算台账（1 行）"
    });
  });

  it("fails closed when the settlement ledger export audit service is unavailable", async () => {
    jest.useRealTimers();
    const service = new SettlementReadService({} as never);
    jest.spyOn(service, "workbenchLedger").mockResolvedValue({
      rows: [],
      meta: { page: 1, pageSize: 0, total: 0, totalPages: 0 },
      summary: {
        pending_action: 0,
        my_drafts: 0,
        in_approval: 0,
        pending_archive: 0,
        effective: 0,
        all: 0
      }
    });

    await expect(service.exportLedger(["project-1"], "finance-user")).rejects.toThrow(
      "结算台账导出审计服务暂不可用"
    );
  });

  it.each([
    ["draft", false], ["in_approval", false], ["approval_pending", false],
    ["approval_rejected", false], ["withdrawn", false], ["voided", false],
    ["pending_generation", true], ["approved_pending_archive", true], ["archive_pending", true],
    ["pending_archive_confirm", true], ["effective", true], ["partially_paid", true], ["paid", true]
  ])("shows formal settlement download availability for %s", (status, enabled) => {
    const service = new SettlementReadService({} as never) as unknown as {
      settlementActions(status: string, roles: string[], files: []): Array<{ key: string; enabled: boolean; disabledReason?: string }>;
    };
    const action = service.settlementActions(status as string, ["contract_staff"], [])
      .find((item) => item.key === "download_approval_form");
    expect(action?.enabled).toBe(enabled);
    if (!enabled) expect(action?.disabledReason).toBe("仅最终审批通过后可下载正式结算单");
  });

  it("does not expose settlement PDF generation to read-only ledger users", () => {
    const service = new SettlementReadService({} as never) as unknown as {
      settlementActions(
        status: string,
        roleKeys: string[],
        archiveFiles: []
      ): Array<{ key: string; enabled: boolean }>;
    };

    const actions = service.settlementActions(
      "effective",
      ["finance_staff"],
      []
    );

    expect(actions.find((action) => action.key === "generate_pdf_archive")?.enabled).toBe(false);
  });

  it("shows governed counterparty and final evidence without reading legacy archive rows", async () => {
    const prisma = {
      settlementDraft: {
        findFirst: jest.fn().mockResolvedValue({ id: "draft-1" })
      },
      settlementSignedDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "original-1",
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
            purpose: "final_internal_signed_copy",
            fileId: "file-final",
            status: "active",
            generationStatus: "completed",
            uploadedByUserId: null,
            generatedByUserId: "system-user",
            confirmedByUserId: null,
            confirmedAt: null,
            createdAt: new Date("2026-07-17T02:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: { findMany: jest.fn() },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-original",
            originalName: "乙方签章原件.pdf",
            mimeType: "application/pdf",
            sizeBytes: 100,
            storageStatus: "active"
          },
          {
            id: "file-final",
            originalName: "我方签名合成件.pdf",
            mimeType: "application/pdf",
            sizeBytes: 120,
            storageStatus: "active"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "staff-1", name: "合同员" },
          { id: "system-user", name: "系统任务" }
        ])
      }
    };
    const service = new SettlementReadService(prisma as never) as unknown as {
      settlementArchiveFilesForSettlement(settlement: {
        id: string;
        governanceVersion: number;
      }): Promise<Array<{
        purposeKey?: string;
        generationStatus?: string;
        canDownload: boolean;
        downloadability?: string;
      }>>;
    };

    const files = await service.settlementArchiveFilesForSettlement({
      id: "settlement-1",
      governanceVersion: 1
    });

    expect(files).toEqual([
      expect.objectContaining({
        purposeKey: "counterparty_signed_original",
        generationStatus: "not_applicable",
        canDownload: true,
        downloadability: "available"
      }),
      expect.objectContaining({
        purposeKey: "final_internal_signed_copy",
        generationStatus: "completed",
        canDownload: true,
        downloadability: "available"
      })
    ]);
    expect(prisma.settlementArchiveFile.findMany).not.toHaveBeenCalled();
  });

  it("does not advertise a governed evidence file when storage is inactive", async () => {
    const prisma = {
      settlementDraft: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementSignedDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "final-1",
            purpose: "final_internal_signed_copy",
            fileId: "file-final",
            status: "active",
            generationStatus: "completed",
            uploadedByUserId: null,
            generatedByUserId: null,
            confirmedByUserId: null,
            confirmedAt: null,
            createdAt: new Date()
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-final",
            originalName: "final.pdf",
            mimeType: "application/pdf",
            sizeBytes: 100,
            storageStatus: "deleted"
          }
        ])
      }
    };
    const service = new SettlementReadService(prisma as never) as unknown as {
      settlementArchiveFilesForSettlement(settlement: {
        id: string;
        governanceVersion: number;
      }): Promise<Array<{ canDownload: boolean; downloadability?: string }>>;
    };

    await expect(
      service.settlementArchiveFilesForSettlement({
        id: "settlement-1",
        governanceVersion: 1
      })
    ).resolves.toEqual([
      expect.objectContaining({ canDownload: false, downloadability: "unavailable" })
    ]);
  });

  it("gives only the contract director a retry action after governed generation fails", () => {
    const service = new SettlementReadService({} as never) as unknown as {
      settlementActions(
        status: string,
        roleKeys: string[],
        files: [],
        governanceVersion: number,
        generationFailed: boolean
      ): Array<{ key: string; enabled: boolean }>;
      statusView(status: string, generationFailed?: boolean): { label: string };
      nextActionLabel(status: string, generationFailed?: boolean): string;
    };
    const directorActions = service.settlementActions(
      "pending_generation",
      ["contract_director"],
      [],
      1,
      true
    );
    const staffActions = service.settlementActions(
      "pending_generation",
      ["contract_staff"],
      [],
      1,
      true
    );
    const processingActions = service.settlementActions(
      "pending_generation",
      ["contract_director"],
      [],
      1,
      false
    );

    expect(directorActions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "retry_signed_document_generation", enabled: true })
      ])
    );
    expect(staffActions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "retry_signed_document_generation", enabled: false })
      ])
    );
    expect(processingActions.map((action) => action.key)).not.toContain(
      "retry_signed_document_generation"
    );
    expect(directorActions.map((action) => action.key)).not.toContain("generate_pdf_archive");
    expect(service.statusView("pending_generation", true).label).toBe(
      "最终结算文件生成失败"
    );
    expect(service.nextActionLabel("pending_generation", true)).toContain(
      "审批结果不受影响"
    );
  });

  it("offers generation recovery only for interrupted or stale claims", () => {
    const service = new SettlementReadService({} as never) as unknown as {
      signedDocumentGenerationNeedsRetry(claim: unknown): boolean;
    };
    const now = Date.now();

    expect(service.signedDocumentGenerationNeedsRetry(null)).toBe(true);
    expect(service.signedDocumentGenerationNeedsRetry({
      status: "failed", claimedAt: new Date(now), uploadedFileId: null,
      safeFailureCode: "activation_failed"
    })).toBe(true);
    expect(service.signedDocumentGenerationNeedsRetry({
      status: "uploaded", claimedAt: new Date(now), uploadedFileId: "file-1",
      safeFailureCode: null
    })).toBe(true);
    expect(service.signedDocumentGenerationNeedsRetry({
      status: "pending", claimedAt: new Date(now - 6 * 60 * 1000),
      uploadedFileId: null, safeFailureCode: null
    })).toBe(true);
    expect(service.signedDocumentGenerationNeedsRetry({
      status: "pending", claimedAt: new Date(now), uploadedFileId: null,
      safeFailureCode: null
    })).toBe(false);
  });

  it("builds settlement ledger rows and summary from persisted settlements", async () => {
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            paymentTermsVersionId: "terms-version-2",
            code: "JS-2026-031",
            periodLabel: "2026-06",
            status: "archive_pending",
            amountCents: 58000000n,
            updatedAt: new Date("2026-06-30T10:00:00.000Z")
          },
          {
            id: "settlement-2",
            projectId: "project-1",
            contractId: "contract-1",
            paymentTermsVersionId: "terms-version-2",
            code: "JS-2026-032",
            periodLabel: "2026-07",
            status: "effective",
            amountCents: 62000000n,
            updatedAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            code: "HT-2026-009",
            temporaryCode: null
          }
        ])
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "terms-version-2",
            versionNo: 2
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "project-1",
            name: "总部综合楼"
          }
        ])
      }
    };
    const service = new SettlementReadService(prisma as never);

    const ledger = await service.listRecent();

    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      take: 100,
      orderBy: { createdAt: "desc" }
    });
    expect(ledger.rows[0]).toMatchObject({
      id: "JS-2026-031",
      settlementNo: "JS-2026-031",
      contractNo: "HT-2026-009",
      project: "总部综合楼",
      period: "2026-06",
      amount: "¥580,000.00",
      paymentTermsVersion: "v2",
      currentNode: "主管确认归档",
      nodeTone: "primary",
      ownerDepartment: "合同部主管",
      pendingOwner: "合同部主管",
      stalledFor: "7天",
      returnReason: "-",
      nextAction: "主管确认归档"
    });
    expect(ledger.summary).toEqual({
      total: 2,
      inApproval: 0,
      pendingArchive: 1,
      effective: 1,
      payable: 1
    });
  });

  it("filters settlement ledger by visible projects", async () => {
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findMany: jest.fn()
      },
      paymentTermsVersion: {
        findMany: jest.fn()
      },
      project: {
        findMany: jest.fn()
      }
    };
    const service = new SettlementReadService(prisma as never);

    await service.listRecent(20, ["project-1"]);

    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      where: { projectId: { in: ["project-1"] } },
      take: 20,
      orderBy: { createdAt: "desc" }
    });
  });

  it("does not expose internal settlement status values in read model labels", () => {
    const service = new SettlementReadService({} as never);
    const statusView = (service as unknown as { statusView(status: string): { label: string } })
      .statusView;

    expect(statusView.call(service, "in_approval").label).toBe("审批中");
    expect(statusView.call(service, "partially_paid").label).toBe("部分已付款");
    expect(statusView.call(service, "paid").label).toBe("已付款");
    expect(statusView.call(service, "internal_status").label).toBe("结算状态未读取");
  });

  it("builds settlement detail from persisted settlement and payment terms", async () => {
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-2",
          code: "JS-2026-031",
          periodLabel: "2026-06",
          status: "effective",
          sourceType: "historical_takeover",
          amountCents: 58000000n,
          payableAmountCents: 46400000n,
          invoiceTypeSnapshot: "vat_special",
          taxFactRevisionSnapshot: 3,
          updatedAt: new Date("2026-07-01T08:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          currentVersionId: "contract-version-2"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1,
          invoiceType: "vat_general",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Decimal("9"),
          taxFactRevision: 4
        })
      },
      contractTaxFactRevision: {
        findFirst: jest.fn().mockResolvedValue({
          revisionNo: 3,
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Decimal("13")
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-2",
          versionNo: 2
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            name: "进度款",
            ratioBps: 8500,
            dueDays: 20,
            requiresInvoice: true,
            triggerEvent: "结算归档确认生效"
          }
        ])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          code: "FK-2026-011",
          status: "approved_pending_payment"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-1",
            status: "approved_pending_payment",
            requestedAmountCents: 20000000n,
            paidAmountCents: 5000000n
          },
          {
            id: "payment-void",
            status: "rejected",
            requestedAmountCents: 1000000n,
            paidAmountCents: 0n
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 5000000n }])
      },
      settlementLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "line-1",
            sourceType: "contract_bill_row",
            name: "钢筋材料",
            unit: "吨",
            quantity: { toString: () => "1.230000" },
            unitPriceCents: null,
            unitPriceSnapshot: new Decimal("4.56"),
            taxRatePercentSnapshot: new Decimal("13"),
            pricingModeSnapshot: "tax_inclusive",
            calculationMode: "normal_auto",
            amountCents: 561n,
            taxExclusiveAmountCents: 496n,
            taxAmountCents: 65n,
            reason: null,
            overageReason: "现场实际工程量超出预计清单",
            remark: "本期完成量"
          },
          {
            id: "line-2",
            sourceType: "manual_adjustment",
            name: "现场扣款",
            unit: null,
            quantity: null,
            unitPriceCents: null,
            unitPriceSnapshot: null,
            taxRatePercentSnapshot: null,
            pricingModeSnapshot: null,
            calculationMode: "manual_adjustment",
            amountCents: -200000n,
            taxExclusiveAmountCents: null,
            taxAmountCents: null,
            reason: "项目确认扣款",
            remark: null
          }
        ])
      },
      settlementLineAttachment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-archive-1",
            fileId: "file-settlement-1",
            uploadedByUserId: "user-upload",
            confirmedByUserId: "user-confirm",
            confirmedAt: new Date("2026-07-01T10:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-settlement-1",
            originalName: "JS-2026-031-签章结算单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-upload", name: "合同员" },
          { id: "user-confirm", name: "合同主管" }
        ])
      },
      contractTakeoverBalanceEntry: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            { id: "deduction-1", amountCents: 10_000_000n }
          ])
          .mockResolvedValueOnce([])
      },
      businessEntrySubmissionSnapshot: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new SettlementReadService(prisma as never);

    const detail = await service.getDetail("JS-2026-031");

    expect(prisma.settlement.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "JS-2026-031" }, { code: "JS-2026-031" }] }
    });
    expect(detail.id).toBe("JS-2026-031");
    expect(detail.settlementId).toBe("settlement-1");
    expect(detail.title).toBe("JS-2026-031 · 2026-06结算单");
    expect(detail.baseInfo).toContainEqual({ label: "关联合同", value: "HT-2026-009 · 幕墙分包合同" });
    expect(detail.baseInfo).toContainEqual({ label: "结算性质", value: "历史接管期初结算" });
    expect(detail.baseInfo).toContainEqual({ label: "结算金额", value: "¥580,000.00" });
    expect(detail.taxFactSummary).toEqual([
      { label: "发票类型", value: "增值税专用发票" },
      { label: "税率模式", value: "单一税率" },
      { label: "默认税率", value: "13%" },
      { label: "税务信息版本", value: "3" }
    ]);
    expect(detail.paymentRules[0]).toMatchObject({
      id: "stage-progress",
      stage: "进度款",
      ratio: "85%",
      accountPeriod: "20天",
      invoiceRequirement: "需提供发票",
      triggerCondition: "结算归档确认生效",
      paymentRequestStatus: "已批待付"
    });
    expect(detail.payableCalculation.items).toEqual([
      { label: "本期结算金额", value: "¥580,000.00" },
      { label: "本期期初应付", value: "¥564,000.00" },
      {
        label: "历史预付款抵扣",
        value: "¥100,000.00",
        tone: "warning"
      },
      {
        label: "抵扣后可申请金额",
        value: "¥464,000.00",
        tone: "success"
      },
      { label: "已申请付款", value: "¥200,000.00", tone: "warning" },
      { label: "已实付金额", value: "¥50,000.00" },
      { label: "剩余可申请", value: "¥264,000.00", tone: "primary" }
    ]);
    expect(detail.settlementLines).toEqual([
      {
        id: "line-1",
        sourceType: "contract_bill_row",
        sourceLabel: "合同清单项",
        name: "钢筋材料",
        unit: "吨",
        quantity: "1.23",
        unitPrice: "¥4.56（含税）",
        taxInclusiveUnitPrice: "¥4.56",
        taxExclusiveUnitPrice: "¥4.04",
        taxRate: "13%",
        calculationMode: "normal_auto",
        amount: "¥5.61",
        amountCents: "561",
        taxInclusiveAmount: "¥5.61",
        taxExclusiveAmount: "¥4.96",
        taxAmount: "¥0.65",
        taxBreakdownNote: "-",
        reason: "-",
        overageReason: "现场实际工程量超出预计清单",
        remark: "本期完成量"
      },
      {
        id: "line-2",
        sourceType: "manual_adjustment",
        sourceLabel: "手工调整项",
        name: "现场扣款",
        unit: "-",
        quantity: "-",
        unitPrice: "-",
        taxInclusiveUnitPrice: "-",
        taxExclusiveUnitPrice: "-",
        taxRate: "-",
        calculationMode: "manual_adjustment",
        amount: "¥-2,000.00",
        amountCents: "-200000",
        taxInclusiveAmount: "¥-2,000.00",
        taxExclusiveAmount: "-",
        taxAmount: "-",
        taxBreakdownNote: "人工调整，不适用合同单价税额拆分",
        reason: "项目确认扣款",
        overageReason: "-",
        remark: "-"
      }
    ]);
    expect(detail.archiveFiles).toEqual([
      {
        recordId: "settlement-archive-1",
        fileId: "file-settlement-1",
        fileName: "JS-2026-031-签章结算单.pdf",
        purpose: "结算签章归档件",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        status: "confirmed",
        statusLabel: "已确认",
        uploadedByName: "合同员",
        uploadedAt: "2026-07-01T09:00:00.000Z",
        confirmedByName: "合同主管",
        confirmedAt: "2026-07-01T10:00:00.000Z",
        canDownload: true,
        disabledReason: null
      }
    ]);
    expect(prisma.contractVersion.findUnique).toHaveBeenCalledWith({ where: { id: "contract-version-1" } });
    expect(detail.chainLinks.map((link) => link.to)).toEqual([
      "/contracts/HT-2026-009?versionId=contract-version-1&sourceDocument=1",
      "/payments/FK-2026-011",
      "/archives",
      "/audit"
    ]);
  });

  it("keeps pending settlement archive files unavailable for download", async () => {
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-2",
          paymentTermsVersionId: "terms-version-2",
          code: "JS-2026-031",
          periodLabel: "2026-06",
          status: "archive_pending",
          amountCents: 58000000n,
          updatedAt: new Date("2026-07-01T08:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "contract-version-2", versionNo: 2 })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "terms-version-2", versionNo: 2 })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-archive-1",
            fileId: "file-settlement-1",
            uploadedByUserId: "user-upload",
            confirmedByUserId: null,
            confirmedAt: null,
            status: "pending_confirm",
            createdAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-settlement-1",
            originalName: "JS-2026-031-签章结算单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-upload", name: "合同员" }])
      },
      businessEntrySubmissionSnapshot: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new SettlementReadService(prisma as never);

    const detail = await service.getDetail("JS-2026-031");

    expect(detail.archiveFiles).toContainEqual(
      expect.objectContaining({
        fileId: "file-settlement-1",
        status: "pending_confirm",
        statusLabel: "待确认",
        canDownload: false,
        disabledReason: "归档确认后开放下载"
      })
    );
  });

  it("does not expose internal user accounts when settlement archive operator names are unavailable", async () => {
    const prisma = {
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-archive-1",
            fileId: "file-settlement-1",
            uploadedByUserId: "upload-internal-id",
            confirmedByUserId: "confirm-internal-id",
            confirmedAt: new Date("2026-07-01T10:00:00.000Z"),
            status: "confirmed",
            createdAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-settlement-1",
            originalName: "签章结算单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new SettlementReadService(prisma as never);
    const archiveFiles = await (
      service as unknown as {
        settlementArchiveFilesForSettlement(id: string): Promise<
          Array<{ uploadedByName: string; confirmedByName: string | null }>
        >;
      }
    ).settlementArchiveFilesForSettlement("settlement-1");

    expect(archiveFiles[0]).toMatchObject({
      uploadedByName: "上传人未读取",
      confirmedByName: "确认人未读取"
    });
  });

  it("exposes enabled payment and finance recovery actions for effective settlements", async () => {
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-2",
          paymentTermsVersionId: "terms-version-2",
          code: "JS-2026-031",
          periodLabel: "2026-06",
          status: "effective",
          amountCents: 58000000n,
          updatedAt: new Date("2026-07-01T08:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "contract-version-2", versionNo: 2 })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "terms-version-2", versionNo: 2 })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      businessEntrySubmissionSnapshot: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["project_manager"])
    };
    const service = new SettlementReadService(prisma as never, projectVisibility as never);

    const detail = await service.getDetail("JS-2026-031", undefined, "user-pm");

    expect(projectVisibility.effectiveRoleKeys).toHaveBeenCalledWith("user-pm", "project-1");
    expect(detail.primaryAction).toBe("create_payment");
    expect(detail.availableActions).toContainEqual({
      key: "create_payment",
      label: "发起付款申请",
      kind: "primary",
      enabled: true,
      disabledReason: null,
      requiredAction: "payment.create"
    });
    expect(detail.availableActionKeys).toContain("create_payment");
    projectVisibility.effectiveRoleKeys.mockResolvedValue(["finance_staff"]);
    const financeDetail = await service.getDetail(
      "JS-2026-031",
      undefined,
      "user-finance"
    );
    expect(financeDetail.availableActionKeys).toEqual(
      expect.arrayContaining(["record_recovery", "reverse_recovery"])
    );
    expect(detail.disabledReasons).toEqual([]);
  });

  it("does not expose settlement detail outside visible projects", async () => {
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new SettlementReadService(prisma as never);

    await expect(service.getDetail("JS-2026-031", ["project-1"])).rejects.toThrow(
      "未找到该结算单，请刷新结算台账后重试"
    );
    expect(prisma.settlement.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: "JS-2026-031" }, { code: "JS-2026-031" }],
        projectId: { in: ["project-1"] }
      }
    });
  });

  it("uses Chinese business errors when settlement detail related records are missing", async () => {
    function prismaWithMissingRelated(overrides: {
      contract?: unknown;
      contractVersion?: unknown;
      terms?: unknown;
    }) {
      return {
        settlement: {
          findFirst: jest.fn().mockResolvedValue({
            id: "settlement-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            code: "JS-2026-031",
            periodLabel: "2026-06",
            status: "effective",
            sourceType: "settlement",
            amountCents: 1000000n,
            payableAmountCents: 800000n
          })
        },
        contract: {
          findUnique: jest
            .fn()
            .mockResolvedValue("contract" in overrides ? overrides.contract : { id: "contract-1" })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue(
            "contractVersion" in overrides
              ? overrides.contractVersion
              : { id: "contract-version-1" }
          )
        },
        paymentTermsVersion: {
          findUnique: jest
            .fn()
            .mockResolvedValue("terms" in overrides ? overrides.terms : { id: "terms-version-1" })
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue([])
        }
      };
    }

    await expect(
      new SettlementReadService(
        prismaWithMissingRelated({ contract: null }) as never
      ).getDetail("JS-2026-031")
    ).rejects.toThrow("未找到结算关联合同，请刷新结算台账后重试");

    await expect(
      new SettlementReadService(
        prismaWithMissingRelated({ contractVersion: null }) as never
      ).getDetail("JS-2026-031")
    ).rejects.toThrow("未找到结算关联合同版本，请刷新结算台账后重试");

    await expect(
      new SettlementReadService(prismaWithMissingRelated({ terms: null }) as never).getDetail(
        "JS-2026-031"
      )
    ).rejects.toThrow("未找到结算绑定的付款条款版本，请刷新结算台账后重试");
  });

  it("does not borrow current contract tax facts for a legacy settlement without snapshots", async () => {
    const service = new SettlementReadService({} as never) as unknown as {
      taxFactSummary(
        settlement: {
          contractVersionId: string;
          invoiceTypeSnapshot: string | null;
          taxFactRevisionSnapshot: number | null;
        },
        contractVersion: {
          invoiceType: string | null;
          taxMode: string | null;
          defaultTaxRatePercent: Decimal | null;
          taxFactRevision: number;
        },
        lines: []
      ): Promise<Array<{ label: string; value: string }>>;
    };

    await expect(
      service.taxFactSummary(
        {
          contractVersionId: "contract-version-1",
          invoiceTypeSnapshot: null,
          taxFactRevisionSnapshot: null
        },
        {
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Decimal("13"),
          taxFactRevision: 4
        },
        []
      )
    ).resolves.toEqual([
      { label: "发票类型", value: "—" },
      { label: "税率模式", value: "—" },
      { label: "默认税率", value: "—" },
      { label: "税务信息版本", value: "历史结算未保存" }
    ]);
  });

  it("does not expose a marker-drift draft after an exact formal settlement shadows it", async () => {
    const now = new Date("2026-07-20T01:00:00.000Z");
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([{
          id: "settlement-1",
          code: "JS-2026-031",
          processId: "process-1",
          contractId: "c1",
          contractVersionId: "v1",
          projectId: "p1",
          periodLabel: "2026-07",
          status: "approval_pending",
          amountCents: 100n,
          paymentTermsVersionId: "terms-1",
          preparedByUserId: "u1",
          updatedAt: now
        }])
      },
      settlementDraft: {
        findMany: jest.fn().mockResolvedValue([{
          id: "draft-shadow",
          code: "JS-2026-031",
          processId: "process-1",
          contractId: "c1",
          contractVersionId: "v1",
          projectId: "p1",
          periodLabel: "2026-07",
          status: "draft",
          ownerUserId: "u1",
          revision: 3,
          submittedSettlementId: null,
          submittedAt: null,
          updatedAt: now,
          abandonedAt: null,
          abandonReason: null
        }])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c1", code: "HT-1", temporaryCode: null }
        ])
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "terms-1", versionNo: 1 }])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }])
      },
      settlementSignedDocument: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractSettlementProcess: {
        findMany: jest.fn().mockResolvedValue([
          { id: "process-1", settlementId: "settlement-1" }
        ])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new SettlementReadService(prisma as never);

    const workbench = await service.workbenchLedger(
      "my_drafts",
      1,
      20,
      ["p1"],
      "u1"
    );
    expect(workbench.rows).toEqual([]);
    expect(workbench.summary.my_drafts).toBe(0);
  });

  it("projects settlement root workbench views from authoritative pending work and preserves owned drafts", async () => {
    const now = new Date("2026-07-23T01:00:00.000Z");
    const settlement = (
      id: string,
      status: string,
      preparedByUserId: string | null = "u1"
    ) => ({
      id, code: `JS-${id}`, contractId: "c1", projectId: "p1", periodLabel: "2026-07",
      status, amountCents: 100n, paymentTermsVersionId: "terms-1", preparedByUserId, updatedAt: now
    });
    const prisma = {
      settlement: { findMany: jest.fn().mockResolvedValue([
        settlement("effective", "effective"),
        settlement("approval", "approval_pending"),
        settlement("archive", "pending_archive_confirm"),
        settlement("returned", "approval_rejected"),
        settlement("voided", "voided", "other-user")
      ]) },
      settlementDraft: { findMany: jest.fn().mockResolvedValue([
        { id: "draft-1", code: "JSC-1", contractId: "c1", projectId: "p1", periodLabel: "2026-07", status: "draft", ownerUserId: "u1", revision: 1, updatedAt: now, abandonedAt: null, abandonReason: null },
        { id: "draft-2", code: "JSC-2", contractId: "c1", projectId: "p1", periodLabel: "2026-06", status: "abandoned", ownerUserId: "u1", revision: 2, updatedAt: now, abandonedAt: now, abandonReason: "不再继续" }
      ]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c1", code: "HT-1", temporaryCode: null }]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "terms-1", versionNo: 1 }]) },
      settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractSettlementProcess: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const me = {
      getSettlementPendingWorkItems: jest.fn().mockResolvedValue([
        { businessType: "settlement", businessId: "archive" }
      ])
    };
    const service = new SettlementReadService(prisma as never, {effectiveRoleKeys: async () => ["contract_director"]} as never, undefined, me as never);

    const pending = await service.workbenchLedger("pending_action", 1, 20, ["p1"], "u1");
    expect(pending.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ settlementId: "archive", status: "pending_archive_confirm" })
    ]));
    expect(pending.rows).toHaveLength(1);
    expect(pending.summary).toEqual({
      pending_action: 1, my_drafts: 1, in_approval: 1, pending_archive: 1, effective: 1, all: 7
    });

    const all = await service.workbenchLedger("all", 1, 20, ["p1"], "u1");
    expect(all.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "draft-2", abandonReason: "不再继续", copyAvailable: false }),
      expect.objectContaining({ settlementId: "approval", status: "approval_pending", nextAction: "查看历史审批" }),
      expect.objectContaining({ settlementId: "returned", status: "approval_rejected" }),
      expect.objectContaining({ settlementId: "voided", status: "voided" })
    ]));
    expect(me.getSettlementPendingWorkItems).toHaveBeenCalledWith("u1");
  });

  it("counts partially_paid and paid settlements as effective while only effective/partially_paid are payable", async () => {
    const now = new Date("2026-07-08T00:00:00.000Z");
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "s-eff", code: "JS-1", contractId: "c1", projectId: "p1", contractVersionId: "v1", periodLabel: "2026-05", status: "effective", amountCents: 100n, paymentTermsVersionId: "t1", updatedAt: now },
          { id: "s-part", code: "JS-2", contractId: "c1", projectId: "p1", contractVersionId: "v1", periodLabel: "2026-06", status: "partially_paid", amountCents: 200n, paymentTermsVersionId: "t1", updatedAt: now },
          { id: "s-paid", code: "JS-3", contractId: "c1", projectId: "p1", contractVersionId: "v1", periodLabel: "2026-07", status: "paid", amountCents: 300n, paymentTermsVersionId: "t1", updatedAt: now }
        ])
      },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c1", code: "HT-1", temporaryCode: null, name: "合同", counterparty: "乙方" }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "t1", versionNo: 1 }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) }
    };
    const service = new SettlementReadService(prisma as never);
    const list = await service.listRecent(20);
    expect(list.summary).toMatchObject({ total: 3, effective: 3, payable: 2 });

    const matches = (service as unknown as {
      matchesWorkbenchView(view: string, s: { id: string; status: string }, pending: ReadonlySet<string>): boolean;
    }).matchesWorkbenchView;
    expect(matches("effective", { id: "s-eff", status: "effective" }, new Set())).toBe(true);
    expect(matches("effective", { id: "s-part", status: "partially_paid" }, new Set())).toBe(true);
    expect(matches("effective", { id: "s-paid", status: "paid" }, new Set())).toBe(true);

    const settlementActions = (service as unknown as {
      settlementActions(status: string, roleKeys: string[], archiveFiles: Array<{ canDownload: boolean }>): Array<{ key: string }>;
    }).settlementActions;
    expect(settlementActions.call(service, "partially_paid", ["contract_staff"], [{ canDownload: true }]).map((a) => a.key)).toEqual(
      expect.arrayContaining(["create_payment", "download_archive"])
    );
    expect(settlementActions.call(service, "paid", ["contract_staff"], [{ canDownload: true }]).map((a) => a.key)).toContain("download_archive");
    expect(settlementActions.call(service, "paid", ["contract_staff"], [{ canDownload: true }]).map((a) => a.key)).not.toContain("create_payment");
  });

  it("supports server-side keyword, projectId, status, and archiveStatus filters on workbenchLedger with strict enum validation and scope boundaries", async () => {
    const baseTime = new Date("2026-07-23T01:00:00.000Z").getTime();
    const makeSettlement = (
      id: string,
      projectId: string,
      contractId: string,
      status: string,
      offsetMinutes: number,
      preparedByUserId = "u1"
    ) => ({
      id,
      code: `JS-${id.toUpperCase()}`,
      contractId,
      contractVersionId: `cv-${contractId}`,
      projectId,
      periodLabel: "2026-07",
      status,
      amountCents: 100_00n,
      paymentTermsVersionId: "terms-1",
      preparedByUserId,
      updatedAt: new Date(baseTime + offsetMinutes * 60_000)
    });
    const allSettlements = [
      makeSettlement("eff-p1", "p1", "c1", "effective", 6),
      makeSettlement("arch-p1", "p1", "c1", "pending_archive_confirm", 5),
      makeSettlement("appr-p2", "p2", "c2", "approval_pending", 4),
      makeSettlement("paid-p2", "p2", "c2", "paid", 3),
      makeSettlement("void-p2", "p2", "c2", "voided", 2),
      makeSettlement("unreadable-p1", "p1", "c1", "effective", 1, "other-user")
    ];
    const allDrafts = [
      {
        id: "draft-p1",
        code: "JSC-DRAFT-P1",
        contractId: "c1",
        projectId: "p1",
        periodLabel: "2026-07",
        status: "draft",
        ownerUserId: "u1",
        revision: 1,
        updatedAt: new Date(baseTime + 7 * 60_000),
        abandonedAt: null,
        abandonReason: null
      }
    ];
    const prisma = {
      settlement: {
        findMany: jest.fn(({ where }: { where: { projectId: { in: string[] } } }) =>
          Promise.resolve(
            allSettlements.filter((item) => where.projectId.in.includes(item.projectId))
          )
        )
      },
      settlementDraft: {
        findMany: jest.fn(({ where }: { where: { projectId: { in: string[] }; ownerUserId: string } }) =>
          Promise.resolve(
            allDrafts.filter(
              (item) =>
                where.projectId.in.includes(item.projectId) && item.ownerUserId === where.ownerUserId
            )
          )
        )
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "p1", name: "西山新运粮河项目" },
          { id: "p2", name: "草海西片区项目" }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c1", code: "HT-2026-001", temporaryCode: null, name: "钢材采购合同", counterparty: "晋宁德和建材" },
          { id: "c2", code: "HT-2026-002", temporaryCode: null, name: "商混供应合同", counterparty: "云南檀筑经贸" }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "terms-1", versionNo: 1 }]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u1", name: "张三" },
          { id: "other-user", name: "李四" }
        ])
      },
      settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractSettlementProcess: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
        new Map([
          ["p1", ["employee"]],
          ["p2", ["contract_director"]]
        ])
      )
    };
    const service = new SettlementReadService(prisma as never, visibility as never);

    // 1. Blank/whitespace filters behave identically to unfiltered query
    const blankFiltered = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      keyword: "   ",
      projectId: "",
      status: "  ",
      archiveStatus: ""
    });
    // unreadable-p1 is filtered out by sensitiveBusinessReadAllowedBatch because pure employee can only read own settlements on p1
    expect(blankFiltered.meta.total).toBe(6);
    expect(blankFiltered.rows.map((row) => row.settlementNo)).not.toContain("JS-UNREADABLE-P1");
    expect(blankFiltered.summary.all).toBe(6);

    // 2. Keyword search (case-insensitive, trimmed, matches counterparty/code/initiator)
    const byKeyword = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      keyword: "  ht-2026-002 "
    });
    expect(byKeyword.rows.map((row) => row.settlementNo)).toEqual([
      "JS-APPR-P2",
      "JS-PAID-P2",
      "JS-VOID-P2"
    ]);
    expect(byKeyword.meta).toEqual({ page: 1, pageSize: 20, total: 3, totalPages: 1 });
    expect(byKeyword.summary.all).toBe(6);

    // 3. projectId filter respects visibleProjectIds (invisible project returns 0 rows)
    const byProject = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      projectId: " p1 "
    });
    expect(byProject.rows.map((row) => row.settlementNo)).toEqual([
      "JSC-DRAFT-P1",
      "JS-EFF-P1",
      "JS-ARCH-P1"
    ]);
    const invisibleProject = await service.workbenchLedger("all", 1, 20, ["p1"], "u1", {
      projectId: "p2"
    });
    expect(invisibleProject.rows).toEqual([]);
    expect(invisibleProject.meta.total).toBe(0);

    // 4. status filter works on both formal settlements and drafts, including canonical/legacy aliases
    const byDraftStatus = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      status: "draft"
    });
    expect(byDraftStatus.rows.map((row) => row.settlementNo)).toEqual(["JSC-DRAFT-P1"]);

    const byInApprovalAlias = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      status: "in_approval"
    });
    expect(byInApprovalAlias.rows.map((row) => row.settlementNo)).toEqual(["JS-APPR-P2"]);

    const byApprovalPendingCanonical = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      status: "approval_pending"
    });
    expect(byApprovalPendingCanonical.rows.map((row) => row.settlementNo)).toEqual(["JS-APPR-P2"]);

    const byArchivePendingAlias = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      status: "archive_pending"
    });
    expect(byArchivePendingAlias.rows.map((row) => row.settlementNo)).toEqual(["JS-ARCH-P1"]);

    // 5. archiveStatus filter maps all 3 enum buckets accurately
    const pendingArchive = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      archiveStatus: "pending_archive"
    });
    expect(pendingArchive.rows.map((row) => row.settlementNo)).toEqual(["JS-ARCH-P1"]);

    const archived = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      archiveStatus: "archived"
    });
    expect(archived.rows.map((row) => row.settlementNo)).toEqual(["JS-EFF-P1", "JS-PAID-P2"]);

    const notStarted = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      archiveStatus: "not_started"
    });
    expect(notStarted.rows.map((row) => row.settlementNo)).toEqual([
      "JSC-DRAFT-P1",
      "JS-APPR-P2",
      "JS-VOID-P2"
    ]);

    // 6. Combined filters + pagination (page 2)
    const combinedPage1 = await service.workbenchLedger("all", 1, 1, ["p1", "p2"], "u1", {
      projectId: "p2",
      keyword: "云南檀筑"
    });
    expect(combinedPage1.rows.map((row) => row.settlementNo)).toEqual(["JS-APPR-P2"]);
    expect(combinedPage1.meta).toEqual({ page: 1, pageSize: 1, total: 3, totalPages: 3 });

    const combinedPage2 = await service.workbenchLedger("all", 2, 1, ["p1", "p2"], "u1", {
      projectId: "p2",
      keyword: "云南檀筑",
      archiveStatus: "archived",
      status: "paid"
    });
    expect(combinedPage2.rows).toEqual([]);
    expect(combinedPage2.meta).toEqual({ page: 2, pageSize: 1, total: 1, totalPages: 1 });

    // 7. Cannot bypass sensitiveBusinessReadAllowed via targeted filters
    const targetedUnreadable = await service.workbenchLedger("all", 1, 20, ["p1", "p2"], "u1", {
      keyword: "JS-UNREADABLE-P1",
      projectId: "p1",
      status: "effective"
    });
    expect(targetedUnreadable.rows).toEqual([]);

    // 8. Rejects invalid enum values and malformed non-string params with 400
    await expect(
      service.workbenchLedger("all", 1, 20, ["p1"], "u1", { status: "bogus_status" })
    ).rejects.toThrow("不支持的结算状态筛选值");
    await expect(
      service.workbenchLedger("all", 1, 20, ["p1"], "u1", { archiveStatus: "bogus_archive" })
    ).rejects.toThrow("不支持的归档状态筛选值");
    await expect(
      service.workbenchLedger("all", 1, 20, ["p1"], "u1", { status: ["effective", "paid"] })
    ).rejects.toThrow("不支持的结算状态筛选值");
    await expect(
      service.workbenchLedger("all", 1, 20, ["p1"], "u1", { keyword: ["a", "b"] })
    ).rejects.toThrow("关键词参数格式不正确");
  });

  it("crops exportLedger strictly to projects where the actor holds a settlement export role (P1-8)", async () => {
    jest.useRealTimers();
    const visibility = {
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
        new Map([
          ["project-a", ["contract_staff"]],
          ["project-b", ["project_manager"]]
        ])
      )
    };
    const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
    const service = new SettlementReadService({} as never, visibility as never, audit as never);
    const workbenchSpy = jest.spyOn(service, "workbenchLedger").mockResolvedValue({
      rows: [],
      meta: { page: 1, pageSize: 0, total: 0, totalPages: 0 },
      summary: {
        pending_action: 0,
        my_drafts: 0,
        in_approval: 0,
        pending_archive: 0,
        effective: 0,
        all: 0
      }
    });

    await service.exportLedger(["project-a", "project-b"], "staff-1");
    expect(workbenchSpy).toHaveBeenCalledWith(
      "effective",
      1,
      10_000,
      ["project-a"],
      "staff-1",
      undefined,
      { unpaged: true }
    );
  });

  it("attaches pending handlers and counts summary.inApproval for legacy in_approval settlements", async () => {
    const settlementRow = {
      id: "settle-in-approval-1",
      code: "JS-2026-100",
      contractId: "contract-1",
      contractVersionId: "cv-1",
      paymentTermsVersionId: "ptv-1",
      projectId: "project-1",
      periodLabel: "2026-08",
      status: "in_approval",
      amountCents: 1200000n,
      preparedByUserId: "u-prep",
      createdAt: new Date("2026-08-01T08:00:00.000Z"),
      updatedAt: new Date("2026-08-01T09:00:00.000Z")
    };
    const prisma = {
      settlement: { findMany: jest.fn().mockResolvedValue([settlementRow]) },
      settlementDraft: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", code: "HT-2026-100", temporaryCode: null, name: "幕墙合同", counterparty: "幕墙公司", businessMode: "direct", projectId: "project-1" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-1", signingSubjectType: "company", companyEntityNameSnapshot: "建工", affiliateNameSnapshot: null }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "ptv-1", versionNo: 1 }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "科技园" }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-prep", name: "合同员甲", isActive: true },
          { id: "u-dir", name: "合同主管乙", isActive: true }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ai-settle-2",
            businessId: "settle-in-approval-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "合同主管审批", roleKeys: ["contract_director"], mode: "any" }]
          }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "contract_director" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-dir", positionId: "pos-cd", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new SettlementReadService(prisma as never);

    const listResult = await service.listRecent(undefined, ["project-1"], { actorUserId: "u-prep" });
    expect(listResult.summary.inApproval).toBe(1);
    expect(listResult.rows[0]).toMatchObject({
      settlementId: "settle-in-approval-1",
      status: "in_approval",
      currentHandlerNames: ["合同主管乙"],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "待合同主管审批"
    });
  });

  it("reports effective progress steps and payment status cleanly for partially_paid and paid settlements (P0-22)", () => {
    const service = new SettlementReadService({} as never);
    const internals = service as unknown as {
      effectivenessSteps: (status: string) => Array<{ label: string; status: string; tone: string }>;
      defaultPaymentRequestStatus: (status: string) => string;
      paymentBlockMessage: (status: string) => string;
    };

    const partialSteps = internals.effectivenessSteps("partially_paid");
    expect(partialSteps[0]).toMatchObject({ label: "结算审批", status: "已通过", tone: "success" });
    expect(partialSteps[3]).toMatchObject({ label: "结算生效", status: "部分已付款", tone: "success" });
    expect(internals.defaultPaymentRequestStatus("partially_paid")).toBe("可创建");
    expect(internals.paymentBlockMessage("partially_paid")).toContain("已生效且已部分付款");

    const paidSteps = internals.effectivenessSteps("paid");
    expect(paidSteps[3]).toMatchObject({ label: "结算生效", status: "已付清", tone: "success" });
    expect(internals.defaultPaymentRequestStatus("paid")).toBe("已付清");
    expect(internals.paymentBlockMessage("paid")).toContain("已完成全部付款");
  });

  it("translates paymentRequestStatus, triggerEvent, and archiveFileStatusLabel to Chinese with safe fallbacks", () => {
    const service = new SettlementReadService({} as never);
    const internals = service as unknown as {
      paymentRequestStatusLabel: (status: string) => string;
      paymentRuleTriggerLabel: (triggerEvent: string) => string;
      archiveFileStatusLabel: (status: string) => string;
    };

    expect(internals.paymentRequestStatusLabel("partially_paid")).toBe("部分已付");
    expect(internals.paymentRequestStatusLabel("approved_pending_payment")).toBe("已批待付");
    expect(internals.paymentRequestStatusLabel("unknown_status")).toBe("处理中");

    expect(internals.paymentRuleTriggerLabel("settlement_effective")).toBe("结算归档确认生效");
    expect(internals.paymentRuleTriggerLabel("contract_effective")).toBe("合同归档确认生效");
    expect(internals.paymentRuleTriggerLabel("验收后7日内")).toBe("验收后7日内");
    expect(internals.paymentRuleTriggerLabel("raw_enum_event")).toBe("按合同约定节点执行");

    expect(internals.archiveFileStatusLabel("active")).toBe("已生效");
    expect(internals.archiveFileStatusLabel("voided")).toBe("已作废");
    expect(internals.archiveFileStatusLabel("rejected")).toBe("已退回");
    expect(internals.archiveFileStatusLabel("superseded")).toBe("已替代");
    expect(internals.archiveFileStatusLabel("unknown_archive_state")).toBe("状态待确认");
  });

  it("never misreports negative or zero payable settlements as fully requested or waiting for retention", () => {
    const service = new SettlementReadService({} as never);
    const internals = service as unknown as {
      payableBalanceState: (
        settlement: { status: string; payableAmountCents?: bigint | null },
        requestedAmountCents?: bigint
      ) => "available" | "exhausted" | "non_payable_negative" | "non_payable_zero";
      nextActionLabel: (
        status: string,
        generationFailed?: boolean,
        hasRemainingPayable?: boolean | "available" | "exhausted" | "non_payable_negative" | "non_payable_zero"
      ) => string;
      paymentBlockMessage: (
        status: string,
        hasRemainingPayable?: boolean | "available" | "exhausted" | "non_payable_negative" | "non_payable_zero",
        retentionWithheldCents?: bigint
      ) => string;
    };

    const negState = internals.payableBalanceState(
      { status: "effective", payableAmountCents: -500_000n },
      undefined
    );
    expect(negState).toBe("non_payable_negative");
    expect(internals.nextActionLabel("effective", false, negState)).toContain("负数/追回款");
    expect(internals.nextActionLabel("effective", false, negState)).not.toContain("已全部申请");
    const negBlock = internals.paymentBlockMessage("effective", negState, 0n);
    expect(negBlock).toContain("负数/追回款");
    expect(negBlock).not.toContain("已全部发起付款申请");
    expect(negBlock).not.toContain("质保金");

    const zeroState = internals.payableBalanceState(
      { status: "effective", payableAmountCents: 0n },
      0n
    );
    expect(zeroState).toBe("non_payable_zero");
    expect(internals.nextActionLabel("effective", false, zeroState)).not.toContain("已全部申请");
    const zeroBlock = internals.paymentBlockMessage("effective", zeroState, 0n);
    expect(zeroBlock).toContain("¥0.00");
    expect(zeroBlock).not.toContain("已全部发起付款申请");
    expect(zeroBlock).not.toContain("质保金");

    const exhaustedWithRetention = internals.payableBalanceState(
      { status: "effective", payableAmountCents: 800_000n },
      800_000n
    );
    expect(exhaustedWithRetention).toBe("exhausted");
    expect(internals.paymentBlockMessage("effective", exhaustedWithRetention, 200_000n)).toContain("质保金");
    expect(internals.paymentBlockMessage("effective", exhaustedWithRetention, 0n)).not.toContain("质保金");
  });

  it("handles 100% retention withholding, real isFinal/creator labels, withdrawn/refund/correction netting, and numeric Excel export", async () => {
    jest.useRealTimers();
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "set-ret-100",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "cv-1",
          paymentTermsVersionId: "ptv-1",
          code: "JS-RET-100",
          periodLabel: "终期结算",
          status: "effective",
          amountCents: 100_000n,
          payableAmountCents: 0n,
          paidAmountCents: 0n,
          isFinal: true,
          sourceType: "system",
          preparedByUserId: "user-creator-1",
          governanceVersion: 2,
          updatedAt: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1", code: "HT-1", name: "测试合同" }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-1",
          versionNo: 1,
          signingSubjectType: "our_company",
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: { toString: () => "13" }
        })
      },
      paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "ptv-1", versionNo: 1 }) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-1",
            status: "partially_paid",
            paymentTermsStageId: null,
            requestedAmountCents: 50_000n,
            paidAmountCents: 30_000n,
            remainingWithdrawnCents: 20_000n
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", amountCents: 30_000n }])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-1", amountCents: 5_000n }])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-1", amountDeltaCents: -2_000n }])
      },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLine: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLineAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
      businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeoverBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "张总工" }) }
    };

    const service = new SettlementReadService(prisma as never);
    const detail = await service.getDetail("JS-RET-100");
    expect(detail.baseInfo).toContainEqual({ label: "是否最终结算", value: "是" });
    expect(detail.baseInfo).toContainEqual({ label: "创建人", value: "张总工" });
    // 100% retention withheld: amountCents(100_000) - payableAmountCents(0) = 100_000 => retention message shown
    expect(detail.paymentBlockMessage).toContain("质保金");

    // B1: short-closed payment (remainingWithdrawnCents = 20k) occupies only actual net paid (30k - 5k refund - 2k correction = 23k)
    const activity = await (
      service as unknown as {
        paymentActivityForSettlement: (id: string) => Promise<{
          requestedAmountCents: bigint;
          paidAmountCents: bigint;
        }>;
      }
    ).paymentActivityForSettlement("set-ret-100");
    expect(activity.requestedAmountCents).toBe(23_000n);
    expect(activity.paidAmountCents).toBe(23_000n);

    // Export ledger produces numeric Excel cells for 结算金额
    const audit = { record: jest.fn().mockResolvedValue({ id: "a-1" }) };
    const exportService = new SettlementReadService({} as never, undefined, audit as never);
    jest.spyOn(exportService, "workbenchLedger").mockResolvedValue({
      rows: [
        {
          id: "JS-1",
          settlementNo: "JS-1",
          contractNo: "HT-1",
          contractName: "测试合同",
          signingParty: "四川建工智管建筑工程有限公司",
          counterparty: "测试供应商",
          initiatorName: "张总工",
          project: "项目一",
          period: "2026-07",
          amount: "¥12,345.67",
          paymentTermsVersion: "v1",
          currentNode: "已生效",
          nodeTone: "success",
          ownerDepartment: "合同部",
          pendingOwner: "合同部",
          stalledFor: "-",
          returnReason: "-",
          nextAction: "-",
          createdAt: "2026-07-08T00:00:00.000Z",
          updatedAt: "2026/7/8 08:00:00"
        }
      ],
      meta: { page: 1, pageSize: 1, total: 1, totalPages: 1 },
      summary: {
        pending_action: 0,
        my_drafts: 0,
        in_approval: 0,
        pending_archive: 0,
        effective: 1,
        all: 1
      }
    });
    const exported = await exportService.exportLedger(["proj-1"], "u-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
    const amountCell = workbook.getWorksheet("结算台账")?.getRow(2).getCell(6);
    expect(typeof amountCell?.value).toBe("number");
    expect(amountCell?.value).toBe(12345.67);
  });

  it("populates real projectName, counterpartyName, applicantName, isFinalSettlement and masks HT-OPEN-* UUIDs in settlement detail", async () => {
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "set-open-2",
          projectId: "proj-1",
          contractId: "con-1",
          contractVersionId: "cv-1",
          paymentTermsVersionId: "ptv-1",
          code: "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc",
          periodLabel: "历史期初",
          status: "effective",
          amountCents: 900_000n,
          payableAmountCents: 900_000n,
          paidAmountCents: 0n,
          sourceType: "historical_takeover",
          isFinal: true,
          preparedByUserId: "u-prep",
          updatedAt: new Date("2026-12-20T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "con-1",
          code: "HT-2026-088",
          name: "土方开挖合同",
          counterparty: "宏远土方有限公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-1",
          versionNo: 1,
          amountCents: 2_000_000n,
          invoiceType: "vat_special",
          defaultTaxRatePercent: "9"
        })
      },
      paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "ptv-1", versionNo: 1 }) },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLine: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLineAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "星城二期项目" }) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-prep", name: "李结算" }) }
    };
    const service = new SettlementReadService(prisma as never);
    const detail = await service.getDetail("set-open-2");

    expect(detail.projectName).toBe("星城二期项目");
    expect(detail.contractCode).toBe("HT-2026-088");
    expect(detail.contractName).toBe("土方开挖合同");
    expect(detail.counterpartyName).toBe("宏远土方有限公司");
    expect(detail.applicantName).toBe("李结算");
    expect(detail.isFinalSettlement).toBe(true);
    expect(detail.title).not.toContain("HT-OPEN-");
    expect(detail.baseInfo).toContainEqual({ label: "结算编号", value: "HT-2026-088 · 历史期初结算" });
    expect(detail.baseInfo).toContainEqual({ label: "是否最终结算", value: "是" });
    expect(detail.baseInfo).toContainEqual({ label: "创建人", value: "李结算" });
    expect(detail.meta).toContainEqual({ label: "经办人", value: "李结算" });
    expect(detail.meta.some((m) => m.label === "责任部门" && m.value === "合同部")).toBe(false);
  });

  it("excludes approval_rejected and draft payment requests from settlement requested occupancy and payableBalanceState", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-rejected",
            settlementId: "set-1",
            status: "approval_rejected",
            paymentTermsStageId: null,
            requestedAmountCents: 100_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pr-draft",
            settlementId: "set-1",
            status: "draft",
            paymentTermsStageId: null,
            requestedAmountCents: 50_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pr-legacy-rejected",
            settlementId: "set-1",
            status: "rejected",
            paymentTermsStageId: null,
            requestedAmountCents: 20_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pr-withdrawn",
            settlementId: "set-1",
            status: "withdrawn",
            paymentTermsStageId: null,
            requestedAmountCents: 20_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pr-voided",
            settlementId: "set-1",
            status: "voided",
            paymentTermsStageId: null,
            requestedAmountCents: 20_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pr-abandoned",
            settlementId: "set-1",
            status: "abandoned",
            paymentTermsStageId: null,
            requestedAmountCents: 20_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          },
          {
            id: "pr-active",
            settlementId: "set-1",
            status: "approval_pending",
            paymentTermsStageId: null,
            requestedAmountCents: 30_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          }
        ])
      }
    };
    const service = new SettlementReadService(prisma as never) as unknown as {
      paymentActivityForSettlement(settlementId: string): Promise<{
        requestedAmountCents: bigint;
        paidAmountCents: bigint;
        activeRequestCount: number;
        activeRequests: Array<{ id: string; status: string }>;
      }>;
      requestedAmountBySettlementIds(settlementIds: readonly string[]): Promise<Map<string, bigint>>;
      payableBalanceState(
        settlement: { status: string; payableAmountCents?: bigint | null },
        requestedAmountCents?: bigint
      ): string;
    };

    const summary = await service.paymentActivityForSettlement("set-1");
    expect(summary.requestedAmountCents).toBe(30_000n);
    expect(summary.activeRequestCount).toBe(1);
    expect(summary.activeRequests.map((r) => r.id)).toEqual(["pr-active"]);

    const bySettlement = await service.requestedAmountBySettlementIds(["set-1"]);
    expect(bySettlement.get("set-1")).toBe(30_000n);
    expect(
      service.payableBalanceState(
        { status: "effective", payableAmountCents: 100_000n },
        bySettlement.get("set-1")
      )
    ).toBe("available");
  });

  it("exposes confirm_archive only for pending_archive_confirm and never for dead legacy archive_pending", () => {
    const service = new SettlementReadService({} as never) as unknown as {
      settlementActions(
        status: string,
        roleKeys: string[],
        archiveFiles: []
      ): Array<{ key: string; enabled: boolean }>;
    };

    const pendingConfirmActions = service.settlementActions(
      "pending_archive_confirm",
      ["contract_director"],
      []
    );
    expect(
      pendingConfirmActions.find((action) => action.key === "confirm_archive")?.enabled
    ).toBe(true);

    const legacyArchivePendingActions = service.settlementActions(
      "archive_pending",
      ["contract_director"],
      []
    );
    expect(
      legacyArchivePendingActions.find((action) => action.key === "confirm_archive")
    ).toBeUndefined();
  });

  it("exposes structured paymentEligibility, signatureGenerationState, and sampleDetail signals (#920)", () => {
    const service = new SettlementReadService({} as never) as unknown as {
      buildPaymentEligibility(
        status: string,
        payableState: "available" | "exhausted" | "non_payable_negative" | "non_payable_zero",
        retentionWithheldCents?: bigint
      ): {
        canCreatePayment: boolean;
        blocked: boolean;
        blockCode: string;
        payableState: string;
        hasRetentionWithheld: boolean;
      };
      signatureGenerationState(
        status: string,
        generationFailed: boolean,
        archiveFiles: Array<{
          purposeKey?: string;
          generationStatus?: string;
          downloadability?: string;
          canDownload?: boolean;
        }>,
        availableActions: Array<{ key: string }>
      ): string;
      sampleDetail(settlementId: string): {
        status?: string;
        governanceVersion?: number;
        paymentEligibility?: { blockCode: string; blocked: boolean; canCreatePayment: boolean };
        archiveProgressVisible?: boolean;
        draftExcelAvailable?: boolean;
        signatureGenerationState?: string;
      };
    };

    expect(service.buildPaymentEligibility("effective", "available", 0n)).toEqual({
      canCreatePayment: true,
      blocked: false,
      blockCode: "none",
      payableState: "available",
      hasRetentionWithheld: false
    });
    expect(service.buildPaymentEligibility("effective", "non_payable_negative", 0n)).toEqual({
      canCreatePayment: false,
      blocked: true,
      blockCode: "non_payable_negative",
      payableState: "non_payable_negative",
      hasRetentionWithheld: false
    });
    expect(service.buildPaymentEligibility("effective", "non_payable_zero", 5000n)).toEqual({
      canCreatePayment: false,
      blocked: true,
      blockCode: "non_payable_zero_retention_withheld",
      payableState: "non_payable_zero",
      hasRetentionWithheld: true
    });
    expect(service.buildPaymentEligibility("effective", "non_payable_zero", 0n)).toEqual({
      canCreatePayment: false,
      blocked: true,
      blockCode: "non_payable_zero",
      payableState: "non_payable_zero",
      hasRetentionWithheld: false
    });
    expect(service.buildPaymentEligibility("partially_paid", "exhausted", 5000n)).toEqual({
      canCreatePayment: false,
      blocked: true,
      blockCode: "remaining_exhausted_retention_pending",
      payableState: "exhausted",
      hasRetentionWithheld: true
    });
    expect(service.buildPaymentEligibility("partially_paid", "exhausted", 0n)).toEqual({
      canCreatePayment: false,
      blocked: true,
      blockCode: "remaining_exhausted",
      payableState: "exhausted",
      hasRetentionWithheld: false
    });
    expect(service.buildPaymentEligibility("paid", "exhausted", 0n)).toEqual({
      canCreatePayment: false,
      blocked: false,
      blockCode: "fully_paid",
      payableState: "exhausted",
      hasRetentionWithheld: false
    });
    expect(service.buildPaymentEligibility("pending_archive_confirm", "available", 0n)).toEqual({
      canCreatePayment: false,
      blocked: true,
      blockCode: "not_effective",
      payableState: "available",
      hasRetentionWithheld: false
    });

    expect(service.signatureGenerationState("pending_generation", true, [], [])).toBe("failed");
    expect(service.signatureGenerationState("pending_generation", false, [], [])).toBe("generating");
    expect(
      service.signatureGenerationState(
        "pending_archive_confirm",
        false,
        [{ purposeKey: "final_internal_signed_copy", generationStatus: "completed", canDownload: true }],
        []
      )
    ).toBe("completed");
    expect(service.signatureGenerationState("effective", false, [], [])).toBe("waiting");

    expect(service.sampleDetail("JS-2026-018")).toMatchObject({
      status: "pending_archive_confirm",
      governanceVersion: 0,
      paymentEligibility: {
        canCreatePayment: false,
        blocked: true,
        blockCode: "not_effective"
      },
      archiveProgressVisible: true,
      draftExcelAvailable: false,
      signatureGenerationState: "waiting"
    });
  });

  it("R1 Audit Item 13: exposes signingParty and counterparty on listRecent & workbenchLedger and supports keyword matching on signingParty", async () => {
    const now = new Date("2026-12-20T00:00:00.000Z");
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-aff-1",
            code: "JS-AFF-001",
            contractId: "c-aff-1",
            contractVersionId: "cv-aff-1",
            projectId: "p-1",
            periodLabel: "2026年12月",
            status: "effective",
            amountCents: 100_000n,
            payableAmountCents: 100_000n,
            paymentTermsVersionId: "ptv-1",
            preparedByUserId: "u-1",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "set-our-1",
            code: "JS-OUR-001",
            contractId: "c-our-1",
            contractVersionId: "cv-our-1",
            projectId: "p-1",
            periodLabel: "2026年12月",
            status: "effective",
            amountCents: 200_000n,
            payableAmountCents: 200_000n,
            paymentTermsVersionId: "ptv-2",
            preparedByUserId: "u-1",
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      settlementDraft: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-aff-1",
            code: "HT-AFF-01",
            temporaryCode: null,
            name: "表外劳务合同",
            companyEntityName: "我方公司",
            counterparty: "宏达劳务队"
          },
          {
            id: "c-our-1",
            code: "HT-OUR-01",
            temporaryCode: null,
            name: "表内材料合同",
            companyEntityName: "建工智管主体公司",
            counterparty: "海螺水泥"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-aff-1",
            signingSubjectType: "affiliate",
            affiliateNameSnapshot: "云南建投施工企业",
            companyEntityNameSnapshot: "我方公司"
          },
          {
            id: "cv-our-1",
            signingSubjectType: "our_company",
            affiliateNameSnapshot: null,
            companyEntityNameSnapshot: "建工智管主体公司"
          }
        ])
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ptv-1", versionNo: 1 },
          { id: "ptv-2", versionNo: 1 }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "示范项目" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "合同员甲" }])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new SettlementReadService(prisma as never);
    const recent = await service.listRecent(20, ["p-1"]);
    expect(recent.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          settlementNo: "JS-AFF-001",
          signingParty: "云南建投施工企业",
          counterparty: "宏达劳务队"
        }),
        expect.objectContaining({
          settlementNo: "JS-OUR-001",
          signingParty: "建工智管主体公司",
          counterparty: "海螺水泥"
        })
      ])
    );

    const workbench = await service.workbenchLedger("all", 1, 20, ["p-1"], "u-1", {
      keyword: "云南建投"
    });
    expect(workbench.rows).toHaveLength(1);
    expect(workbench.rows[0]).toMatchObject({
      settlementNo: "JS-AFF-001",
      signingParty: "云南建投施工企业",
      counterparty: "宏达劳务队"
    });
    expect(workbench.filteredSummary).toEqual({
      pending_action: 0,
      my_drafts: 0,
      in_approval: 0,
      pending_archive: 0,
      effective: 1,
      all: 1
    });
  });

  it("B1: recomputes settlement occupied/payable balance using approvedAmountCents (approval cut) and net paid after full refund on short-closed payment", async () => {
    const cutPrisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-cut",
            settlementId: "set-cut",
            status: "paid",
            paymentTermsStageId: null,
            requestedAmountCents: 100_000_000n,
            approvedAmountCents: 60_000_000n,
            paidAmountCents: 60_000_000n,
            remainingWithdrawnCents: null
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-cut", paymentRequestId: "pr-cut", amountCents: 60_000_000n }
        ])
      },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const cutService = new SettlementReadService(cutPrisma as never) as unknown as {
      paymentActivityForSettlement(settlementId: string): Promise<{
        requestedAmountCents: bigint;
        paidAmountCents: bigint;
      }>;
      requestedAmountBySettlementIds(ids: readonly string[]): Promise<Map<string, bigint>>;
      payableBalanceState(
        settlement: { status: string; payableAmountCents?: bigint | null },
        occupiedCents?: bigint
      ): string;
    };
    const cutActivity = await cutService.paymentActivityForSettlement("set-cut");
    expect(cutActivity.requestedAmountCents).toBe(60_000_000n);
    expect(cutActivity.paidAmountCents).toBe(60_000_000n);
    const cutMap = await cutService.requestedAmountBySettlementIds(["set-cut"]);
    expect(cutMap.get("set-cut")).toBe(60_000_000n);
    expect(
      cutService.payableBalanceState(
        { status: "effective", payableAmountCents: 100_000_000n },
        cutMap.get("set-cut")
      )
    ).toBe("available");

    const refundPrisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-short-refund",
            settlementId: "set-refund",
            status: "partially_paid",
            paymentTermsStageId: null,
            requestedAmountCents: 100_000_000n,
            approvedAmountCents: 100_000_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: 60_000_000n
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-refund", paymentRequestId: "pr-short-refund", amountCents: 40_000_000n }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-refund", amountCents: 40_000_000n }
        ])
      },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const refundService = new SettlementReadService(refundPrisma as never) as unknown as {
      paymentActivityForSettlement(settlementId: string): Promise<{
        requestedAmountCents: bigint;
        paidAmountCents: bigint;
      }>;
      requestedAmountBySettlementIds(ids: readonly string[]): Promise<Map<string, bigint>>;
      payableBalanceState(
        settlement: { status: string; payableAmountCents?: bigint | null },
        occupiedCents?: bigint
      ): string;
    };
    const refundActivity = await refundService.paymentActivityForSettlement("set-refund");
    expect(refundActivity.requestedAmountCents).toBe(0n);
    expect(refundActivity.paidAmountCents).toBe(0n);
    const refundMap = await refundService.requestedAmountBySettlementIds(["set-refund"]);
    expect(refundMap.get("set-refund")).toBe(0n);
    expect(
      refundService.payableBalanceState(
        { status: "effective", payableAmountCents: 100_000_000n },
        refundMap.get("set-refund")
      )
    ).toBe("available");
  });

  it("B15 + unpaged export: marks approval_rejected as terminal without pending owner and exports >100 filtered settlements without truncation", async () => {
    jest.useRealTimers();
    const now = new Date("2026-12-20T00:00:00.000Z");
    const settlements = Array.from({ length: 120 }, (_, i) => ({
      id: `s-${i + 1}`,
      projectId: "p-1",
      contractId: "c-1",
      contractVersionId: "cv-1",
      paymentTermsVersionId: "ptv-1",
      code: `JS-${String(i + 1).padStart(3, "0")}`,
      periodLabel: "2026-12",
      status: i === 0 ? "approval_rejected" : "effective",
      amountCents: 100_000n,
      payableAmountCents: 100_000n,
      paidAmountCents: 0n,
      preparedByUserId: "u-1",
      createdAt: now,
      updatedAt: now
    }));
    const prisma = {
      settlement: { findMany: jest.fn().mockResolvedValue(settlements) },
      settlementDraft: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", code: "HT-1", temporaryCode: null, name: "测试合同", counterparty: "乙方" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-1", signingSubjectType: "our_company", companyEntityNameSnapshot: "我方" }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "ptv-1", versionNo: 1 }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "项目一" }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办甲" }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
    const service = new SettlementReadService(prisma as never, undefined, audit as never);

    const page = await service.workbenchLedger("all", 1, 20, ["p-1"], "u-1", { projectId: "p-1" });
    const rejectedRow = page.rows.find((row) => row.settlementId === "s-1");
    expect(rejectedRow).toMatchObject({
      currentNode: "查看历史驳回记录",
      pendingOwner: "—",
      currentHandlerNames: [],
      currentHandlerSubtitle: "审批已驳回（已结束）"
    });
    expect(page.filteredSummary?.all).toBe(120);

    const exported = await service.exportLedger(["p-1"], "u-1", { projectId: "p-1" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("结算台账");
    expect(sheet!.rowCount).toBeGreaterThanOrEqual(120);
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        metadata: expect.objectContaining({ exportedRows: 119 })
      })
    );

    const exportedAll = await service.exportLedger(["p-1"], "u-1", { projectId: "p-1", view: "all" });
    const workbookAll = new ExcelJS.Workbook();
    await workbookAll.xlsx.load(exportedAll.buffer as unknown as ExcelJS.Buffer);
    const sheetAll = workbookAll.getWorksheet("结算台账");
    expect(sheetAll!.rowCount).toBeGreaterThanOrEqual(121);
    expect(audit.record).toHaveBeenLastCalledWith(
      prisma,
      expect.objectContaining({
        metadata: expect.objectContaining({ exportedRows: 120 })
      })
    );
  });
});
