import { isActiveSuperAdmin } from "./super-admin-check";

describe("isActiveSuperAdmin", () => {
  it("returns true for an active user holding global super_admin", async () => {
    const client = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
    };
    await expect(isActiveSuperAdmin(client, "admin-1")).resolves.toBe(true);
  });

  it("returns false when user is inactive", async () => {
    const client = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
    };
    await expect(isActiveSuperAdmin(client, "admin-1")).resolves.toBe(false);
  });

  it("returns false for business roles without super_admin", async () => {
    const client = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "contract_director" }]) }
    };
    await expect(isActiveSuperAdmin(client, "director-1")).resolves.toBe(false);
  });

  it("returns false safely on partial mock clients without userPosition", async () => {
    await expect(isActiveSuperAdmin({}, "actor-1")).resolves.toBe(false);
  });
});
