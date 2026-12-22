import { businessAmountToPaymentCents } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

export const PAYMENT_TEXT_AGREEMENT_BASIS = "text_agreement_v1";

export function isConfirmedTextAgreementContract(
  contract: { contractTypeKey: string | null; voidedAt?: Date | null },
  version: {
    numericProtocolVersion: number;
    status: string;
    effectiveAt: Date | null;
    settlementMode: string | null;
    settlementModeConfirmedAt: Date | null;
    settlementModeConfirmedByUserId: string | null;
  }
): boolean {
  return (
    ["other", "generic_contract", "general_direct_payment"].includes(
      contract.contractTypeKey ?? ""
    ) &&
    !contract.voidedAt &&
    version.numericProtocolVersion === 2 &&
    version.status === "effective" &&
    Boolean(version.effectiveAt) &&
    version.settlementMode === "direct_payment" &&
    Boolean(version.settlementModeConfirmedAt) &&
    Boolean(version.settlementModeConfirmedByUserId)
  );
}

function isUndefinedFunctionError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2010" &&
    String(error.meta?.code ?? "") === "42883"
  );
}

async function readEffectiveSignedChangeRow(
  tx: Partial<Pick<Prisma.TransactionClient, "$queryRaw" | "contractSignedChange">>,
  version: { id: string; contractId: string },
  projectId: string
): Promise<{ effectiveAmountYuan?: Prisma.Decimal | string | number | null } | undefined> {
  if (typeof tx.$queryRaw === "function") {
    try {
      const rows = await tx.$queryRaw<
        Array<{ effectiveAmountYuan?: Prisma.Decimal | string | number | null }>
      >`
        SELECT "effectiveAmountYuan"
        FROM public.jg_read_effective_contract_change_amount_v1(${version.id}::text, ${projectId}::text, ${version.contractId}::text)
      `;
      return Array.isArray(rows) ? rows[0] : undefined;
    } catch (error) {
      if (!isUndefinedFunctionError(error)) {
        throw error;
      }
    }
  }

  const signedChangeClient = (
    tx as unknown as {
      contractSignedChange?: {
        findMany?: (args: {
          where: {
            baseVersionId: string;
            contractId: string;
            status: "approved";
          };
          orderBy: { sequenceNo: "desc" };
          take: number;
          select: { effectiveAmountYuan: true };
        }) => Promise<Array<{ effectiveAmountYuan: Prisma.Decimal | string | number | null }>>;
      };
    }
  ).contractSignedChange;
  if (typeof signedChangeClient?.findMany !== "function") {
    return undefined;
  }
  const rows = await signedChangeClient.findMany({
    where: {
      baseVersionId: version.id,
      contractId: version.contractId,
      status: "approved"
    },
    orderBy: { sequenceNo: "desc" },
    take: 1,
    select: { effectiveAmountYuan: true }
  });
  return Array.isArray(rows) ? rows[0] : undefined;
}

export async function readDirectPaymentContractLimit(
  tx: Partial<Pick<Prisma.TransactionClient, "$queryRaw" | "contractSignedChange">>,
  version: {
    id: string;
    contractId: string;
    amountLimitType: string;
    amountYuan?: Prisma.Decimal | null;
    numericProtocolVersion?: number | null;
  },
  projectId: string
): Promise<bigint | null> {
  if (version.amountLimitType === "unlimited") return null;
  const change = await readEffectiveSignedChangeRow(tx, version, projectId);
  const hasEffectiveChange =
    change !== null &&
    change !== undefined &&
    typeof change === "object" &&
    Object.prototype.hasOwnProperty.call(change, "effectiveAmountYuan");
  const rawAmount = hasEffectiveChange
    ? change.effectiveAmountYuan
    : (version.numericProtocolVersion === undefined || version.numericProtocolVersion === null || version.numericProtocolVersion === 2
        ? version.amountYuan
        : null);
  if (rawAmount === null || rawAmount === undefined) return null;
  const decimal = rawAmount instanceof Prisma.Decimal ? rawAmount : new Prisma.Decimal(rawAmount);
  const cents = businessAmountToPaymentCents(decimal.toFixed(4));
  return cents === null ? null : BigInt(cents);
}

export async function readTextAgreementContractLimit(
  tx: Partial<Pick<Prisma.TransactionClient, "$queryRaw" | "contractSignedChange">>,
  version: {
    id: string;
    contractId: string;
    amountLimitType: string;
    amountYuan?: Prisma.Decimal | null;
    numericProtocolVersion?: number | null;
  },
  projectId: string
): Promise<bigint | null> {
  return readDirectPaymentContractLimit(tx, version, projectId);
}

export async function readTextPaymentAgreement(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  input: { contractVersionId: string; paymentTermsVersionId: string; projectId: string; contractId: string }
) {
  const [row] = await tx.$queryRaw<Array<{ agreementText: string }>>`
    SELECT "agreementText" FROM public.jg_read_text_payment_agreement_v1(
      ${input.contractVersionId}::text, ${input.paymentTermsVersionId}::text,
      ${input.projectId}::text, ${input.contractId}::text)
  `;
  if (!row?.agreementText.trim()) return null;
  return {
    paymentTermsVersionId: input.paymentTermsVersionId,
    agreementText: row.agreementText,
    fingerprint: createHash("sha256").update(JSON.stringify([input.paymentTermsVersionId, row.agreementText])).digest("hex")
  };
}
