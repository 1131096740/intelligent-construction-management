import {
  ApprovalTransitionNotificationService
} from "../approval/approval-transition-notification.service";
import { CompanyEntityAccess } from "../company-entity/company-entity-access";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { type RoleKey } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../database/prisma.service";
import { dbMoneyToBigInt, moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import {
  ProjectFundingAvailabilityService
} from "../project-funding/project-funding-availability.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { type OperatingSourceAppendPort } from "../operating-ledger/operating-source-replay.service";
import { ProjectUpstreamFundFactCursorCodec } from "./project-upstream-fund-fact-cursor";

export interface ProjectDependencies {
  readonly approvalNotifications: ApprovalTransitionNotificationService | undefined;
  readonly audit: AuditService;
  readonly auth: AuthService | undefined;
  readonly funding: ProjectFundingAvailabilityService;
  readonly masterDataAccess: CompanyEntityAccess;
  readonly operatingProjection: OperatingProjectionService | undefined;
  readonly operatingSources: OperatingSourceAppendPort;
  readonly prisma: PrismaService;
  readonly upstreamFundFactCursor: ProjectUpstreamFundFactCursorCodec;
}

export const EFFECTIVE_SETTLEMENT_STATUSES = new Set(["effective", "partially_paid", "paid"]);

export interface SettlementExceptionQuotaApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
}

export function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

export function projectMoneyToApi(value: bigint): string {
  return moneyCentsToApi(dbMoneyToBigInt(value, "项目金额"));
}

export function normalizePositiveMoneyCents(value: unknown, message: string): bigint {
  const cents = parseMoneyCentsInput(value as string, "金额", message);
  if (cents <= 0n) throw new BadRequestException(message);
  return cents;
}

export function parseDateInput(value: unknown, invalidMessage: string): Date {
  if (typeof value !== "string") {
    throw new BadRequestException(invalidMessage);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(invalidMessage);
  }
  return parsed;
}

export function requiredTrimmed(value: unknown, message: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    throw new BadRequestException(message);
  }
  return trimmed;
}

export function optionalTrimmed(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function isUniqueConstraintError(
  error: unknown
): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function loadActorRoleKeys(
  tx: {
    userPosition: { findMany(input: unknown): Promise<Array<{ positionId: string; projectId: string | null }>> };
    projectMember: { findMany(input: unknown): Promise<Array<{ positionKey: string }>> };
    position: { findMany(input: unknown): Promise<Array<{ id: string; key: string }>> };
  },
  actorUserId: string,
  projectId: string
): Promise<RoleKey[]> {
  const [globalPositions, projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
    tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
  ]);
  const positionIds = Array.from(
    new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
  );
  const positions = positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } } })
    : [];
  return Array.from(
    new Set([
      ...positions.map((position) => position.key as RoleKey),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ])
  );
}
