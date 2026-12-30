import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsYuan,
  moneyCentsToApi,
  sumDbMoneyToBigInt
} from "../money/decimal-money";
import {
  CONTRACT_TAKEOVER_BALANCE_SELECT,
  type ContractTakeoverBalanceRow,
  toHistoricalContractPaymentBalance
} from "../payment/contract-takeover-balance";
import { settlementStatusForNetPaid } from "../payment/payment-financial-facts";
import { sumContractDueAllocatedCentsForSettlement } from "../payment/payment-request-capacity";
import {
  calculateContractDuePaymentCapacityBigInt,
  calculateSettlementPaymentCapacityBigInt,
  CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES,
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES
} from "../payment/settlement-payment-capacity";
import { loadSettlementPaymentConfirmationFacts } from "../payment/settlement-confirmation-facts";
import { PROJECT_PROXY_PAYMENT_SOURCE_TYPE } from "./project-operating-source.adapter";
import type {
  RecordProjectProxyPaymentDto,
  ProjectProxyPaymentType
} from "./dto/record-project-proxy-payment.dto";
import { resolveCurrentProjectAffiliate } from "./project-affiliate-subject";
import {
  EFFECTIVE_SETTLEMENT_STATUSES,
  normalizePositiveMoneyCents,
  optionalTrimmed,
  type ProjectDependencies,
  projectMoneyToApi,
  requiredTrimmed
} from "./project-common";

const PROXY_PAYMENT_TYPE_LABELS: Record<ProjectProxyPaymentType, string> = {
  material: "材料",
  equipment: "机械",
  labor: "劳务",
  professional_subcontract: "专业分包",
  other: "其他"
};

function parseProxyPaymentDate(value: unknown): Date {
  if (typeof value !== "string") {
    throw new BadRequestException("总包代付日期不正确，请重新选择");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("总包代付日期不正确，请重新选择");
  }
  return parsed;
}

function normalizeProxyPaymentType(value: unknown): ProjectProxyPaymentType {
  if (typeof value !== "string") {
    throw new BadRequestException("总包代付类型不正确，请重新选择");
  }
  if (!Object.prototype.hasOwnProperty.call(PROXY_PAYMENT_TYPE_LABELS, value)) {
    throw new BadRequestException("总包代付类型不正确，请重新选择");
  }
  return value as ProjectProxyPaymentType;
}

function toProxyPaymentReadModel(proxyPayment: {
  id: string;
  projectId: string;
  paidAt: Date;
  amountCents: bigint;
  generalContractorName: string;
  paidTargetName: string;
  paymentType: string;
  paymentSubjectType?: string | null;
  affiliateAssignmentId?: string | null;
  affiliateBusinessPartyVersionId?: string | null;
  affiliateNameSnapshot?: string | null;
  description?: string | null;
  voucherFileId: string;
  recordedByUserId: string;
  contractId?: string | null;
  settlementId?: string | null;
  createdAt: Date;
}) {
  const paymentType = normalizeProxyPaymentType(proxyPayment.paymentType as ProjectProxyPaymentType);
  return {
    id: proxyPayment.id,
    projectId: proxyPayment.projectId,
    paidAt: proxyPayment.paidAt.toISOString(),
    amountCents: projectMoneyToApi(proxyPayment.amountCents),
    generalContractorName: proxyPayment.generalContractorName,
    paidTargetName: proxyPayment.paidTargetName,
    paymentType,
    paymentTypeLabel: PROXY_PAYMENT_TYPE_LABELS[paymentType],
    paymentSubjectType: proxyPayment.paymentSubjectType ?? "affiliate",
    affiliateAssignmentId: proxyPayment.affiliateAssignmentId ?? null,
    affiliateBusinessPartyVersionId:
      proxyPayment.affiliateBusinessPartyVersionId ?? null,
    affiliateNameSnapshot: proxyPayment.affiliateNameSnapshot ?? null,
    description: proxyPayment.description ?? null,
    voucherFileId: proxyPayment.voucherFileId,
    recordedByUserId: proxyPayment.recordedByUserId,
    contractId: proxyPayment.contractId ?? null,
    settlementId: proxyPayment.settlementId ?? null,
    createdAt: proxyPayment.createdAt.toISOString()
  };
}

export async function recordProxyPayment(deps: Pick<ProjectDependencies, "audit" | "auth" | "operatingSources" | "prisma">, projectId: string, actorUserId: string, input: RecordProjectProxyPaymentDto) {
  const amountCents = normalizePositiveMoneyCents(
    input.amountCents,
    "总包代付金额必须大于 0"
  );
  const paidAt = parseProxyPaymentDate(input.paidAt);
  const generalContractorName = requiredTrimmed(
    input.generalContractorName,
    "请填写总包单位"
  );
  const paidTargetName = requiredTrimmed(input.paidTargetName, "请填写代付对象");
  const paymentType = normalizeProxyPaymentType(input.paymentType);
  const voucherFileId = requiredTrimmed(input.voucherFileId, "请上传总包代付凭证");
  const confirmationPassword = requiredTrimmed(
    input.confirmationPassword,
    "请输入当前登录密码后再登记总包代付"
  );
  const description =
    typeof input.description === "string" ? input.description.trim() || undefined : undefined;
  const requestedContractId = optionalTrimmed(input.contractId);
  const requestedSettlementId = optionalTrimmed(input.settlementId);

  if (!deps.auth) {
    throw new Error("总包代付确认服务暂不可用，请稍后重试或联系管理员");
  }
  if (
    typeof (deps.prisma as unknown as { project?: { findFirst?: unknown } })?.project?.findFirst === "function" &&
    typeof (deps.prisma as unknown as { fileObject?: { findUnique?: unknown } })?.fileObject?.findUnique === "function"
  ) {
    const project = await deps.prisma.project.findFirst({
      where: { id: projectId, isActive: true },
      select: { id: true }
    });
    if (!project) {
      throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    }
    const voucher = await deps.prisma.fileObject.findUnique({
      where: { id: voucherFileId },
      select: { id: true, uploadedByUserId: true }
    });
    if (!voucher) {
      throw new NotFoundException("代付凭证不存在，请重新上传");
    }
    if (voucher.uploadedByUserId !== actorUserId) {
      throw new BadRequestException("只能使用本人上传的代付凭证");
    }
    if (requestedContractId && typeof (deps.prisma as unknown as { contract?: { findFirst?: unknown } })?.contract?.findFirst === "function") {
      const contract = await deps.prisma.contract.findFirst({
        where: {
          projectId: project.id,
          voidedAt: null,
          OR: [{ id: requestedContractId }, { code: requestedContractId }, { temporaryCode: requestedContractId }]
        },
        select: { id: true }
      });
      if (!contract) {
        throw new NotFoundException("关联合同不属于当前项目，请重新选择");
      }
    }
  }
  const assertPasswordInTx =
    typeof (deps.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
    typeof (deps.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
      ? await prepareDeferredOutOfTxPasswordCheck(deps.auth, actorUserId, confirmationPassword)
      : (await deps.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

  return deps.prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, isActive: true },
      select: { id: true }
    });

    if (!project) {
      throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    }
    const currentAffiliate = await resolveCurrentProjectAffiliate(tx, project.id);

    const voucher = await tx.fileObject.findUnique({
      where: { id: voucherFileId },
      select: { id: true, uploadedByUserId: true }
    });

    if (!voucher) {
      throw new NotFoundException("代付凭证不存在，请重新上传");
    }

    if (voucher.uploadedByUserId !== actorUserId) {
      throw new BadRequestException("只能使用本人上传的代付凭证");
    }
    await assertPasswordInTx(tx);

    let linkedContractId = requestedContractId ?? null;
    let linkedSettlementId = requestedSettlementId ?? null;
    let linkedSettlementSync: {
      id: string;
      status: string;
      payableAmountCents: bigint;
      paidAmountCents: bigint;
      existingProxyPaidCents: bigint;
    } | null = null;
    let contractDueCapacityChecked = false;
    let affiliatePaymentSubject = {
      assignmentId: currentAffiliate.assignmentId,
      businessPartyVersionId: currentAffiliate.businessPartyVersionId,
      name: currentAffiliate.name
    };

    if (requestedContractId) {
      const contract = await tx.contract.findFirst({
        where: {
          projectId: project.id,
          voidedAt: null,
          OR: [
            { id: requestedContractId },
            { code: requestedContractId },
            { temporaryCode: requestedContractId }
          ]
        },
        select: { id: true }
      });

      if (!contract) {
        throw new NotFoundException("关联合同不属于当前项目，请重新选择");
      }

      linkedContractId = contract.id;
      affiliatePaymentSubject = await loadAffiliateContractSubject(tx, contract.id);
    }

    if (requestedSettlementId) {
      const settlement = await tx.settlement.findFirst({
        where: {
          projectId: project.id,
          OR: [{ id: requestedSettlementId }, { code: requestedSettlementId }]
        },
        select: {
          id: true,
          contractId: true,
          status: true
        }
      });

      if (!settlement) {
        throw new NotFoundException("关联合同结算不属于当前项目，请重新选择");
      }

      if (!EFFECTIVE_SETTLEMENT_STATUSES.has(settlement.status)) {
        throw new BadRequestException("关联合同结算尚未归档生效，不能登记总包代付");
      }

      if (linkedContractId && settlement.contractId !== linkedContractId) {
        throw new BadRequestException("关联合同结算与所选合同不一致，请重新选择");
      }

      linkedSettlementId = settlement.id;
      linkedContractId = settlement.contractId;
      if (!requestedContractId) {
        affiliatePaymentSubject = await loadAffiliateContractSubject(
          tx,
          settlement.contractId
        );
      }
      await assertContractDueProxyPaymentCapacity(tx, linkedContractId, amountCents);
      contractDueCapacityChecked = true;

      const lockedSettlement = await tx.settlement.findFirst({
        where: {
          id: settlement.id,
          status: { in: [...EFFECTIVE_SETTLEMENT_STATUSES] }
        },
        select: {
          id: true,
          status: true,
          payableAmountCents: true,
          paidAmountCents: true
        }
      });

      if (!lockedSettlement) {
        throw new BadRequestException("关联合同结算尚未归档生效，不能登记总包代付");
      }

      const [existingProxyPayments, paymentRequests] = await Promise.all([
        tx.projectProxyPayment.findMany({
          where: { settlementId: lockedSettlement.id, voidedAt: null },
          select: { amountCents: true }
        }),
        tx.paymentRequest.findMany({
          where: {
            settlementId: lockedSettlement.id,
            status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES] }
          },
          select: {
            status: true,
            requestedAmountCents: true,
            approvedAmountCents: true,
            paidAmountCents: true,
            remainingWithdrawnCents: true
          }
        })
      ]);
      const proxyPaidCents = sumDbMoneyToBigInt(
        existingProxyPayments.map((payment) => payment.amountCents),
        "项目代付金额"
      );
      const capacity = calculateSettlementPaymentCapacityBigInt({
        payableAmountCents: lockedSettlement.payableAmountCents,
        actualPaidAmountCents: lockedSettlement.paidAmountCents,
        proxyPaidAmountCents: proxyPaidCents,
        paymentRequests
      });

      if (dbMoneyToBigInt(amountCents, "本次总包代付金额") > capacity.remainingCents) {
        throw new BadRequestException(
          `本次总包代付超过结算剩余可付金额，当前最多可代付 ${formatMoneyCentsAsYuan(
            capacity.remainingCents > 0n ? capacity.remainingCents : 0n
          )} 元`
        );
      }

      linkedSettlementSync = {
        id: lockedSettlement.id,
        status: lockedSettlement.status,
        payableAmountCents: lockedSettlement.payableAmountCents,
        paidAmountCents: lockedSettlement.paidAmountCents,
        existingProxyPaidCents: proxyPaidCents
      };
    }

    if (linkedContractId && !contractDueCapacityChecked) {
      await assertContractDueProxyPaymentCapacity(tx, linkedContractId, amountCents);
    }

    const proxyPayment = await tx.projectProxyPayment.create({
      data: {
        projectId: project.id,
        paidAt,
        amountCents,
        generalContractorName,
        paidTargetName,
        paymentType,
        paymentSubjectType: "affiliate",
        affiliateAssignmentId: affiliatePaymentSubject.assignmentId,
        affiliateBusinessPartyVersionId:
          affiliatePaymentSubject.businessPartyVersionId,
        affiliateNameSnapshot: affiliatePaymentSubject.name,
        description,
        voucherFileId,
        recordedByUserId: actorUserId,
        contractId: linkedContractId,
        settlementId: linkedSettlementId
      }
    });

    if (linkedSettlementSync && typeof tx.settlement?.update === "function") {
      const contractDueAllocatedCents = await sumContractDueAllocatedCentsForSettlement(
        tx,
        linkedSettlementSync.id
      );
      const nextSettlementStatus = settlementStatusForNetPaid(
        linkedSettlementSync.paidAmountCents,
        linkedSettlementSync.payableAmountCents,
        linkedSettlementSync.existingProxyPaidCents + amountCents + contractDueAllocatedCents
      );
      if (nextSettlementStatus !== linkedSettlementSync.status) {
        await tx.settlement.update({
          where: { id: linkedSettlementSync.id },
          data: { status: nextSettlementStatus }
        });
      }
    }

    await deps.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId: project.id,
        sourceType: PROJECT_PROXY_PAYMENT_SOURCE_TYPE,
        sourceBusinessId: proxyPayment.id
      },
      actorUserId
    );

    await deps.audit.record(tx, {
      actorUserId,
      action: "project.proxy_payment.record",
      businessType: "project_proxy_payment",
      businessId: proxyPayment.id,
      metadata: {
        projectId: project.id,
        proxyPaymentId: proxyPayment.id,
        amountCents: moneyCentsToApi(amountCents),
        paymentType,
        paymentSubjectType: "affiliate",
        affiliateAssignmentId: affiliatePaymentSubject.assignmentId,
        affiliateBusinessPartyVersionId:
          affiliatePaymentSubject.businessPartyVersionId,
        affiliateNameSnapshot: affiliatePaymentSubject.name,
        generalContractorName,
        paidTargetName,
        voucherFileId,
        contractId: linkedContractId,
        settlementId: linkedSettlementId
      }
    });

    return toProxyPaymentReadModel(proxyPayment);
  });
}

async function loadAffiliateContractSubject(
  tx: Prisma.TransactionClient,
  contractId: string
): Promise<{ assignmentId: string; businessPartyVersionId: string; name: string }> {
  const version = await tx.contractVersion.findFirst({
    where: { contractId },
    orderBy: { versionNo: "desc" },
    select: {
      signingSubjectType: true,
      affiliateAssignmentId: true,
      affiliateBusinessPartyVersionId: true,
      affiliateNameSnapshot: true
    }
  });
  if (!version) {
    throw new NotFoundException("关联合同版本不存在，请重新选择");
  }
  if (version.signingSubjectType !== "affiliate") {
    throw new BadRequestException("该合同冻结为我方签约，不能登记施工企业付款");
  }
  if (
    !version.affiliateAssignmentId ||
    !version.affiliateBusinessPartyVersionId ||
    !version.affiliateNameSnapshot
  ) {
    throw new BadRequestException("关联合同缺少冻结的施工企业主体快照，不能登记施工企业付款");
  }
  return {
    assignmentId: version.affiliateAssignmentId,
    businessPartyVersionId: version.affiliateBusinessPartyVersionId,
    name: version.affiliateNameSnapshot
  };
}

async function historicalBalanceForProxyPaymentContract(
  tx: Prisma.TransactionClient,
  contractId: string
) {
  const clients = tx as unknown as {
    contract?: {
      findUnique(args: {
        where: { id: string };
        select: { source: true };
      }): Promise<{ source?: string | null } | null>;
    };
    contractTakeover?: {
      findFirst(args: {
        where: { contractId: string };
        select: typeof CONTRACT_TAKEOVER_BALANCE_SELECT;
      }): Promise<ContractTakeoverBalanceRow | null>;
    };
  };

  const [contract, takeover] = await Promise.all([
    clients.contract?.findUnique
      ? clients.contract.findUnique({
          where: { id: contractId },
          select: { source: true }
        })
      : Promise.resolve(null),
    clients.contractTakeover?.findFirst
      ? clients.contractTakeover.findFirst({
          where: { contractId },
          select: CONTRACT_TAKEOVER_BALANCE_SELECT
        })
      : Promise.resolve(null)
  ]);

  if (takeover) {
    if (takeover.takeoverStatus !== "confirmed") {
      throw new BadRequestException("历史合同接管尚未主管确认，不能登记总包代付");
    }
    if (!takeover.historicalBalanceConfirmedAt) {
      throw new BadRequestException("历史接管余额尚未确认，不能登记总包代付");
    }
    return toHistoricalContractPaymentBalance(takeover);
  }

  if (contract?.source === "historical_takeover") {
    throw new BadRequestException("历史合同接管记录缺失或尚未确认，不能登记总包代付");
  }

  return undefined;
}

async function assertContractDueProxyPaymentCapacity(
  tx: Prisma.TransactionClient,
  contractId: string,
  amountCents: bigint
): Promise<void> {
  const clients = tx as unknown as {
    $queryRaw?: <T = unknown>(query: Prisma.Sql) => Promise<T>;
    settlement?: {
      findMany?: (args: {
        where: { contractId: string; status: { in: string[] } };
        select: {
          id: true;
          status: true;
          amountCents: true;
          paidAmountCents: true;
          contractVersionId: true;
          isFinal: true;
          paymentTermsVersionId: true;
        };
      }) => Promise<
        Array<{
          id: string;
          status: string;
          amountCents: bigint;
          paidAmountCents: bigint;
          contractVersionId?: string;
          isFinal: boolean;
          paymentTermsVersionId: string;
        }>
      >;
    };
    paymentTermsStage?: {
      findMany: (args: {
        where: {
          paymentTermsVersionId: { in: string[] };
          OR: Array<{ basis?: string; stageType?: string }>;
        };
        select: {
          paymentTermsVersionId: true;
          stageType: true;
          basis: true;
          ratioBps: true;
          fixedAmountCents: true;
          triggerAnchor: true;
          dueDays: true;
          advanceDeductionMode: true;
          advanceDeductionRatioBps: true;
          advanceDeductionStartRatioBps: true;
        };
      }) => Promise<
        Array<{
          paymentTermsVersionId: string;
          stageType: string;
          basis: string;
          ratioBps: number | null;
          fixedAmountCents: bigint | null;
          triggerAnchor: string;
          dueDays: number;
          advanceDeductionMode: string | null;
          advanceDeductionRatioBps: number | null;
          advanceDeductionStartRatioBps: number | null;
        }>
      >;
    };
    contractVersion?: {
      findMany: (args: {
        where: { id: { in: string[] } };
        select: { id: true; amountCents: true };
      }) => Promise<Array<{ id: string; amountCents: bigint }>>;
    };
    settlementArchiveFile?: {
      findMany: (args: {
        where: { settlementId: { in: string[] }; status: string; confirmedAt: { not: null } };
        select: { settlementId: true; confirmedAt: true };
      }) => Promise<Array<{ settlementId: string; confirmedAt: Date | null }>>;
    };
  };

  if (
    !clients.$queryRaw ||
    !clients.settlement?.findMany ||
    !clients.paymentTermsStage ||
    !clients.settlementArchiveFile
  ) {
    throw new Error("总包代付容量检查服务暂不可用，请稍后重试或联系管理员");
  }

  await clients.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Contract"
      WHERE "id" = ${contractId}
      FOR UPDATE
    `);

  await clients.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Settlement"
      WHERE "contractId" = ${contractId}
        AND "status" IN (${Prisma.join([...CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES])})
      FOR UPDATE
    `);
  const historicalBalance = await historicalBalanceForProxyPaymentContract(tx, contractId);

  const contractSettlements = await clients.settlement.findMany({
    where: {
      contractId,
      status: { in: [...CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES] }
    },
    select: {
      id: true,
      status: true,
      amountCents: true,
      paidAmountCents: true,
      contractVersionId: true,
      isFinal: true,
      paymentTermsVersionId: true
    }
  });
  const settlementIds = contractSettlements.map((settlement) => settlement.id);
  const paymentTermsVersionIds = [
    ...new Set([
      ...contractSettlements.map((settlement) => settlement.paymentTermsVersionId),
      ...(historicalBalance?.paymentTermsVersionId ? [historicalBalance.paymentTermsVersionId] : [])
    ])
  ];

  if (!paymentTermsVersionIds.length) {
    throw new BadRequestException("当前合同没有可用于总包代付的有效结算或历史期初余额，请先核对结算归档和接管余额");
  }

  const [
    paymentTermsStages,
    settlementArchiveFiles,
    paymentRequests,
    advancePaymentRequests,
    proxyPayments,
    contractVersion
  ] = await Promise.all([
    clients.paymentTermsStage.findMany({
      where: {
        paymentTermsVersionId: { in: paymentTermsVersionIds },
        OR: [{ basis: "current_settlement" }, { stageType: "advance" }]
      },
      select: {
        paymentTermsVersionId: true,
        stageType: true,
        basis: true,
        ratioBps: true,
        fixedAmountCents: true,
        triggerAnchor: true,
        dueDays: true,
        advanceDeductionMode: true,
        advanceDeductionRatioBps: true,
        advanceDeductionStartRatioBps: true
      }
    }),
    loadSettlementPaymentConfirmationFacts(tx, settlementIds),
    tx.paymentRequest.findMany({
      where: {
        contractId,
        sourceType: { in: ["settlement", "contract_due"] },
        status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
      },
      select: {
        settlementId: true,
        sourceType: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    }),
    tx.paymentRequest.findMany({
      where: {
        contractId,
        sourceType: "contract_advance",
        paymentTermsVersionId: { in: paymentTermsVersionIds },
        paidAmountCents: { gt: 0 }
      },
      select: {
        paymentTermsVersionId: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    }),
    tx.projectProxyPayment.findMany({
      where: {
        voidedAt: null,
        OR: [{ contractId }, { settlementId: { in: settlementIds } }]
      },
      select: { amountCents: true }
    }),
    clients.contractVersion
      ? clients.contractVersion.findMany({
          where: {
            id: {
              in: [
                ...new Set(
                  contractSettlements
                    .map((settlement) => settlement.contractVersionId)
                    .filter(Boolean)
                )
              ] as string[]
            }
          },
          select: { id: true, amountCents: true }
        })
      : Promise.resolve([])
  ]);
  const amountByVersionId = new Map(contractVersion.map((version) => [version.id, version.amountCents]));
  const fallbackContractAmountCents = sumDbMoneyToBigInt(
    contractSettlements.map((settlement) => settlement.amountCents),
    "合同结算金额"
  );
  const contractAmountCentsByPaymentTermsVersionId = contractSettlements.reduce<Record<string, bigint>>(
    (amountByTermsId, settlement) => ({
      ...amountByTermsId,
      [settlement.paymentTermsVersionId]:
        (settlement.contractVersionId
          ? amountByVersionId.get(settlement.contractVersionId)
          : undefined) ?? fallbackContractAmountCents
    }),
    {}
  );

  const capacity = calculateContractDuePaymentCapacityBigInt({
    asOf: new Date(),
    settlements: contractSettlements,
    paymentTermsStages,
    settlementArchiveFiles,
    paymentRequests,
    proxyPaidAmountCents: sumDbMoneyToBigInt(
      proxyPayments.map((payment) => payment.amountCents),
      "项目代付金额"
    ),
    contractAmountCents: fallbackContractAmountCents,
    contractAmountCentsByPaymentTermsVersionId,
    advancePaymentRequests,
    historicalBalance
  });

  if (dbMoneyToBigInt(amountCents, "本次总包代付金额") > capacity.remainingCents) {
    throw new BadRequestException(
      `本次总包代付超过合同当前可代付金额，当前最多可代付 ${formatMoneyCentsAsYuan(
        capacity.remainingCents > 0n ? capacity.remainingCents : 0n
      )} 元`
    );
  }
}
