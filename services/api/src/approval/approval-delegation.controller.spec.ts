import "reflect-metadata";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { ApprovalDelegationController } from "./approval-delegation.controller";

describe("ApprovalDelegationController authorization wiring", () => {
  it("is not publicly accessible (auth guard must run)", () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ApprovalDelegationController)).toBeFalsy();
  });

  it.each([["create"], ["list"], ["revoke"]])(
    "lets any authenticated user manage their own delegations without project approval action metadata for %s",
    (method) => {
      const handler = (ApprovalDelegationController.prototype as unknown as Record<string, object>)[
        method
      ];

      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBeUndefined();
    }
  );

  it("forwards revocation reason from body or query to ApprovalDelegationService.revoke", () => {
    const revoke = jest.fn().mockResolvedValue({ id: "delegation-1", enabled: false });
    const controller = new ApprovalDelegationController({ revoke } as never);

    controller.revoke("delegation-1", { id: "user-a" } as never, { reason: "提前结束出差" });
    expect(revoke).toHaveBeenCalledWith("delegation-1", "user-a", "提前结束出差");

    controller.revoke("delegation-2", { id: "user-a" } as never, undefined, "临时撤回");
    expect(revoke).toHaveBeenCalledWith("delegation-2", "user-a", "临时撤回");

    controller.revoke("delegation-3", { id: "user-a" } as never, { reason: "   " }, "  代理剥离body回退原因  ");
    expect(revoke).toHaveBeenCalledWith("delegation-3", "user-a", "代理剥离body回退原因");

    controller.revoke("delegation-4", { id: "user-a" } as never, { reason: "   " }, "   ");
    expect(revoke).toHaveBeenCalledWith("delegation-4", "user-a", undefined);

    controller.revoke("delegation-5", { id: "user-a" } as never, undefined, ["a", "b"] as never);
    expect(revoke).toHaveBeenCalledWith("delegation-5", "user-a", undefined);
  });
});
