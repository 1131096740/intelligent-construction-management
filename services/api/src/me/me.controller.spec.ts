import { Test } from "@nestjs/testing";
import { MeController, SIGNATURE_UPLOAD_MAX_BYTES } from "./me.controller";
import { MeService } from "./me.service";

describe("MeController", () => {
  it("permanently removed legacy image uploadSignature route", () => {
    expect(MeController.prototype).not.toHaveProperty("uploadSignature");
  });

  it("uses a business message when canvas signing is incomplete", () => {
    const controller = new MeController({ setCanvasSignature: jest.fn() } as never);

    expect(() =>
      controller.uploadCanvasSignature(undefined, {
        id: "user-1"
      } as never)
    ).toThrow("请先完成手写签名");
  });

  it("passes the authenticated user and opaque token to the canvas handoff service", () => {
    const service = { getCanvasSignatureHandoff: jest.fn() };
    const controller = new MeController(service as never);

    controller.canvasSignatureHandoff("opaque-token", { id: "user-1" } as never);
    expect(service.getCanvasSignatureHandoff).toHaveBeenCalledWith("user-1", "opaque-token");
  });

  it("derives canvas signature capabilities from the authenticated account", () => {
    const service = { getCanvasSignatureCapabilities: jest.fn() };
    const controller = new MeController(service as never);

    controller.canvasSignatureCapabilities({ id: "user-1" } as never);

    expect(service.getCanvasSignatureCapabilities).toHaveBeenCalledWith("user-1");
  });

  it("passes cache bypass to MeService only when ?fresh=1 on GET /me/work-items", () => {
    const service = {
      getWorkItems: jest.fn(),
      getWorkItemNotices: jest.fn()
    };
    const controller = new MeController(service as never);

    controller.workItems({ id: "user-1" } as never, undefined, undefined);
    expect(service.getWorkItems).toHaveBeenLastCalledWith("user-1");

    controller.workItems({ id: "user-1" } as never, undefined, "0");
    expect(service.getWorkItems).toHaveBeenLastCalledWith("user-1");

    controller.workItems({ id: "user-1" } as never, undefined, "1");
    expect(service.getWorkItems).toHaveBeenLastCalledWith("user-1", { fresh: true });

    controller.workItems({ id: "user-1" } as never, "0", undefined);
    expect(service.getWorkItemNotices).toHaveBeenLastCalledWith("user-1", 0);

    controller.workItems({ id: "user-1" } as never, "0", "1");
    expect(service.getWorkItemNotices).toHaveBeenLastCalledWith("user-1", 0, { fresh: true });
  });

  it("passes cache bypass to MeService only when ?fresh=1 on GET /me/notifications", () => {
    const service = {
      getMyNotifications: jest.fn()
    };
    const controller = new MeController(service as never);

    controller.notifications({ id: "user-1" } as never, undefined);
    expect(service.getMyNotifications).toHaveBeenLastCalledWith("user-1");

    controller.notifications({ id: "user-1" } as never, "0");
    expect(service.getMyNotifications).toHaveBeenLastCalledWith("user-1");

    controller.notifications({ id: "user-1" } as never, "1");
    expect(service.getMyNotifications).toHaveBeenLastCalledWith("user-1", { fresh: true });
  });

  it.each([
    "/me/signature/canvas",
    "/me/signature/canvas-handoffs/test-token/complete"
  ])("caps %s uploads at 5 MiB at the Multer layer before reaching MeService (#657)", async (route) => {
    const setCanvasSignature = jest.fn();
    const moduleRef = await Test.createTestingModule({
      controllers: [MeController],
      providers: [{ provide: MeService, useValue: { setCanvasSignature } }]
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => {
      request.user = { id: "signer-1", name: "签批人", phone: null };
      next();
    });
    try {
      await app.listen(0, "127.0.0.1");
      const oversized = Buffer.alloc(SIGNATURE_UPLOAD_MAX_BYTES + 1, 0x41);
      const form = new FormData();
      form.append("file", new Blob([oversized], { type: "image/png" }), "oversized-signature.png");

      const response = await fetch(`${await app.getUrl()}${route}`, {
        method: "POST",
        body: form
      });

      expect([400, 413]).toContain(response.status);
      expect(setCanvasSignature).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
