import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";

function context(account: { isActive: boolean; mustChangePassword?: boolean }) {
  const request = { headers: { authorization: "Bearer " }, route: { path: "/files/download-package" } };
  const guard = new JwtAuthGuard(
    { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
    { verifyAccessToken: jest.fn().mockReturnValue({ sub: "actor-one" }) } as never,
    { user: { findUnique: jest.fn().mockResolvedValue(account) } } as never
  );
  const requestContext = {
    getHandler: jest.fn(), getClass: jest.fn(),
    switchToHttp: () => ({ getRequest: () => request })
  } as unknown as ExecutionContext;
  return { guard, request, requestContext };
}

describe("Account eligibility at the authentication boundary", () => {
  it("does not attach an inactive account even when its bearer credential verifies", async () => {
    const { guard, request, requestContext } = context({ isActive: false });
    await expect(guard.canActivate(requestContext)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request).not.toHaveProperty("user");
  });

  it("requires an initial password change before exposing private business routes", async () => {
    const { guard, request, requestContext } = context({ isActive: true, mustChangePassword: true });
    await expect(guard.canActivate(requestContext)).rejects.toBeInstanceOf(ForbiddenException);
    expect(request).not.toHaveProperty("user");
  });
});
