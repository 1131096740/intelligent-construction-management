import { recordIndependentApproval } from "../approval/independent-approval-evidence";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { isRetiredRoleKey } from "@jiangkong/shared-domain";
import { createHash } from "node:crypto";
import { Prisma, type EmployeeRegistration } from "@prisma/client";
import type { AuthRateLimitBucket } from "../auth/auth-rate-limit.service";
import { AuthService } from "../auth/auth.service";
import { JwtTokenService } from "../auth/jwt-token.service";
import { bcryptCompareAsync, prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { AuditService } from "../audit/audit.service";
import { getCurrentRequestContext } from "../common/request-id";
import { PrismaService } from "../database/prisma.service";
import { ApplicationLoginDto, EmployeeRegistrationDto, ReviewEmployeeRegistrationDto, type EmployeeRoleDto, type ResubmitEmployeeRegistrationDto } from "./dto/employee-registration.dto";
import { canApproveEmployeeRoles, employeeManagerRoles, IMPORTANT_EMPLOYEE_ROLES } from "./employee-management-policy";
import { RETIRED_ROLE_ADDITION_ERROR, resolveRoleAssignmentScope } from "./organization-management-policy";
import { assertEngineeringDirectorAvailable } from "./organization-role-assignment-policy";
import { recordPersonnelFact, startUnverifiedEmployment } from "./personnel-fact";
import { SmsVerificationService } from "../auth/sms-verification.service";

const ONBOARDING_UNVERIFIED_MAX_PENDING_QUEUE = 100;
const ONBOARDING_VERIFIED_MAX_PENDING_QUEUE = 200;
const ONBOARDING_DIRECTOR_NOTICE_COOLDOWN_SECONDS = 300;
const ONBOARDING_DIRECTOR_NOTICE_DAY_SECONDS = 86400;

function isConcurrentConflict(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError &&
    (["P2002", "P2034"].includes(error.code) || (error.code === "P2010" && error.meta?.code === "40001"));
}

export function applicationSummary(row: EmployeeRegistration) {
  return { id: row.id, name: row.name, phone: row.phone, status: row.status,
    revision: row.revision, reason: row.reason, createdAt: row.createdAt,
    phoneVerified: Boolean(row.phoneVerifiedAt), mustChangePassword: row.mustChangePassword,
    canResubmit: row.status === "returned" && !row.mustChangePassword,
    canChangePassword: row.status !== "approved" && row.mustChangePassword };
}

@Injectable()
export class EmployeeOnboardingService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService,
    private readonly tokens: JwtTokenService, private readonly audit: AuditService, private readonly sms: SmsVerificationService,
    @Optional() private readonly independentNotices?: IndependentRejectionNotificationService) {}

  private async loadGlobalActiveRoleHolderIds(tx: Prisma.TransactionClient, roleKey: "comprehensive_director" | "chairman"): Promise<string[]> {
    if (typeof tx.position?.findUnique !== "function" || typeof tx.userPosition?.findMany !== "function") return [];
    const position = await tx.position.findUnique({ where: { key: roleKey }, select: { id: true } });
    if (!position) return [];
    const assignments = await tx.userPosition.findMany({
      where: { positionId: position.id, projectId: null },
      select: { userId: true }
    });
    const candidateIds = [...new Set(assignments.map(item => item.userId))];
    if (!candidateIds.length) return [];
    const activeUsers = await tx.user.findMany({
      where: { id: { in: candidateIds }, isActive: true },
      select: { id: true }
    });
    return activeUsers.map(user => user.id);
  }

  private async tryReserveDirectorNotice(tx: Prisma.TransactionClient, smsEnabled: boolean): Promise<boolean> {
    const rateLimitRepo = tx.authRateLimit;
    if (
      typeof rateLimitRepo?.findUnique !== "function" ||
      typeof rateLimitRepo?.upsert !== "function"
    ) {
      return true;
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('onboarding-director-notice'))`;
    const now = Date.now();
    const cooldownWindow = Math.floor(now / (ONBOARDING_DIRECTOR_NOTICE_COOLDOWN_SECONDS * 1000));
    const dayWindow = Math.floor(now / (ONBOARDING_DIRECTOR_NOTICE_DAY_SECONDS * 1000));
    const valueHash = createHash("sha256").update("comprehensive_director").digest("hex");
    const cooldownKey = `onboarding-director-notice-cooldown:${valueHash}:${cooldownWindow}`;
    const dayKey = `onboarding-director-notice-day:${valueHash}:${dayWindow}`;
    const cooldownMax = smsEnabled ? 3 : 1;
    const dayMax = smsEnabled ? 30 : 10;

    const [cooldownRow, dayRow] = await Promise.all([
      rateLimitRepo.findUnique({ where: { key: cooldownKey } }),
      rateLimitRepo.findUnique({ where: { key: dayKey } })
    ]);
    if ((cooldownRow?.hits ?? 0) >= cooldownMax || (dayRow?.hits ?? 0) >= dayMax) {
      return false;
    }
    await rateLimitRepo.upsert({
      where: { key: cooldownKey },
      create: {
        key: cooldownKey,
        hits: 1,
        expiresAt: new Date((cooldownWindow + 1) * ONBOARDING_DIRECTOR_NOTICE_COOLDOWN_SECONDS * 1000)
      },
      update: { hits: { increment: 1 } }
    });
    await rateLimitRepo.upsert({
      where: { key: dayKey },
      create: {
        key: dayKey,
        hits: 1,
        expiresAt: new Date((dayWindow + 1) * ONBOARDING_DIRECTOR_NOTICE_DAY_SECONDS * 1000)
      },
      update: { hits: { increment: 1 } }
    });
    return true;
  }

  async register(input: EmployeeRegistrationDto, clientAddress?: string) {
    const smsEnabled = this.sms.enabled();
    const address = clientAddress?.trim() || getCurrentRequestContext()?.ipAddress || "unknown";
    const limiter = this.sms?.rateLimiter;
    if (limiter) {
      const buckets: AuthRateLimitBucket[] = smsEnabled
        ? [
            { scope: "onboarding-register-phone-day", value: input.phone, seconds: 86400, max: 5 },
            { scope: "onboarding-register-ip-hour", value: address, seconds: 3600, max: 30 },
            { scope: "onboarding-register-ip-day", value: address, seconds: 86400, max: 60 }
          ]
        : [
            { scope: "onboarding-register-phone-day", value: input.phone, seconds: 86400, max: 3 },
            { scope: "onboarding-register-ip-hour", value: address, seconds: 3600, max: 15 },
            { scope: "onboarding-register-ip-day", value: address, seconds: 86400, max: 25 },
            { scope: "onboarding-register-unverified-global-day", value: "all", seconds: 86400, max: 50 }
          ];
      await limiter.take(buckets);
    }
    if (smsEnabled) await this.sms.verify(input.phone, "register", input.code, `register:${input.phone}`);
    const passwordHash = await this.auth.hashPassword(input.password);
    try {
      const { row, directorNoticeQueued } = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`employee-phone:${input.phone}`}))`;
        if (await tx.user.findUnique({ where: { phone: input.phone }, select: { id: true } })) {
          throw new ConflictException("该手机号已有账号，请直接登录或联系管理员处理");
        }
        if (await tx.employeeRegistration.findFirst({ where: { phone: input.phone, status: { not: "approved" } }, select: { id: true } })) {
          throw new ConflictException("该手机号已提交过申请，请使用原密码查看申请");
        }
        const maxPendingQueue = smsEnabled
          ? ONBOARDING_VERIFIED_MAX_PENDING_QUEUE
          : ONBOARDING_UNVERIFIED_MAX_PENDING_QUEUE;
        if (typeof tx.employeeRegistration?.count === "function") {
          const pendingTotal = await tx.employeeRegistration.count({
            where: { status: { in: ["pending", "chairman_review"] } }
          });
          if (pendingTotal >= maxPendingQueue) {
            throw new ServiceUnavailableException("当前待审核入职申请已满，请联系综合部主管处理后再提交");
          }
        }
        const application = await tx.employeeRegistration.create({ data: {
          name: input.name.trim(), phone: input.phone, passwordHash, ...(smsEnabled ? { phoneVerifiedAt: new Date() } : {})
        } });
        await this.audit.record(tx, { action: "employee.registration.submit", businessType: "employee_registration",
          businessId: application.id, metadata: { revision: application.revision } });
        let queued = false;
        if (this.independentNotices) {
          const directors = await this.loadGlobalActiveRoleHolderIds(tx, "comprehensive_director");
          if (directors.length && await this.tryReserveDirectorNotice(tx, smsEnabled)) {
            await this.independentNotices.queueDuty(tx, {
              domain: "employee_onboarding",
              reviewKind: "employee_registration",
              businessId: application.id,
              recipientUserIds: directors,
              actorUserId: null,
              eventKey: `submit:rev:${application.revision}`,
              stage: "pending"
            });
            queued = true;
          }
        }
        return { row: application, directorNoticeQueued: queued };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      if (directorNoticeQueued) void this.independentNotices?.afterCommit();
      return this.session(row);
    } catch (error) {
      if (isConcurrentConflict(error)) {
        throw new ConflictException("该手机号已提交过申请，请使用原密码查看申请");
      }
      throw error;
    }
  }

  async login(input: ApplicationLoginDto) {
    const row = await this.prisma.employeeRegistration.findFirst({ where: { phone: input.phone, status: { not: "approved" } } });
    if (!row || row.status === "approved" || (row.temporaryPasswordExpiresAt && row.temporaryPasswordExpiresAt <= new Date()) || !await bcryptCompareAsync(input.password, row.passwordHash)) {
      throw new UnauthorizedException("手机号或密码不正确，请重试或联系管理员");
    }
    await this.audit.record(this.prisma, { action: "auth.application.login", businessType: "employee_registration",
      businessId: row.id, metadata: { credentialVersion: row.credentialVersion, temporaryPasswordUsed: row.mustChangePassword } });
    return this.session(row);
  }

  async mine(authorization?: string) {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    const payload = this.tokens.verifyApplicationToken(token);
    const row = await this.prisma.employeeRegistration.findUnique({ where: { id: payload.sub } });
    if (!row || row.credentialVersion !== (payload.ver ?? 0) || (row.temporaryPasswordExpiresAt && row.temporaryPasswordExpiresAt <= new Date())) {
      throw new UnauthorizedException("申请查看凭证已失效，请重新登录");
    }
    return applicationSummary(row);
  }

  async list(actorId: string) {
    await employeeManagerRoles(this.prisma, actorId);
    const [pending, returned, pendingCount] = await Promise.all([
      this.prisma.employeeRegistration.findMany({ where: { status: { in: ["pending", "chairman_review"] } }, orderBy: { createdAt: "asc" }, take: 200 }),
      this.prisma.employeeRegistration.findMany({ where: { status: "returned" }, orderBy: { updatedAt: "desc" }, take: 50 }),
      this.prisma.employeeRegistration.count({ where: { status: { in: ["pending", "chairman_review"] } } })
    ]);
    const rows = [...pending, ...returned];
    return { pendingCount,
      applications: rows.map((row) => ({ ...applicationSummary(row), departmentId: row.departmentId, proposedRoles: row.proposedRoles })) };
  }

  async resubmit(input: ResubmitEmployeeRegistrationDto, authorization?: string) {
    const payload = this.tokens.verifyApplicationToken(authorization?.startsWith("Bearer ") ? authorization.slice(7) : "");
    const smsEnabled = Boolean(typeof this.sms?.enabled === "function" && this.sms.enabled());
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employeeRegistration.updateMany({ where: { id: payload.sub,
        credentialVersion: payload.ver ?? 0, revision: input.revision, status: "returned", mustChangePassword: false },
      data: { name: input.name.trim(), status: "pending", revision: { increment: 1 }, reason: "",
        departmentId: null, proposedRoles: [], reviewedBy: null, reviewedAt: null } });
      if (updated.count !== 1) throw new ConflictException("申请已变化或尚未退回，请刷新后查看");
      const row = await tx.employeeRegistration.findUniqueOrThrow({ where: { id: payload.sub } });
      await this.audit.record(tx, { action: "employee.registration.resubmit", businessType: "employee_registration",
        businessId: row.id, metadata: { revision: row.revision } });
      let directorNoticeQueued = false;
      if (this.independentNotices) {
        const directors = await this.loadGlobalActiveRoleHolderIds(tx, "comprehensive_director");
        if (directors.length && await this.tryReserveDirectorNotice(tx, smsEnabled)) {
          await this.independentNotices.queueDuty(tx, {
            domain: "employee_onboarding",
            reviewKind: "employee_registration",
            businessId: row.id,
            recipientUserIds: directors,
            actorUserId: null,
            eventKey: `resubmit:rev:${row.revision}`,
            stage: "pending"
          });
          directorNoticeQueued = true;
        }
      }
      return { summary: applicationSummary(row), directorNoticeQueued };
    }).then(({ summary, directorNoticeQueued }) => {
      if (directorNoticeQueued) void this.independentNotices?.afterCommit();
      return summary;
    });
  }

  async changeApplicationPassword(newPassword: string, authorization?: string) {
    const payload = this.tokens.verifyApplicationToken(authorization?.startsWith("Bearer ") ? authorization.slice(7) : "");
    const passwordHash = await this.auth.hashPassword(newPassword);
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await tx.employeeRegistration.findUnique({ where: { id: payload.sub } });
      if (!current || current.status === "approved" || current.credentialVersion !== (payload.ver ?? 0)
        || (current.temporaryPasswordExpiresAt && current.temporaryPasswordExpiresAt <= new Date())) {
        throw new UnauthorizedException("申请凭证已失效，请重新登录");
      }
      if (await bcryptCompareAsync(newPassword, current.passwordHash)) {
        throw new BadRequestException("新密码不能与当前密码相同，请设置本人新密码");
      }
      const changed = await tx.employeeRegistration.updateMany({ where: { id: payload.sub, credentialVersion: payload.ver ?? 0,
        status: { not: "approved" }, OR: [{ temporaryPasswordExpiresAt: null }, { temporaryPasswordExpiresAt: { gt: new Date() } }] },
      data: { passwordHash, mustChangePassword: false, temporaryPasswordExpiresAt: null,
        credentialVersion: { increment: 1 }, revision: { increment: 1 } } });
      if (changed.count !== 1) throw new UnauthorizedException("申请凭证已失效，请重新登录");
      await this.audit.record(tx, { action: "employee.registration.password_change", businessType: "employee_registration", businessId: payload.sub });
      return tx.employeeRegistration.findUniqueOrThrow({ where: { id: payload.sub } });
    });
    return this.session(row);
  }

  async review(id: string, actorId: string, input: ReviewEmployeeRegistrationDto) {
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { employeeRegistration?: { findUnique?: unknown } })?.employeeRegistration?.findUnique === "function" &&
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function";
    if (hasPreCheckPrisma) {
      const preClient = this.prisma as unknown as Prisma.TransactionClient;
      const actorRoles = await employeeManagerRoles(preClient, actorId);
      const row = await this.prisma.employeeRegistration.findUnique({ where: { id } });
      if (row === null) throw new NotFoundException("入职申请不存在，请刷新后重试");
      if (row) {
        if (typeof row.status === "string" && (!["pending", "chairman_review"].includes(row.status) || row.revision !== input.revision)) {
          throw new ConflictException("申请已经被处理或修改，请刷新后查看最新结果");
        }
        if (row.status === "chairman_review" && !actorRoles.includes("chairman")) {
          throw new ForbiddenException("这份申请已交董事长审核，请等待董事长处理");
        }
        const preReason = input.reason?.trim() ?? "";
        if (input.decision === "return") {
          if (!preReason) throw new BadRequestException("请填写退回原因，方便员工修改后重新提交");
        } else {
          if (input.identityVerified !== true) throw new BadRequestException("请先核对员工本人及手机号");
          const preRoles = input.roles ?? [];
          await this.validateAssignment(preClient, input.departmentId, preRoles);
          if (input.decision === "approve" && !canApproveEmployeeRoles(actorRoles, preRoles.map((role) => role.roleKey))) {
            throw new ForbiddenException("管理层和全部财务岗位须由董事长审核，请转交董事长");
          }
          if (input.decision === "approve") {
            if (row.mustChangePassword) throw new BadRequestException("请先让员工登录设置本人密码，再开通账号");
            if (preRoles.some(role => role.roleKey === "engineering_department_director")) {
              await assertEngineeringDirectorAvailable(preClient);
            }
            if (await this.prisma.user.findUnique({ where: { phone: row.phone }, select: { id: true } })) {
              throw new ConflictException("该手机号已有账号，请联系董事长核对，不能重复开通");
            }
          }
        }
      }
    }
    const assertPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
      this.auth,
      actorId,
      input.confirmationPassword,
      { passTxToLegacyMock: true }
    );
    try {
      return await this.prisma.$transaction(async (tx) => {
        const actorRoles = await employeeManagerRoles(tx, actorId);
        await tx.$queryRaw`SELECT "id" FROM "EmployeeRegistration" WHERE "id" = ${id} FOR UPDATE`;
        const row = await tx.employeeRegistration.findUnique({ where: { id } });
        if (!row) throw new NotFoundException("入职申请不存在，请刷新后重试");
        if (!["pending", "chairman_review"].includes(row.status) || row.revision !== input.revision) {
          throw new ConflictException("申请已经被处理或修改，请刷新后查看最新结果");
        }
        if (row.status === "chairman_review" && !actorRoles.includes("chairman")) {
          throw new ForbiddenException("这份申请已交董事长审核，请等待董事长处理");
        }
        const reason = input.reason?.trim() ?? "";
        let status = "returned";
        let userId: string | undefined;
        let roles: EmployeeRoleDto[] = [];
        if (input.decision === "return") {
          if (!reason) throw new BadRequestException("请填写退回原因，方便员工修改后重新提交");
          await assertPasswordInTx(tx);
        } else {
          if (input.identityVerified !== true) throw new BadRequestException("请先核对员工本人及手机号");
          roles = input.roles ?? [];
          await this.validateAssignment(tx, input.departmentId, roles);
          if (input.decision === "approve" && !canApproveEmployeeRoles(actorRoles, roles.map((role) => role.roleKey))) {
            throw new ForbiddenException("管理层和全部财务岗位须由董事长审核，请转交董事长");
          }
          if (input.decision === "refer") {
            await assertPasswordInTx(tx);
            status = "chairman_review";
          } else {
            if (row.mustChangePassword) throw new BadRequestException("请先让员工登录设置本人密码，再开通账号");
            if (roles.some(role => role.roleKey === "engineering_department_director")) {
              await assertEngineeringDirectorAvailable(tx);
            }
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`employee-phone:${row.phone}`}))`;
            if (await tx.user.findUnique({ where: { phone: row.phone }, select: { id: true } })) {
              throw new ConflictException("该手机号已有账号，请联系董事长核对，不能重复开通");
            }
            await assertPasswordInTx(tx);
            const user = await tx.user.create({ data: { phone: row.phone, name: row.name,
              passwordHash: row.passwordHash, departmentId: input.departmentId, mustChangePassword: false,
              requiresChairmanManagement: roles.some((role) => IMPORTANT_EMPLOYEE_ROLES.includes(role.roleKey)) } });
            userId = user.id;
            await startUnverifiedEmployment(tx, userId);
            for (const role of roles) {
              if (resolveRoleAssignmentScope(role.roleKey, role) === "global") {
                const position = await tx.position.findUniqueOrThrow({ where: { key: role.roleKey } });
                await tx.userPosition.create({ data: { userId, positionId: position.id } });
              } else {
                const projectId = role.projectId!;
                await tx.projectMember.create({ data: { userId, projectId, positionKey: role.roleKey } });
                await tx.projectRosterMember.upsert({ where: { projectId_userId: { projectId, userId } }, create: { projectId, userId }, update: {} });
              }
            }
            status = "approved";
          }
        }
        const updated = await tx.employeeRegistration.update({ where: { id }, data: {
          status, revision: { increment: 1 }, reason, reviewedBy: actorId, reviewedAt: new Date(),
          ...(input.decision !== "return" ? { departmentId: input.departmentId, proposedRoles: roles.map((role) => ({ ...role })) } : {}),
          ...(userId ? { userId } : {})
        } });
        if (status === "approved" && userId) {
          const chairmanRequired = row.status === "chairman_review" || roles.some(role => IMPORTANT_EMPLOYEE_ROLES.includes(role.roleKey));
          const roleKey = chairmanRequired || !actorRoles.includes("comprehensive_director") ? "chairman" : "comprehensive_director";
          await recordIndependentApproval(tx, {
            businessType: "employee_registration", businessId: id, applicantUserId: userId, actorUserId: actorId,
            roleKey, nodeName: roleKey === "chairman" ? "董事长" : "综合部主管", comment: reason, signedAt: updated.reviewedAt,
            form: { title: "员工入职审批单", code: row.name, projectId: null, companyName: "",
              summary: [{ label: "入职员工", value: row.name }, { label: "联系电话", value: row.phone }] }
          });
          await recordPersonnelFact(tx, { userId, actorUserId: actorId, action: "onboarding_approve", reason: reason || "批准员工入职",
            before: { registrationId: id, status: row.status }, after: { registrationId: id, departmentId: input.departmentId ?? null,
              roles: roles.map(role => ({ roleKey: role.roleKey, scope: resolveRoleAssignmentScope(role.roleKey, role), projectId: role.projectId ?? null })) } });
        }
        await this.audit.record(tx, { actorUserId: actorId, action: `employee.registration.${input.decision}`,
          businessType: "employee_registration", businessId: id,
          metadata: { revision: updated.revision, reason, status, ...(userId ? { userId } : {}) } });
        let chairmanNoticeQueued = false;
        if (status === "chairman_review" && this.independentNotices) {
          const chairmen = await this.loadGlobalActiveRoleHolderIds(tx, "chairman");
          if (chairmen.length) {
            chairmanNoticeQueued = await this.independentNotices.queueDuty(tx, {
              domain: "employee_onboarding",
              reviewKind: "employee_registration",
              businessId: id,
              recipientUserIds: chairmen,
              actorUserId: actorId,
              eventKey: `refer:rev:${updated.revision}`,
              stage: "chairman_review"
            });
          }
        }
        return { summary: applicationSummary(updated), chairmanNoticeQueued };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 }).then(({ summary, chairmanNoticeQueued }) => {
        if (chairmanNoticeQueued) {
          void this.independentNotices?.afterCommit();
        }
        return summary;
      });
    } catch (error) {
      if (isConcurrentConflict(error)) {
        throw new ConflictException("申请或人员信息已变化，请刷新后查看最新结果");
      }
      throw error;
    }
  }

  private async validateAssignment(tx: Prisma.TransactionClient, departmentId: string | undefined, roles: EmployeeRoleDto[]) {
    if (!departmentId || !await tx.department.findFirst({ where: { id: departmentId, isActive: true } })) {
      throw new BadRequestException("请选择启用的部门");
    }
    if (roles.some((role) => isRetiredRoleKey(role.roleKey))) {
      throw new BadRequestException(RETIRED_ROLE_ADDITION_ERROR);
    }
    if (!roles.length || roles.some((role) => role.roleKey === "super_admin")) {
      throw new BadRequestException("请选择业务岗位，系统管理员不通过入职申请开通");
    }
    const keys = roles.map((role) => `${role.roleKey}:${resolveRoleAssignmentScope(role.roleKey, role)}:${role.projectId ?? ""}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException("同一岗位和项目不能重复安排");
    for (const role of roles) {
      if (!await tx.position.findUnique({ where: { key: role.roleKey } })) throw new BadRequestException("岗位配置不存在，请联系管理员");
      if (resolveRoleAssignmentScope(role.roleKey, role) === "project" &&
        (!role.projectId || !await tx.project.findFirst({ where: { id: role.projectId, isActive: true } }))) {
        throw new BadRequestException("请为项目岗位选择启用的项目");
      }
    }
  }

  private session(row: EmployeeRegistration) {
    return { application: applicationSummary(row), applicationToken: this.tokens.signApplicationToken(row.id, row.credentialVersion) };
  }
}
