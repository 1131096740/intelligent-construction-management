import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import {
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  SETTLEMENT_LEDGER_READ_ROLE_KEYS
} from "@jiangkong/shared-domain";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY
} from "../auth/decorators/require-positions.decorator";
import { SERVICE_SCOPED_AUTH_KEY } from "../auth/decorators/service-scoped-auth.decorator";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { SettlementController } from "./settlement.controller";

type RuntimeDto = new () => object;

const settlementBodyRoutes = [
  ["uploadArchiveFile", 2],
  ["confirmArchiveFile", 2],
  ["generatePdfArchive", 2],
  ["downloadLatestApprovalPdf", 2]
] as const;

const validSettlementBodies = [
  ["uploadArchiveFile", 2, { fileId: "file-1" }],
  [
    "confirmArchiveFile",
    2,
    { archiveFileId: "archive-file-1", confirmationPassword: "current-password" }
  ],
  ["generatePdfArchive", 2, {}],
  [
    "downloadLatestApprovalPdf",
    2,
    { confirmationPassword: "current-password", downloadReason: "结算审批复核" }
  ]
] as const;

function settlementBodyMetatype(method: string, bodyIndex: number) {
  const paramTypes = Reflect.getMetadata(
    "design:paramtypes",
    SettlementController.prototype,
    method
  ) as RuntimeDto[] | undefined;
  return paramTypes?.[bodyIndex];
}

async function validateSettlementBody(method: string, bodyIndex: number, value: unknown) {
  const metatype = settlementBodyMetatype(method, bodyIndex);
  if (!metatype) throw new Error(`Missing body metatype for SettlementController.${method}`);
  return createApiValidationPipe().transform(value, {
    type: "body",
    metatype,
    data: undefined
  });
}

async function getSettlementValidationResponse(
  method: string,
  bodyIndex: number,
  value: unknown,
  onValid?: (body: object) => unknown
) {
  try {
    const body = await validateSettlementBody(method, bodyIndex, value);
    await onValid?.(body);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as Record<string, unknown>;
  }
  throw new Error(`Expected SettlementController.${method} validation to reject the request`);
}

describe("SettlementController authorization wiring", () => {
  it("permanently removes the 6 retired settlement write handlers and lifecycleLedger", () => {
    for (const method of [
      "create",
      "reviewApproval",
      "withdrawApproval",
      "remindApproval",
      "transferApproval",
      "delegateApproval",
      "lifecycleLedger"
    ]) {
      expect(SettlementController.prototype).not.toHaveProperty(method);
    }
  });

  it.each(settlementBodyRoutes)("exposes a runtime DTO for %s", (method, bodyIndex) => {
    const metatype = settlementBodyMetatype(method, bodyIndex);

    expect(metatype).toBeDefined();
    expect(metatype).not.toBe(Object);
  });

  it.each(validSettlementBodies)(
    "transforms a valid %s body into its runtime DTO",
    async (method, bodyIndex, value) => {
      const result = await validateSettlementBody(method, bodyIndex, value);
      const metatype = settlementBodyMetatype(method, bodyIndex);

      expect(result).toBeInstanceOf(metatype);
      expect(result).toEqual(value);
    }
  );

  it.each(validSettlementBodies)(
    "rejects an unknown %s field before the service can run",
    async (method, bodyIndex, value) => {
      const service = jest.fn();
      const response = await getSettlementValidationResponse(
        method,
        bodyIndex,
        { ...value, internalSecret: "TOP-SECRET" },
        service
      );

      expect(service).not.toHaveBeenCalled();
      expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
      expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
    }
  );

  it.each([
    ["uploadArchiveFile", { fileId: "   " }, "请选择结算归档文件"],
    [
      "confirmArchiveFile",
      { archiveFileId: "archive-file-1", confirmationPassword: { secret: "TOP-SECRET" } },
      "当前登录密码必须是文字"
    ],
    ["generatePdfArchive", { templateKey: 123 }, "模板标识必须是文字"]
  ] as const)("rejects one invalid %s field before service execution", async (method, value, message) => {
    const service = jest.fn();
    const response = await getSettlementValidationResponse(method, 2, value, service);

    expect(service).not.toHaveBeenCalled();
    expect(response.errors).toEqual([message]);
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it("is not publicly accessible (auth guard must run)", () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, SettlementController)).toBeFalsy();
  });

  it.each([
    ["uploadArchiveFile", "settlement.archive.upload"],
    ["confirmArchiveFile", "settlement.archive.confirm"],
    ["generatePdfArchive", "settlement.archive.upload"],
    ["uploadArchivePrivateFile", "settlement.archive.upload"]
  ])("guards %s with the %s action", (method, action) => {
    const handler = (SettlementController.prototype as unknown as Record<string, object>)[method];

    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBe(action);
  });

  it.each(["downloadDraftExcel", "downloadAttachmentTemplate"])(
    "guards %s with scoped ledger read positions so chairman can read/download",
    (method) => {
      const handler = (SettlementController.prototype as unknown as Record<string, object>)[method];

      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, handler)).toEqual(LEDGER_READ_POSITION_KEYS);
      expect(Reflect.getMetadata(POSITION_SCOPE_KEY, handler)).toBe("scoped");
    }
  );

  it("allows downloadLatestApprovalPdf without project approval action metadata", () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        SettlementController.prototype.downloadLatestApprovalPdf
      )
    ).toBeUndefined();
  });

  it("accepts disposition=inline on downloadLatestApprovalPdf and sets inline/no-store headers while rejecting invalid disposition", async () => {
    const validInline = await validateSettlementBody("downloadLatestApprovalPdf", 2, {
      downloadReason: "在线预览结算单",
      disposition: "inline"
    });
    expect(validInline).toMatchObject({ disposition: "inline" });

    const invalidResponse = await getSettlementValidationResponse("downloadLatestApprovalPdf", 2, {
      disposition: "popup"
    });
    expect(invalidResponse.errors).toEqual(["下载展示方式只能为在线预览或附件下载"]);

    const downloadLatestApprovalPdf = jest.fn().mockResolvedValue({
      buffer: Buffer.from("%PDF-1.4\n"),
      fileName: "结算审批单.pdf"
    });
    const controller = new SettlementController(
      {} as never,
      {} as never,
      { downloadLatestApprovalPdf } as never,
      {} as never
    );
    const set = jest.fn();
    await controller.downloadLatestApprovalPdf(
      "s-1",
      { id: "u-1" } as never,
      { disposition: "inline" },
      { set }
    );
    expect(downloadLatestApprovalPdf).toHaveBeenCalledWith(
      "s-1",
      "u-1",
      undefined,
      undefined,
      "inline"
    );
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Content-Type": "application/pdf",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": expect.stringMatching(/^inline;/u)
      })
    );
  });

  it("guards settlement list and detail with scoped ledger read policy and service-scoped list filtering", () => {
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.list)).toEqual(
      LEDGER_READ_POSITION_KEYS
    );
    expect(Reflect.getMetadata(POSITION_SCOPE_KEY, SettlementController.prototype.list)).toBe(
      "scoped"
    );
    expect(
      Reflect.getMetadata(SERVICE_SCOPED_AUTH_KEY, SettlementController.prototype.list)
    ).toBeTruthy();
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.detail)).toEqual(
      LEDGER_READ_POSITION_KEYS
    );
    expect(Reflect.getMetadata(POSITION_SCOPE_KEY, SettlementController.prototype.detail)).toBe(
      "scoped"
    );
    expect(
      Reflect.getMetadata(SERVICE_SCOPED_AUTH_KEY, SettlementController.prototype.detail)
    ).toBeUndefined();
  });

  it("uploads archive evidence through the settlement-scoped file service", async () => {
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" }) };
    const settlementRead = {
      getDetail: jest.fn().mockResolvedValueOnce({
        settlementId: "settlement-1",
        availableActionKeys: ["upload_archive"]
      })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const controller = new SettlementController(
      settlementRead as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      files as never
    );
    const file = {
      originalname: "结算依据.pdf",
      mimetype: "application/pdf",
      size: 12,
      buffer: Buffer.from("settlement")
    };

    await expect(
      controller.uploadArchivePrivateFile(
        "settlement-1",
        file,
        { id: "contract-1" } as never,
        { idempotencyKey: "upload-1" }
      )
    ).resolves.toEqual({ id: "file-1" });

    expect(files.uploadPrivateFile).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ uploadedByUserId: "contract-1", idempotencyKey: "upload-1" })
    );
    expect(projectVisibility.visibleProjectIds).toHaveBeenNthCalledWith(1, "contract-1");
  });

  it("rejects settlement evidence uploads before storage when the action is unavailable", async () => {
    const files = { uploadPrivateFile: jest.fn() };
    const settlementRead = {
      getDetail: jest.fn().mockResolvedValue({
        settlementId: "settlement-1",
        availableActionKeys: []
      })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const controller = new SettlementController(
      settlementRead as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      files as never
    );
    const file = {
      originalname: "结算依据.pdf",
      mimetype: "application/pdf",
      size: 12,
      buffer: Buffer.from("settlement")
    };

    await expect(
      controller.uploadArchivePrivateFile(
        "settlement-1",
        file,
        { id: "contract-1" } as never
      )
    ).rejects.toThrow("当前结算状态或操作权限不允许上传归档资料");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("limits settlement ledger export to the approved contract, finance and comprehensive positions", () => {
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.exportLedger)
    ).toEqual(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);
  });

  it("forwards visible project ids and the actor to settlement ledger export", async () => {
    const settlementRead = {
      exportLedger: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx"),
        fileName: "结算台账.xlsx"
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const response = { set: jest.fn() };
    const controller = new SettlementController(
      settlementRead as never,
      {} as never,
      {} as never,
      projectVisibility as never
    );

    await controller.exportLedger({ id: "user-1" } as never, response);

    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(settlementRead.exportLedger).toHaveBeenCalledWith(["project-1"], "user-1");
    expect(response.set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      })
    );
  });

  it("forwards visible project ids to settlement detail reads", async () => {
    const settlementRead = { getDetail: jest.fn().mockResolvedValue({ id: "settlement-1" }) };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new SettlementController(
      settlementRead as never,
      {} as never,
      {} as never,
      projectVisibility as never
    );

    await controller.detail("JS-2026-031", { id: "user-1" } as never);

    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(settlementRead.getDetail).toHaveBeenCalledWith("JS-2026-031", ["project-1"], "user-1");
  });

  it("returns settlement action capability for any authenticated visible-project user", async () => {
    const settlementRead = {
      getDetail: jest.fn().mockResolvedValue({
        settlementId: "settlement-1",
        availableActionKeys: ["review_approval"]
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new SettlementController(
      settlementRead as never,
      {} as never,
      {} as never,
      projectVisibility as never
    );

    await expect(
      controller.capability("JS-2026-031", { id: "user-1" } as never)
    ).resolves.toEqual({
      settlementId: "settlement-1",
      availableActions: ["review_approval"]
    });
    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(settlementRead.getDetail).toHaveBeenCalledWith(
      "JS-2026-031",
      ["project-1"],
      "user-1"
    );
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        SettlementController.prototype.capability
      )
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        SettlementController.prototype.capability
      )
    ).toBeUndefined();
  });

  it("forwards visible projects, actor and filters to the signed settlement ledger", async () => {
    const signedSettlementLedger = {
      list: jest.fn().mockResolvedValue({ rows: [], meta: {}, summary: {}, filters: {}, columns: [] }),
      exportLedger: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx"),
        fileName: "已签结算台账.xlsx"
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const response = { set: jest.fn() };
    const controller = new SettlementController(
      {} as never, {} as never, {} as never, projectVisibility as never,
      undefined, undefined, signedSettlementLedger as never
    );

    await controller.signedLedger(
      { id: "user-1" } as never,
      { keyword: "幕墙", projectId: "project-1" }
    );
    expect(signedSettlementLedger.list).toHaveBeenCalledWith(
      ["project-1"], "user-1", { keyword: "幕墙", projectId: "project-1" }
    );

    await controller.signedLedgerExport(
      { id: "user-1" } as never, response, { keyword: "幕墙" }
    );
    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(signedSettlementLedger.exportLedger).toHaveBeenCalledWith(
      ["project-1"], "user-1", { keyword: "幕墙" }
    );
    expect(response.set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      })
    );
  });

  it("gates the signed settlement ledger read and export with the existing ledger policies", () => {
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.signedLedger)
    ).toEqual(LEDGER_READ_POSITION_KEYS);
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.signedLedgerExport)
    ).toEqual(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);
  });

  it("forwards keyword, projectId, status, and archiveStatus filters to settlementRead.workbenchLedger while preserving default calls", async () => {
    const settlementRead = {
      workbenchLedger: jest.fn().mockResolvedValue({ rows: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 }, summary: {} })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["p1", "p2"]) };
    const controller = new SettlementController(
      settlementRead as never, {} as never, {} as never, projectVisibility as never
    );

    await controller.workbenchLedger({ id: "user-1" } as never, "effective", "1", "20");
    expect(settlementRead.workbenchLedger).toHaveBeenNthCalledWith(
      1,
      "effective",
      "1",
      "20",
      ["p1", "p2"],
      "user-1"
    );

    await controller.workbenchLedger(
      { id: "user-1" } as never,
      "all",
      "2",
      "10",
      " 钢材 ",
      " p1 ",
      "pending_archive_confirm",
      "pending_archive"
    );
    expect(settlementRead.workbenchLedger).toHaveBeenNthCalledWith(
      2,
      "all",
      "2",
      "10",
      ["p1", "p2"],
      "user-1",
      {
        keyword: " 钢材 ",
        projectId: " p1 ",
        status: "pending_archive_confirm",
        archiveStatus: "pending_archive"
      }
    );
  });

  it("crops settlement ledger and signed ledger exports strictly to projects where the actor holds an export role (P1-8)", async () => {
    const settlementRead = {
      exportLedger: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx"),
        fileName: "结算台账.xlsx"
      })
    };
    const signedSettlementLedger = {
      exportLedger: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx"),
        fileName: "已签结算台账.xlsx"
      })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-a", "project-b"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
        new Map([
          ["project-a", ["contract_staff"]],
          ["project-b", ["employee"]]
        ])
      )
    };
    const response = { set: jest.fn() };
    const controller = new SettlementController(
      settlementRead as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      undefined,
      undefined,
      signedSettlementLedger as never
    );

    await controller.exportLedger({ id: "staff-1" } as never, response);
    expect(settlementRead.exportLedger).toHaveBeenCalledWith(["project-a"], "staff-1");

    await controller.signedLedgerExport({ id: "staff-1" } as never, response, {});
    expect(signedSettlementLedger.exportLedger).toHaveBeenCalledWith(["project-a"], "staff-1", {});
  });

  it("wires workbench-unified (20 roles), workbench-unified/export (export roles + columns DTO), and ledger-cross-counts (14 settlement ledger roles)", async () => {
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.workbenchUnified)
    ).toEqual(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
    expect(
      Reflect.getMetadata(POSITION_SCOPE_KEY, SettlementController.prototype.workbenchUnified)
    ).toBe("scoped");
    expect(
      Reflect.getMetadata(SERVICE_SCOPED_AUTH_KEY, SettlementController.prototype.workbenchUnified)
    ).toBeTruthy();

    expect(
      Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        SettlementController.prototype.exportWorkbenchUnified
      )
    ).toEqual(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);
    expect(
      Reflect.getMetadata(
        SERVICE_SCOPED_AUTH_KEY,
        SettlementController.prototype.exportWorkbenchUnified
      )
    ).toBeTruthy();

    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype.ledgerCrossCounts)
    ).toEqual(SETTLEMENT_LEDGER_READ_ROLE_KEYS);
    expect(SETTLEMENT_LEDGER_READ_ROLE_KEYS).toHaveLength(14);
    expect(
      Reflect.getMetadata(SERVICE_SCOPED_AUTH_KEY, SettlementController.prototype.ledgerCrossCounts)
    ).toBeTruthy();

    const exportMetatype = settlementBodyMetatype("exportWorkbenchUnified", 2);
    expect(exportMetatype).toBeDefined();
    const pipe = createApiValidationPipe();
    const validExportQuery = await pipe.transform(
      {
        view: "in_progress",
        relationship: "inside",
        stage: "pending_review",
        direction: "negative",
        columns: "code,title,amount"
      },
      { type: "query", metatype: exportMetatype, data: undefined }
    );
    expect(validExportQuery).toMatchObject({
      view: "in_progress",
      direction: "negative",
      columns: "code,title,amount"
    });
    await expect(
      pipe.transform(
        { view: "in_progress", unknownSecret: "x" },
        { type: "query", metatype: exportMetatype, data: undefined }
      )
    ).rejects.toThrow(BadRequestException);

    const unifiedWorkbench = {
      listUnified: jest.fn().mockResolvedValue({ items: [] }),
      exportUnified: jest.fn().mockResolvedValue({
        fileName: "结算工作台-办理中-20261230.xlsx",
        buffer: Buffer.from("xlsx"),
        exportedRows: 1
      }),
      getLedgerCrossCounts: jest.fn().mockResolvedValue({ effectiveTotal: 3, inProgressTotal: 2 })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleKeysByProject: jest
        .fn()
        .mockResolvedValue(new Map([["p-1", ["contract_director"]]]))
    };
    const controller = new SettlementController(
      {} as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      undefined,
      undefined,
      undefined,
      unifiedWorkbench as never
    );

    await controller.workbenchUnified({ id: "u-1" } as never, { view: "in_progress" });
    expect(unifiedWorkbench.listUnified).toHaveBeenCalledWith("u-1", { view: "in_progress" });

    const set = jest.fn();
    await controller.exportWorkbenchUnified(
      { id: "u-1" } as never,
      { set },
      { view: "in_progress", columns: "code,amount" }
    );
    expect(unifiedWorkbench.exportUnified).toHaveBeenCalledWith("u-1", ["p-1"], {
      view: "in_progress",
      columns: "code,amount"
    });
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Content-Disposition": expect.stringContaining("filename*=UTF-8''")
      })
    );

    await controller.ledgerCrossCounts({ id: "u-1" } as never, { projectId: "p-1" });
    expect(unifiedWorkbench.getLedgerCrossCounts).toHaveBeenCalledWith("u-1", "p-1");
  });
});
