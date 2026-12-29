import { Prisma } from "@prisma/client";
import { isActiveSuperAdmin } from "../auth/super-admin-check";

type FinalArchiveAccessClient = Pick<
  Prisma.TransactionClient,
  "position" | "projectMember" | "user" | "userPosition"
>;

export type GovernedFinalArchiveAccess = {
  actingRoleKey: "contract_director" | "contract_staff" | null;
  canUpload: boolean;
  canCollaborateUpload: boolean;
  canConfirm: boolean;
  canSelfConfirm: boolean;
};

export async function resolveGovernedFinalArchiveAccess(
  client: FinalArchiveAccessClient,
  input: {
    actorUserId: string;
    projectId: string;
    handlerUserId: string | null;
    uploadedByUserId?: string | null;
  }
): Promise<GovernedFinalArchiveAccess> {
  const actor = await client.user.findUnique({
    where: { id: input.actorUserId },
    select: { isActive: true }
  });
  if (!actor?.isActive) {
    return {
      actingRoleKey: null,
      canUpload: false,
      canCollaborateUpload: false,
      canConfirm: false,
      canSelfConfirm: false
    };
  }
  if (await isActiveSuperAdmin({ userPosition: client.userPosition, position: client.position }, input.actorUserId)) {
    return {
      actingRoleKey: null,
      canUpload: false,
      canCollaborateUpload: false,
      canConfirm: false,
      canSelfConfirm: false
    };
  }

  const [directorPosition, staffPosition, contractStaffMembership] = await Promise.all([
    client.position.findUnique({ where: { key: "contract_director" }, select: { id: true } }),
    client.position.findUnique({ where: { key: "contract_staff" }, select: { id: true } }),
    client.projectMember.findFirst({
      where: {
        projectId: input.projectId,
        userId: input.actorUserId,
        positionKey: "contract_staff"
      },
      select: { id: true }
    })
  ]);
  const distinctStaffPosition =
    staffPosition && staffPosition.id !== directorPosition?.id ? staffPosition : null;
  const [globalDirectorAssignment, userPositionContractStaff] = await Promise.all([
    directorPosition
      ? client.userPosition.findFirst({
          where: {
            userId: input.actorUserId,
            projectId: null,
            positionId: directorPosition.id
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    distinctStaffPosition
      ? client.userPosition.findFirst({
          where: {
            userId: input.actorUserId,
            positionId: distinctStaffPosition.id,
            OR: [{ projectId: null }, { projectId: input.projectId }]
          },
          select: { id: true }
        })
      : Promise.resolve(null)
  ]);
  const isCurrentGlobalDirector = Boolean(globalDirectorAssignment);
  const isStrictProjectContractStaff = Boolean(contractStaffMembership);
  const isCurrentContractStaff = Boolean(contractStaffMembership || userPositionContractStaff);
  const isHandler = input.handlerUserId === input.actorUserId;
  const actingRoleKey = isCurrentGlobalDirector
    ? "contract_director"
    : isCurrentContractStaff
      ? "contract_staff"
      : null;

  return {
    actingRoleKey,
    canUpload: Boolean(isHandler && (isCurrentGlobalDirector || isStrictProjectContractStaff)),
    canCollaborateUpload: Boolean(actingRoleKey),
    canConfirm: isCurrentGlobalDirector,
    canSelfConfirm: Boolean(
      isHandler &&
      isCurrentGlobalDirector &&
      input.uploadedByUserId === input.actorUserId
    )
  };
}
