import "reflect-metadata";
import { BadRequestException, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { CreateSpotProcurementDto } from "./dto/create-spot-procurement.dto";
import { CreateDirectSpotPaymentDto } from "./dto/create-direct-spot-payment.dto";
import { UpdateSpotProcurementPaymentDraftDto } from "./dto/update-spot-procurement-payment-draft.dto";
import { AbandonSpotProcurementDraftDto } from "./dto/abandon-spot-procurement-draft.dto";
import { ReviewSpotProcurementDto } from "./dto/review-spot-procurement.dto";
import { WithdrawSpotProcurementApprovalDto } from "./dto/withdraw-spot-procurement-approval.dto";
import { SpotProcurementController } from "./spot-procurement.controller";

const realFormDraft = {
  projectId: "project-1",
  applicationDepartment: "工程部",
  applicationName: "杨帅",
  requestedArrivalAt: "2026-07-20T00:00:00.000Z",
  reason: "新运粮河分洪工程现场需补充免烧砖",
  note: "优先送至北门",
  lines: [
    {
      materialName: "免烧砖",
      specification: "240×115×53",
      unit: "块",
      quantity: "1200",
      note: "二次结构"
    }
  ],
  attachments: []
};

describe("SpotProcurementController real-form input", () => {
  it("requires the frozen approval coordinates on every procurement review", async () => {
    const pipe = createApiValidationPipe();
    const coordinates = {
      expectedVersionId: "version-1",
      expectedApprovalInstanceId: "approval-1",
      expectedNodeIndex: 0
    };

    await expect(
      pipe.transform(
        { decision: "approve", ...coordinates },
        { type: "body", metatype: ReviewSpotProcurementDto }
      )
    ).resolves.toEqual({ decision: "approve", ...coordinates });

    await expect(
      pipe.transform(
        { decision: "approve" },
        { type: "body", metatype: ReviewSpotProcurementDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        {
          decision: "reject",
          comment: "资料不完整",
          ...coordinates,
          expectedNodeIndex: -1
        },
        { type: "body", metatype: ReviewSpotProcurementDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("requires the frozen approval coordinates on procurement withdrawal", async () => {
    const pipe = createApiValidationPipe();
    const coordinates = {
      expectedVersionId: "version-1",
      expectedApprovalInstanceId: "approval-1",
      expectedNodeIndex: 0
    };

    await expect(
      pipe.transform(coordinates, {
        type: "body",
        metatype: WithdrawSpotProcurementApprovalDto
      })
    ).resolves.toEqual(coordinates);

    await expect(
      pipe.transform(
        { ...coordinates, expectedApprovalInstanceId: "   " },
        {
          type: "body",
          metatype: WithdrawSpotProcurementApprovalDto
        }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        { ...coordinates, expectedNodeIndex: -1 },
        {
          type: "body",
          metatype: WithdrawSpotProcurementApprovalDto
        }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("exposes semantic parent-draft abandonment under the existing material create permission", async () => {
    const target = SpotProcurementController.prototype.abandonDraft as unknown as object;
    expect(Reflect.getMetadata(METHOD_METADATA, target)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, target)).toBe(":procurementId/abandonment");
    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, target)).toBe(
      "spot_procurement.create"
    );

    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(
        { action: "abandon_application", reason: "现场需求已取消" },
        { type: "body", metatype: AbandonSpotProcurementDraftDto }
      )
    ).resolves.toEqual({
      action: "abandon_application",
      reason: "现场需求已取消"
    });
    await expect(
      pipe.transform(
        { action: "physical_delete", reason: "删除" },
        { type: "body", metatype: AbandonSpotProcurementDraftDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it("exposes abnormal termination as separate request and finance-confirmation actions", () => {
    const expectations = [
      [
        "requestAbnormalTermination",
        RequestMethod.POST,
        ":procurementId/abnormal-termination",
        "spot_procurement.abnormal_termination.request"
      ],
      [
        "confirmAbnormalTermination",
        RequestMethod.POST,
        ":procurementId/abnormal-termination/confirmation",
        "spot_procurement.abnormal_termination.confirm"
      ]
    ] as const;

    for (const [method, requestMethod, path, action] of expectations) {
      const target = SpotProcurementController.prototype[
        method
      ] as unknown as object;
      expect(Reflect.getMetadata(METHOD_METADATA, target)).toBe(requestMethod);
      expect(Reflect.getMetadata(PATH_METADATA, target)).toBe(path);
      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, target)).toBe(
        action
      );
    }
  });

  it("exposes payment draft recreation on the parent resource with payment-submit permission", () => {
    const target = SpotProcurementController.prototype.recreatePaymentDraft as unknown as object;
    expect(Reflect.getMetadata(METHOD_METADATA, target)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, target)).toBe(":procurementId/payment-drafts");
    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, target)).toBe(
      "spot_procurement.payment.submit"
    );

    const payments = { recreateDraft: jest.fn() };
    const controller = new SpotProcurementController(
      {} as never,
      {} as never,
      {} as never,
      payments as never
    );
    controller.recreatePaymentDraft("procurement-1", { id: "material-1" } as never);
    expect(payments.recreateDraft).toHaveBeenCalledWith("procurement-1", "material-1");
  });

  it("accepts the A4 application facts and rejects supplier, price, money, and invoice facts", async () => {
    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(realFormDraft, {
        type: "body",
        metatype: CreateSpotProcurementDto,
        data: undefined
      })
    ).resolves.toEqual(realFormDraft);

    await expect(
      pipe.transform(
        {
          ...realFormDraft,
          code: "LXCG-20260719-001",
          supplierName: "不应在采购申请填写的商户",
          totalAmountCents: "10000",
          lines: [
            {
              ...realFormDraft.lines[0],
              unitPrice: "3.5",
              invoiceMode: "invoice"
            }
          ]
        },
        {
          type: "body",
          metatype: CreateSpotProcurementDto,
          data: undefined
        }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("only creates the procurement application through the public controller", () => {
    const applications = {
      createDraft: jest.fn()
    };
    const controller = new SpotProcurementController(
      applications as never,
      {} as never,
      {} as never,
      {} as never
    );

    controller.create({ id: "material-1" } as never, realFormDraft);

    expect(applications.createDraft).toHaveBeenCalledWith(
      "material-1",
      realFormDraft
    );
  });

  it("serves create definitions through the original project create capability", () => {
    const applications = { getCreateEntryDefinitions: jest.fn() };
    const controller = new SpotProcurementController(
      applications as never,
      {} as never,
      {} as never,
      {} as never
    );

    controller.createEntryDefinitions("project-1", { id: "material-1" } as never);

    expect(applications.getCreateEntryDefinitions).toHaveBeenCalledWith(
      "material-1",
      "project-1"
    );
    expect(Reflect.getMetadata(
      REQUIRED_PROJECT_ACTION_KEY,
      SpotProcurementController.prototype.createEntryDefinitions
    )).toBe("spot_procurement.create");
  });

  it("exposes the scoped project options before the procurement id route", () => {
    const reads = { createProjectOptions: jest.fn() };
    const controller = new SpotProcurementController(
      {} as never,
      reads as never,
      {} as never,
      {} as never
    );

    controller.createProjectOptions({ id: "material-1" } as never);

    expect(reads.createProjectOptions).toHaveBeenCalledWith("material-1");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        SpotProcurementController.prototype.createProjectOptions
      )
    ).toBe("create-project-options");
  });

  it("accepts nullable optional fields sent by DirectSpotPaymentDialog on CreateDirectSpotPaymentDto and UpdateSpotProcurementPaymentDraftDto", async () => {
    const pipe = createApiValidationPipe();

    const bankTransferPayload = {
      requestedAmountCents: "128050",
      paymentType: "company_direct",
      merchantName: "昆明建材店",
      payeeName: "昆明建材店",
      merchantPayeeMismatchNote: null,
      payerAccountKind: "pending",
      payerCompanyEntityId: null,
      paymentNote: null,
      paymentMethods: ["bank_transfer"],
      channels: [
        {
          channelType: "bank_transfer",
          isPrimary: true,
          accountName: "昆明建材店",
          bankName: "中国建设银行昆明支行",
          accountNumber: "6222000011112222",
          note: null
        }
      ],
      attachments: [],
      actualLines: [
        {
          materialName: "水泥",
          specification: null,
          unit: "吨",
          quantity: "2",
          unitPrice: "640.25",
          amountCents: "128050",
          note: null
        }
      ],
      submitImmediately: true
    };

    const wechatPayload = {
      ...bankTransferPayload,
      paymentMethods: ["wechat"],
      channels: [
        {
          channelType: "wechat",
          isPrimary: true,
          accountName: "昆明建材店",
          bankName: null,
          accountNumber: null,
          note: null
        }
      ]
    };

    const draftUpdatePayload = {
      paymentType: "company_direct",
      merchantName: "昆明建材店",
      payeeName: "昆明建材店",
      merchantPayeeMismatchNote: null,
      payerAccountKind: "pending",
      payerCompanyEntityId: null,
      requestedAmountCents: "128050",
      paymentNote: null,
      paymentMethods: ["wechat"],
      channels: [
        {
          channelType: "wechat",
          isPrimary: true,
          accountName: "昆明建材店",
          bankName: null,
          accountNumber: null,
          note: null
        }
      ],
      attachments: []
    };

    await expect(
      pipe.transform(bankTransferPayload, {
        type: "body",
        metatype: CreateDirectSpotPaymentDto
      })
    ).resolves.toMatchObject({
      requestedAmountCents: "128050",
      merchantName: "昆明建材店"
    });

    await expect(
      pipe.transform(wechatPayload, {
        type: "body",
        metatype: CreateDirectSpotPaymentDto
      })
    ).resolves.toMatchObject({
      paymentMethods: ["wechat"]
    });

    await expect(
      pipe.transform(draftUpdatePayload, {
        type: "body",
        metatype: UpdateSpotProcurementPaymentDraftDto
      })
    ).resolves.toMatchObject({
      requestedAmountCents: "128050",
      paymentMethods: ["wechat"]
    });
  });
});
