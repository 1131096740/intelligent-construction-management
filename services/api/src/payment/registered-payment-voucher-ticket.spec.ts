import { BadRequestException } from "@nestjs/common";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import * as sensitiveRead from "../auth/sensitive-business-read";
import * as paymentAccess from "./payment-request-access";
import { PaymentRequestService } from "./payment-request.service";
import { RegisteredPaymentExecutionController } from "./registered-payment-execution.controller";

describe("GET /payment-executions/:executionId/voucher-ticket accessMode support", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("forwards omitted, preview, and download accessMode values and rejects invalid values with 400", async () => {
    const registeredVoucherTicket = jest.fn().mockResolvedValue({ downloadUrl: "/files/f-1/download" });
    const controller = new RegisteredPaymentExecutionController(
      {} as never,
      { registeredVoucherTicket } as never,
      {} as never
    );

    await controller.voucherTicket({ id: "actor-1" } as never, "exec-1");
    expect(registeredVoucherTicket).toHaveBeenLastCalledWith("exec-1", "actor-1", undefined);

    await controller.voucherTicket({ id: "actor-1" } as never, "exec-1", "preview");
    expect(registeredVoucherTicket).toHaveBeenLastCalledWith("exec-1", "actor-1", "preview");

    await controller.voucherTicket({ id: "actor-1" } as never, "exec-1", "download");
    expect(registeredVoucherTicket).toHaveBeenLastCalledWith("exec-1", "actor-1", "download");

    expect(() =>
      controller.voucherTicket({ id: "actor-1" } as never, "exec-1", "inline")
    ).toThrow(BadRequestException);
  });

  it("passes accessMode=preview to FileService.createDownloadTicket while preserving legacy default payload", async () => {
    const createDownloadTicket = jest.fn().mockResolvedValue({ downloadUrl: "/files/v-1/download" });
    jest
      .spyOn(ProjectVisibilityService.prototype, "visibleProjectIdsInTransaction")
      .mockResolvedValue(["proj-1"]);
    jest.spyOn(paymentAccess, "loadActorRoleKeys").mockResolvedValue(["finance_director"] as never);
    jest.spyOn(sensitiveRead, "sensitiveBusinessReadAllowed").mockResolvedValue(true);

    const tx = {
      paymentExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "exec-1",
          paymentRequestId: "pay-1",
          voucherFileId: "v-1"
        })
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "proj-1" })
      },
      registeredPaymentVoucher: {
        findUnique: jest.fn().mockResolvedValue({ fileId: "v-1" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work(tx))
    };
    const service = new PaymentRequestService(
      {} as never,
      prisma as never,
      {} as never,
      { createDownloadTicket } as never
    );

    await service.registeredVoucherTicket("exec-1", "actor-1");
    expect(createDownloadTicket).toHaveBeenLastCalledWith("v-1", {
      actorUserId: "actor-1",
      downloadReason: "实际付款凭证下载"
    });

    await service.registeredVoucherTicket("exec-1", "actor-1", "preview");
    expect(createDownloadTicket).toHaveBeenLastCalledWith("v-1", {
      actorUserId: "actor-1",
      downloadReason: "实际付款凭证在线预览",
      accessMode: "preview"
    });
  });
});
