export type SuperAdminCheckClient = {
  user?: {
    findUnique(input: {
      where: { id: string };
      select: { isActive: true };
    }): Promise<{ isActive: boolean } | null | undefined>;
  };
  userPosition?: {
    findMany(input: {
      where: { userId: string; projectId: null };
    }): Promise<Array<{ positionId?: string; position?: { key?: string } }>>;
  };
  position?: {
    findMany(input: {
      where: { id: { in: string[] } };
    }): Promise<Array<{ id: string; key: string }>>;
  };
};

export async function isActiveSuperAdmin(
  client: SuperAdminCheckClient,
  actorUserId: string
): Promise<boolean> {
  if (!actorUserId) {
    return false;
  }
  if (typeof client.user?.findUnique === "function") {
    const user = await client.user.findUnique({
      where: { id: actorUserId },
      select: { isActive: true }
    });
    if (user !== undefined && (!user || !user.isActive)) {
      return false;
    }
  }
  if (typeof client.userPosition?.findMany !== "function") {
    return false;
  }
  const assignments = await client.userPosition.findMany({
    where: { userId: actorUserId, projectId: null }
  });
  if (!Array.isArray(assignments) || !assignments.length) {
    return false;
  }
  if (assignments.some((assignment) => assignment?.position?.key === "super_admin")) {
    return true;
  }
  const positionIds = assignments
    .map((assignment) => assignment?.positionId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (!positionIds.length || typeof client.position?.findMany !== "function") {
    return false;
  }
  const positions = await client.position.findMany({
    where: { id: { in: positionIds } }
  });
  return Array.isArray(positions) && positions.some((position) => position?.key === "super_admin");
}
