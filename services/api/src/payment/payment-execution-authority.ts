import type { RoleKey } from "@jiangkong/shared-domain";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import type { PrismaService } from "../database/prisma.service";
import { currentPublicCashCustodian } from "../fund-account/public-cash-custodian";

export type PaymentExecutionAccountKind = "company" | "public_cash";

export type PaymentExecutionAuthorityMode =
  | "cashier"
  | "public_cash_custodian"
  | "director_proxy";

export const DIRECTOR_PROXY_REASON_MIN_LENGTH = 2;
export const DIRECTOR_PROXY_REASON_MAX_LENGTH = 500;
export const DIRECTOR_PROXY_REASON_REQUIRED_MESSAGE =
  "财务主管代出纳办理对公实付必须填写代办原因（2-500字）";

export interface PaymentExecutionAuthorityInput {
  actorUserId: string;
  accountKind: PaymentExecutionAccountKind;
  accountId?: string | null;
  directorProxyReason?: string | null;
  globalRoles?: readonly RoleKey[];
  effectiveRoles?: readonly RoleKey[];
}

export interface PaymentExecutionAuthorityResult {
  mode: PaymentExecutionAuthorityMode;
  directorProxyReason: string | null;
}

export interface CompanyExecutionCapability {
  canExecute: boolean;
  executionMode: "cashier" | "director_proxy" | null;
  requiresDirectorProxyReason: boolean;
}

export function validateDirectorProxyReason(reason?: string | null): string {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  const length = [...trimmed].length;
  if (
    length < DIRECTOR_PROXY_REASON_MIN_LENGTH ||
    length > DIRECTOR_PROXY_REASON_MAX_LENGTH
  ) {
    throw new BadRequestException(DIRECTOR_PROXY_REASON_REQUIRED_MESSAGE);
  }
  return trimmed;
}

export function resolveCompanyExecutionCapability(
  roles: readonly RoleKey[]
): CompanyExecutionCapability {
  if (roles.includes("finance_staff")) {
    return {
      canExecute: true,
      executionMode: "cashier",
      requiresDirectorProxyReason: false
    };
  }
  if (roles.includes("finance_director")) {
    return {
      canExecute: true,
      executionMode: "director_proxy",
      requiresDirectorProxyReason: true
    };
  }
  return {
    canExecute: false,
    executionMode: null,
    requiresDirectorProxyReason: false
  };
}

export function paymentExecutionAuditMetadata(
  authority: PaymentExecutionAuthorityResult | null | undefined
): Record<string, unknown> {
  if (authority?.mode !== "director_proxy") {
    return {};
  }
  return {
    executedAsDirectorProxy: true,
    directorProxyReason: authority.directorProxyReason
  };
}

async function resolveGlobalRoles(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  provided?: readonly RoleKey[]
): Promise<readonly RoleKey[]> {
  if (provided !== undefined) {
    return provided;
  }
  try {
    return await new CompanyRoleResolverService(
      tx as PrismaService
    ).resolveActiveRoleScopesInTransaction(tx, actorUserId);
  } catch {
    throw new ForbiddenException("当前付款登记账号或公司岗位不可用");
  }
}

/**
 * 全站 6 类正式审批后实付 / 放款 / 互转的唯一权限校验入口。
 *
 * 硬规则：
 * 1. public_cash：仅限全局 comprehensive_director 且匹配现任 publicCashCustody 保管人；
 *    finance_staff / finance_director / finance_accountant 一律 403；禁止传 directorProxyReason。
 * 2. company：
 *    - 持有 finance_staff => mode = "cashier", directorProxyReason = null
 *    - 无 finance_staff 但持有 finance_director => 必须填写 2~500 字 directorProxyReason（否则 400），
 *      返回 mode = "director_proxy"
 *    - finance_accountant / 非财务 comprehensive_director / 其他角色 => 一律 403。
 */
export async function assertPaymentExecutionAuthority(
  tx: Prisma.TransactionClient,
  input: PaymentExecutionAuthorityInput
): Promise<PaymentExecutionAuthorityResult> {
  if (input.accountKind === "public_cash") {
    const globalRoles = await resolveGlobalRoles(
      tx,
      input.actorUserId,
      input.globalRoles
    );
    if (!globalRoles.includes("comprehensive_director")) {
      throw new ForbiddenException(
        "公共现金账户仅限现任公共现金保管人（综合部主管）办理实付，财务人员不可操作公共现金"
      );
    }
    let accountId = input.accountId?.trim() || null;
    if (!accountId && typeof tx.registeredFundAccount?.findUnique === "function") {
      const cashAccount = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { id: true }
      });
      accountId = cashAccount?.id ?? null;
    }
    if (!accountId) {
      throw new ForbiddenException("公共现金账户尚未核对登记，暂不能办理公共现金实付");
    }
    const custodianId = await currentPublicCashCustodian(tx, accountId);
    if (!custodianId || custodianId !== input.actorUserId) {
      throw new ForbiddenException("公共现金账户仅限现任具名保管人（综合部主管）办理实付");
    }
    if (
      input.directorProxyReason !== undefined &&
      input.directorProxyReason !== null &&
      input.directorProxyReason.length > 0
    ) {
      throw new BadRequestException("公共现金实付不支持财务主管代办原因，请勿填写代办原因");
    }
    return {
      mode: "public_cash_custodian",
      directorProxyReason: null
    };
  }

  const companyRoles =
    input.effectiveRoles !== undefined
      ? input.effectiveRoles
      : await resolveGlobalRoles(tx, input.actorUserId, input.globalRoles);

  if (companyRoles.includes("finance_staff")) {
    return {
      mode: "cashier",
      directorProxyReason: null
    };
  }
  if (companyRoles.includes("finance_director")) {
    const directorProxyReason = validateDirectorProxyReason(
      input.directorProxyReason
    );
    return {
      mode: "director_proxy",
      directorProxyReason
    };
  }
  if (companyRoles.includes("finance_accountant")) {
    throw new ForbiddenException("会计岗位仅限只读查账，不能办理实际付款");
  }
  if (companyRoles.includes("comprehensive_director")) {
    throw new ForbiddenException(
      "综合部主管仅限操作公共现金，不能办理公司对公账户实付"
    );
  }
  throw new ForbiddenException(
    "仅出纳可直接办理公司对公账户实付，财务主管须填写代办原因后代办"
  );
}
