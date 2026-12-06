import { BadRequestException, ConflictException, HttpException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";
import type { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import type { PrismaService } from "../database/prisma.service";
import type { FileService } from "../file/file.service";
import { collapseUnicodeWhitespace, isUnicodeBlank } from "../validation/unicode-whitespace";

export interface InvoiceLedgerDependencies {
  readonly audit: AuditService;
  readonly companyRoles: CompanyRoleResolverService;
  readonly files: FileService;
  readonly globalInvoiceCapabilities: (actorUserId: string) => Promise<{ create: boolean; correct: boolean }>;
  readonly prisma: PrismaService;
}

export const CURRENT_CONFIRMATION_STATUSES = ["pending_review", "confirmed"] as const;

export const INVOICE_RECORD_SOURCE_BUSINESS_TYPE = "spot_procurement";

const MONEY_RESERVE_CONFLICT_MESSAGE =
  "票据覆盖额度已变化，请刷新后重试";

const TICKET_WRITE_CONFLICT_MESSAGE =
  "零星采购票据事实已变化，请刷新后重试";

export function requiredId(value: unknown, message: string) {
  if (
    typeof value !== "string" ||
    isUnicodeBlank(value)
  ) {
    throw new BadRequestException(message);
  }
  return collapseUnicodeWhitespace(value);
}

export function requiredUuidV4(value: unknown) {
  const normalized = requiredId(value, "请填写幂等键");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(normalized)) {
    throw new BadRequestException("幂等键必须为 UUIDv4");
  }
  return normalized.toLowerCase();
}

export function requiredExpectedRevision(value: unknown) {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new BadRequestException("预期版本必须为 0 或更大的整数");
  }
  return value as number;
}

export function optionalId(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return requiredId(value, "业务标识不能为空白");
}

export function dateOnlyText(value: Date) {
  return value.toISOString().slice(0, 10);
}

export function sumBigInt(values: Iterable<bigint>) {
  let result = 0n;
  for (const value of values) result += value;
  return result;
}

export function isoText(value: Date | null) {
  return value?.toISOString() ?? null;
}

function prismaErrorCode(error: unknown) {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  if (code === "P2010") {
    const meta = (error as { meta?: unknown }).meta;
    const databaseCode =
      meta &&
      typeof meta === "object" &&
      "code" in meta
        ? (meta as { code?: unknown }).code
        : undefined;
    if (
      databaseCode === "23505" ||
      databaseCode === "23503" ||
      databaseCode === "23514" ||
      databaseCode === "40001" ||
      databaseCode === "40P01"
    ) {
      return "P2010";
    }
  }
  return typeof code === "string" ? code : undefined;
}

export function runSerializable<T>(
  deps: Pick<InvoiceLedgerDependencies, "prisma">,
  operation: (tx: Prisma.TransactionClient) => Promise<T>
) {
  return deps.prisma.$transaction(operation, {
    isolationLevel:
      Prisma.TransactionIsolationLevel.Serializable
  });
}

export async function runWrite<T>(
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof HttpException) throw error;
    const code = prismaErrorCode(error);
    if (code === "P2034") {
      throw new ConflictException(MONEY_RESERVE_CONFLICT_MESSAGE);
    }
    if (
      code === "P2002" ||
      code === "P2003" ||
      code === "P2025" ||
      code === "P2010"
    ) {
      throw new ConflictException(TICKET_WRITE_CONFLICT_MESSAGE);
    }
    throw error;
  }
}
