import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS } from "@jiangkong/shared-domain";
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
import { SettlementDraftController } from "./settlement-draft.controller";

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
  it("permanently removes the 6 retired settlement write handlers and 10 retired draft write handlers", () => {
    for (const method of [
      "create",
      "reviewApproval",
      "withdrawApproval",
      "remindApproval",
      "transferApproval",
      "delegateApproval"
    ]) {
      expect(SettlementController.prototype).not.toHaveProperty(method);
    }
    for (const method of [
      "uploadPrivateFile",
      "create",
      "copyAbandoned",
      "attachLineFile",
      "invalidateLineAttachment",
      "update",
      "abandon",
      "submit",
      "linkCounterpartySignedDocument",
      "generateFrozenDocument"
    ]) {
      expect(SettlementDraftController.prototype).not.toHaveProperty(method);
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
      expect(response.errors).toEqual(["internalSecret 不是允许提交的字段"]);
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

  it("limits settlement recovery writes and evidence uploads to finance staff", () => {
    for (const method of ["recordRecovery", "reverseRecovery", "uploadRecoveryFile"] as const) {
      expect(
        Reflect.getMetadata(REQUIRED_POSITIONS_KEY, SettlementController.prototype[method])
      ).toEqual(["finance_staff"]);
    }
  });

  it("uploads archive and recovery evidence through the settlement-scoped file service", async () => {
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" }) };
    const settlementRead = {
      getDetail: jest
        .fn()
        .mockResolvedValueOnce({
          settlementId: "settlement-1",
          availableActionKeys: ["upload_archive"]
        })
        .mockResolvedValueOnce({
          settlementId: "settlement-1",
          availableActionKeys: ["record_recovery", "reverse_recovery"]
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
      undefined,
      undefined,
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
    await expect(
      controller.uploadRecoveryFile(
        "settlement-1",
        file,
        { id: "finance-1" } as never,
        { idempotencyKey: "upload-2" }
      )
    ).resolves.toEqual({ id: "file-1" });

    expect(files.uploadPrivateFile).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ uploadedByUserId: "contract-1", idempotencyKey: "upload-1" })
    );
    expect(files.uploadPrivateFile).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ uploadedByUserId: "finance-1", idempotencyKey: "upload-2" })
    );
    expect(projectVisibility.visibleProjectIds).toHaveBeenNthCalledWith(1, "contract-1");
    expect(projectVisibility.visibleProjectIds).toHaveBeenNthCalledWith(2, "finance-1");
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
      undefined,
      undefined,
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
    await expect(
      controller.uploadRecoveryFile(
        "settlement-1",
        file,
        { id: "finance-1" } as never
      )
    ).rejects.toThrow("当前结算状态或操作权限不允许上传回收凭证");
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

  it.each(["capability", "list", "detail", "finalPreparation", "listLineAttachments"] as const)(
    "protects retained settlement draft read %s with settlement.create",
    (method) => {
      expect(
        Reflect.getMetadata(
          REQUIRED_PROJECT_ACTION_KEY,
          SettlementDraftController.prototype[method]
        )
      ).toBe("settlement.create");
    }
  );

  it("retains the historical draft capability shape", () => {
    const controller = new SettlementDraftController({} as never, {} as never);

    expect(controller.capability("project-1")).toEqual({
      projectId: "project-1",
      availableActions: []
    });
  });

  it("guards and forwards a pure-rendering signed-document regeneration", async () => {
    const signedDocuments = { generateFinal: jest.fn().mockResolvedValue({ id: "final-2" }) };
    const controller = new SettlementController(
      {} as never, {} as never, {} as never, {} as never, signedDocuments as never
    );

    await expect(controller.regenerateSignedDocument(
      "settlement-1",
      { id: "director-1" } as never,
      { confirmPureRenderingIssue: true, reason: "签名位置修复", confirmationPassword: "secret" }
    )).resolves.toEqual({ id: "final-2" });
    expect(signedDocuments.generateFinal).toHaveBeenCalledWith(
      "settlement-1", "director-1", true, "签名位置修复", undefined, "secret"
    );
    expect(Reflect.getMetadata(
      REQUIRED_PROJECT_ACTION_KEY,
      SettlementController.prototype.regenerateSignedDocument
    )).toBe("settlement.archive.confirm");
  });

  it("rejects regeneration without an explicit pure-rendering confirmation", async () => {
    const controller = new SettlementController(
      {} as never, {} as never, {} as never, {} as never, {} as never
    );
    expect(() => controller.regenerateSignedDocument(
      "settlement-1", { id: "director-1" } as never,
      { confirmPureRenderingIssue: false, reason: "事实变化", confirmationPassword: "secret" }
    )).toThrow("请确认仅修复渲染问题");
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
      undefined, undefined, undefined, undefined, signedSettlementLedger as never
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

  it("retries a missing or failed pending-generation claim without force regeneration", async () => {
    const signedDocuments = { generateFinal: jest.fn().mockResolvedValue({ id: "final-1" }) };
    const controller = new SettlementController(
      {} as never, {} as never, {} as never, {} as never, signedDocuments as never
    );
    await controller.retrySignedDocumentGeneration("settlement-1", { id: "director-1" } as never);
    expect(signedDocuments.generateFinal).toHaveBeenCalledWith("settlement-1", "director-1", false);
    expect(Reflect.getMetadata(
      REQUIRED_PROJECT_ACTION_KEY,
      SettlementController.prototype.retrySignedDocumentGeneration
    )).toBe("settlement.archive.confirm");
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
      undefined,
      undefined,
      signedSettlementLedger as never
    );

    await controller.exportLedger({ id: "staff-1" } as never, response);
    expect(settlementRead.exportLedger).toHaveBeenCalledWith(["project-a"], "staff-1");

    await controller.signedLedgerExport({ id: "staff-1" } as never, response, {});
    expect(signedSettlementLedger.exportLedger).toHaveBeenCalledWith(["project-a"], "staff-1", {});
  });

  it("forwards actor userId to settlement recovery read service (P1-9)", async () => {
    const recoveries = {
      listForSettlement: jest.fn().mockResolvedValue(null)
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-a"])
    };
    const controller = new SettlementController(
      {} as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      undefined,
      recoveries as never
    );

    await controller.recovery("settlement-1", { id: "emp-1" } as never);
    expect(recoveries.listForSettlement).toHaveBeenCalledWith("settlement-1", ["project-a"], "emp-1");
  });
});
