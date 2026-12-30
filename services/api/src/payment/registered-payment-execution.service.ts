import { readRegisteredProjectAdvanceStatus, registeredPaymentFingerprint } from "./registered-payment-funding";
import {
  normalizeOutboundLoanOffsetInput,
  outboundLoanOffsetFingerprint
} from "./payment-outbound-loan-offset";
import type { RegisteredPaymentRecoveryProofDto } from "./dto/record-registered-payment-execution.dto";
import { requireLegacyOperatingCents } from "../operating-ledger/operating-money-protocol";
import { currentRegisteredPaymentApproval } from "./registered-payment-approval";
import { resolveRegisteredExistingSource } from "./registered-payment-existing-source";
import { currentRegisteredPaymentDomain } from "./registered-payment-domain";
import {
  isUpwardContractVersion,
  loadTakeoverRootDraftDataByContractIds
} from "../contract/contract-subject-guard";
import { paymentExecutionVoucherFileId } from "./payment-execution-voucher";
import { REGISTERED_PAYMENT_IMPACT_READER, type RegisteredPaymentImpact, type RegisteredPaymentImpactReader, type Task16RegisteredPaymentImpactRuntime } from "./registered-payment-impact-reader";
import { ForbiddenException, Inject, Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";

/** Records payments already made outside the system; it never initiates a bank transfer. */
@Injectable()
export class RegisteredPaymentExecutionService {
  private readonly roles: CompanyRoleResolverService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(REGISTERED_PAYMENT_IMPACT_READER)
    private readonly impactReader?: RegisteredPaymentImpactReader | Task16RegisteredPaymentImpactRuntime,
    @Optional() private readonly visibility?: ProjectVisibilityService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  private async canRegister(tx: Prisma.TransactionClient, actorUserId: string): Promise<boolean> {
    try {
      const roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
      return roles.some(role => ["finance_staff", "finance_director", "comprehensive_director"].includes(role));
    } catch { return false; }
  }

  async existingSource(actorUserId: string, paymentId: string, type: string, id: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      if (!(await this.canRegister(tx, actorUserId))) throw new ForbiddenException("只有当前财务人员或综合部主管可以核验实际付款来源");
      return resolveRegisteredExistingSource(tx,paymentId,type,id);
    });
  }

  private async readProjectName(tx: Prisma.TransactionClient, projectId: string): Promise<string | null> {
    const projectClient = (tx as unknown as {
      project?: {
        findUnique?: (args: { where: { id: string }; select: { name: true } }) => Promise<{ name: string } | null>;
      };
    }).project;
    if (typeof projectClient?.findUnique !== "function") return null;
    const project = await projectClient.findUnique({ where: { id: projectId }, select: { name: true } });
    return project?.name?.trim() || null;
  }

  private async readPayeeName(
    tx: Prisma.TransactionClient,
    request: { contractId?: string | null; affiliateContractFactId?: string | null }
  ): Promise<string | null> {
    if (request.contractId) {
      const contractClient = (tx as unknown as {
        contract?: {
          findUnique?: (args: { where: { id: string }; select: { counterparty: true } }) => Promise<{ counterparty: string } | null>;
        };
      }).contract;
      if (typeof contractClient?.findUnique === "function") {
        const contract = await contractClient.findUnique({
          where: { id: request.contractId },
          select: { counterparty: true }
        });
        if (contract?.counterparty?.trim()) return contract.counterparty.trim();
      }
    }
    if (request.affiliateContractFactId) {
      const affiliateClient = (tx as unknown as {
        projectAffiliateContractFact?: {
          findUnique?: (args: { where: { id: string }; select: { counterpartyName: true } }) => Promise<{ counterpartyName: string } | null>;
        };
      }).projectAffiliateContractFact;
      if (typeof affiliateClient?.findUnique === "function") {
        const fact = await affiliateClient.findUnique({
          where: { id: request.affiliateContractFactId },
          select: { counterpartyName: true }
        });
        if (fact?.counterpartyName?.trim()) return fact.counterpartyName.trim();
      }
    }
    return null;
  }

  async recordedItems(actorUserId: string, paymentId?: string) {
    return runReadOnlyTransaction(this.prisma, async tx=>{
      if (!(await this.canRegister(tx,actorUserId))) throw new ForbiddenException("只有当前财务人员或综合部主管可以查看已登记实付");
      const visibleProjectIds =
        this.visibility && typeof this.visibility.visibleProjectIdsInTransaction === "function"
          ? await this.visibility.visibleProjectIdsInTransaction(tx, actorUserId)
          : null;
      if (visibleProjectIds !== null && visibleProjectIds.length === 0) {
        return { items: [], total: 0 };
      }
      const visibleProjectSet = visibleProjectIds !== null ? new Set(visibleProjectIds) : null;
      const executions = await tx.paymentExecution.findMany({
        where: paymentId ? { paymentRequestId: paymentId } : undefined,
        orderBy: { createdAt: "desc" }
      });
      if (executions.length === 0) return { items: [], total: 0 };

      const executionIds = executions.map((row) => row.id);
      const funding = await tx.registeredPaymentFunding.findMany({
        where: { executionId: { in: executionIds } }
      });
      const fundingByExecutionId = new Map(funding.map(row => [row.executionId, row]));

      const requestIds = [...new Set(executions.map((row) => row.paymentRequestId))];
      type PaymentRequestRow = NonNullable<Awaited<ReturnType<typeof tx.paymentRequest.findUnique>>>;
      const requestById = new Map<string, PaymentRequestRow>();
      if (typeof tx.paymentRequest?.findMany === "function") {
        const requests = await tx.paymentRequest.findMany({ where: { id: { in: requestIds } } });
        for (const row of requests) requestById.set(row.id, row);
      } else {
        for (const id of requestIds) {
          const row = await tx.paymentRequest.findUnique({ where: { id } });
          if (row) requestById.set(row.id, row);
        }
      }

      const supportedRequestIds = new Set<string>();
      const candidateRequests = [...requestById.values()].filter(
        (payment) =>
          payment.paymentSubjectType === "our_company" &&
          Boolean(payment.contractVersionId) &&
          ["settlement", "signed_settlement", "contract_due", "contract_advance"].includes(payment.sourceType)
      );
      if (
        typeof tx.contractVersion?.findMany === "function" &&
        typeof tx.paymentExecutionWagePayableBinding?.findMany === "function" &&
        typeof tx.historicalWageSummaryPaymentExecutionLink?.findMany === "function"
      ) {
        if (candidateRequests.length > 0) {
          const versionIds = [...new Set(candidateRequests.map((r) => r.contractVersionId!))];
          const candidateContractIds = [
            ...new Set(
              candidateRequests
                .map((r) => r.contractId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const [versions, takeoverRootByContractId] = await Promise.all([
            tx.contractVersion.findMany({
              where: { id: { in: versionIds } },
              select: { id: true, contractId: true, signingSubjectType: true, draftData: true }
            }),
            loadTakeoverRootDraftDataByContractIds(tx, candidateContractIds)
          ]);
          const versionById = new Map(versions.map((v) => [v.id, v]));
          const versionMatchedRequests = candidateRequests.filter((r) => {
            if (!r.contractVersionId) return false;
            const version = versionById.get(r.contractVersionId);
            if (!version || version.signingSubjectType !== "our_company") return false;
            const contractId = r.contractId ?? version.contractId;
            const takeoverRootDraftData = contractId
              ? takeoverRootByContractId.get(contractId)
              : undefined;
            return !isUpwardContractVersion(version, takeoverRootDraftData);
          });
          if (versionMatchedRequests.length > 0) {
            const matchedRequestIds = versionMatchedRequests.map((r) => r.id);
            const allRequestExecutions = await tx.paymentExecution.findMany({
              where: { paymentRequestId: { in: matchedRequestIds } },
              select: { id: true, paymentRequestId: true }
            });
            const allRelatedExecutionIds = [...new Set(allRequestExecutions.map((row) => row.id))];
            const wageLinkedExecutionIds = new Set<string>();
            if (allRelatedExecutionIds.length > 0) {
              const [wageBindings, historicalWageLinks] = await Promise.all([
                tx.paymentExecutionWagePayableBinding.findMany({
                  where: { paymentExecutionId: { in: allRelatedExecutionIds } },
                  select: { paymentExecutionId: true }
                }),
                tx.historicalWageSummaryPaymentExecutionLink.findMany({
                  where: { paymentExecutionId: { in: allRelatedExecutionIds } },
                  select: { paymentExecutionId: true }
                })
              ]);
              for (const binding of wageBindings) wageLinkedExecutionIds.add(binding.paymentExecutionId);
              for (const link of historicalWageLinks) wageLinkedExecutionIds.add(link.paymentExecutionId);
            }
            const wageLinkedRequestIds = new Set<string>();
            for (const exec of allRequestExecutions) {
              if (wageLinkedExecutionIds.has(exec.id)) wageLinkedRequestIds.add(exec.paymentRequestId);
            }
            for (const req of versionMatchedRequests) {
              if (!wageLinkedRequestIds.has(req.id)) supportedRequestIds.add(req.id);
            }
          }
        }
      } else {
        for (const req of requestById.values()) {
          if ((await currentRegisteredPaymentDomain(tx, req.id)).supportedDomain) {
            supportedRequestIds.add(req.id);
          }
        }
      }

      const supportedExecutions = executions.filter((execution) => {
        if (!supportedRequestIds.has(execution.paymentRequestId)) return false;
        if (visibleProjectSet !== null) {
          const req = requestById.get(execution.paymentRequestId);
          if (!req || !visibleProjectSet.has(req.projectId)) return false;
        }
        return true;
      });
      if (supportedExecutions.length === 0) return { items: [], total: 0 };

      const supportedRequests = [...new Map(
        supportedExecutions
          .map((execution) => requestById.get(execution.paymentRequestId)!)
          .map((req) => [req.id, req])
      ).values()];

      const actorIds = [...new Set(supportedExecutions.map((row) => row.executedByUserId).filter(Boolean))];
      const actorNameById = new Map<string, string>();
      if (actorIds.length > 0) {
        if (typeof tx.user?.findMany === "function") {
          const users = await tx.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, name: true }
          });
          for (const user of users) actorNameById.set(user.id, user.name);
        } else {
          for (const id of actorIds) {
            const actor = await tx.user.findUnique({ where: { id }, select: { name: true } });
            if (actor?.name) actorNameById.set(id, actor.name);
          }
        }
      }

      const missingVoucherExecutionIds = supportedExecutions
        .filter((execution) => execution.voucherFileId === null)
        .map((execution) => execution.id);
      const supplementaryVoucherByExecutionId = new Map<string, string>();
      if (missingVoucherExecutionIds.length > 0) {
        if (typeof tx.registeredPaymentVoucher?.findMany === "function") {
          const vouchers = await tx.registeredPaymentVoucher.findMany({
            where: { executionId: { in: missingVoucherExecutionIds } },
            select: { executionId: true, fileId: true }
          });
          for (const voucher of vouchers) {
            if (voucher.fileId) supplementaryVoucherByExecutionId.set(voucher.executionId, voucher.fileId);
          }
        } else {
          for (const execution of supportedExecutions) {
            if (execution.voucherFileId !== null) continue;
            const fileId = await paymentExecutionVoucherFileId(tx, execution);
            if (fileId) supplementaryVoucherByExecutionId.set(execution.id, fileId);
          }
        }
      }

      const projectIds = [...new Set(supportedRequests.map((req) => req.projectId).filter(Boolean))];
      const projectNameCache = new Map<string, string | null>();
      const projectClient = (tx as unknown as {
        project?: {
          findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; name: true } }) => Promise<Array<{ id: string; name: string }>>;
        };
      }).project;
      if (projectIds.length > 0) {
        if (typeof projectClient?.findMany === "function") {
          const projects = await projectClient.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, name: true }
          });
          for (const project of projects) {
            projectNameCache.set(project.id, project.name?.trim() || null);
          }
        } else {
          for (const projectId of projectIds) {
            projectNameCache.set(projectId, await this.readProjectName(tx, projectId));
          }
        }
      }

      const contractIds = [...new Set(supportedRequests.map((req) => req.contractId).filter((id): id is string => Boolean(id)))];
      const contractCounterpartyById = new Map<string, string>();
      const contractClient = (tx as unknown as {
        contract?: {
          findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; counterparty: true } }) => Promise<Array<{ id: string; counterparty: string }>>;
        };
      }).contract;
      const canBatchContracts = typeof contractClient?.findMany === "function";
      if (contractIds.length > 0 && typeof contractClient?.findMany === "function") {
        const contracts = await contractClient.findMany({
          where: { id: { in: contractIds } },
          select: { id: true, counterparty: true }
        });
        for (const contract of contracts) {
          if (contract.counterparty?.trim()) {
            contractCounterpartyById.set(contract.id, contract.counterparty.trim());
          }
        }
      }

      const affiliateIds = [...new Set(supportedRequests.map((req) => req.affiliateContractFactId).filter((id): id is string => Boolean(id)))];
      const affiliateCounterpartyById = new Map<string, string>();
      const affiliateClient = (tx as unknown as {
        projectAffiliateContractFact?: {
          findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; counterpartyName: true } }) => Promise<Array<{ id: string; counterpartyName: string }>>;
        };
      }).projectAffiliateContractFact;
      const canBatchAffiliates = typeof affiliateClient?.findMany === "function";
      if (affiliateIds.length > 0 && typeof affiliateClient?.findMany === "function") {
        const facts = await affiliateClient.findMany({
          where: { id: { in: affiliateIds } },
          select: { id: true, counterpartyName: true }
        });
        for (const fact of facts) {
          if (fact.counterpartyName?.trim()) {
            affiliateCounterpartyById.set(fact.id, fact.counterpartyName.trim());
          }
        }
      }

      const supportedExecutionIds = supportedExecutions.map((execution) => execution.id);
      const offsetByExecutionId = new Map<string, { cashPaidCents: bigint }>();
      const offsetClient = (tx as unknown as {
        paymentExecutionOutboundLoanOffset?: {
          findMany?: (args: {
            where: {
              paymentExecutionId: { in: string[] };
              status: string;
              reversedAt: null;
            };
            select: { paymentExecutionId: true; cashPaidCents: true };
          }) => Promise<Array<{ paymentExecutionId: string; cashPaidCents: bigint }>>;
        };
      }).paymentExecutionOutboundLoanOffset;
      const refundClient = (tx as unknown as {
        paymentExecutionRefund?: {
          findMany?: (args: {
            where: { paymentExecutionId: { in: string[] }; executionType: string };
            select: { paymentExecutionId: true; amountCents: true };
          }) => Promise<Array<{ paymentExecutionId: string | null; amountCents: bigint }>>;
        };
      }).paymentExecutionRefund;
      const correctionClient = (tx as unknown as {
        paymentExecutionCorrection?: {
          findMany?: (args: {
            where: { paymentExecutionId: { in: string[] }; status: string };
            orderBy: Array<{ confirmedAt?: "asc" | "desc"; createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
            select: {
              paymentExecutionId: true;
              amountDeltaCents: true;
              correctedPaidAt: true;
              confirmedAt: true;
              createdAt: true;
            };
          }) => Promise<
            Array<{
              paymentExecutionId: string;
              amountDeltaCents: bigint;
              correctedPaidAt?: Date | null;
              confirmedAt?: Date | null;
              createdAt?: Date | null;
            }>
          >;
        };
      }).paymentExecutionCorrection;
      const [offsets, refunds, corrections] = await Promise.all([
        supportedExecutionIds.length > 0 && typeof offsetClient?.findMany === "function"
          ? offsetClient.findMany({
              where: {
                paymentExecutionId: { in: supportedExecutionIds },
                status: "confirmed",
                reversedAt: null
              },
              select: { paymentExecutionId: true, cashPaidCents: true }
            })
          : Promise.resolve([]),
        supportedExecutionIds.length > 0 && typeof refundClient?.findMany === "function"
          ? refundClient.findMany({
              where: {
                paymentExecutionId: { in: supportedExecutionIds },
                executionType: "payment_execution"
              },
              select: { paymentExecutionId: true, amountCents: true }
            })
          : Promise.resolve([]),
        supportedExecutionIds.length > 0 && typeof correctionClient?.findMany === "function"
          ? correctionClient.findMany({
              where: {
                paymentExecutionId: { in: supportedExecutionIds },
                status: "confirmed"
              },
              orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
              select: {
                paymentExecutionId: true,
                amountDeltaCents: true,
                correctedPaidAt: true,
                confirmedAt: true,
                createdAt: true
              }
            })
          : Promise.resolve([])
      ]);
      for (const row of offsets) {
        offsetByExecutionId.set(row.paymentExecutionId, { cashPaidCents: row.cashPaidCents });
      }
      const refundByExecutionId = new Map<string, bigint>();
      for (const row of refunds) {
        if (!row.paymentExecutionId) continue;
        refundByExecutionId.set(
          row.paymentExecutionId,
          (refundByExecutionId.get(row.paymentExecutionId) ?? 0n) + row.amountCents
        );
      }
      const correctionDeltaByExecutionId = new Map<string, bigint>();
      const latestCorrectedPaidAtByExecutionId = new Map<string, { paidAt: Date; sortKey: number }>();
      for (const row of corrections) {
        correctionDeltaByExecutionId.set(
          row.paymentExecutionId,
          (correctionDeltaByExecutionId.get(row.paymentExecutionId) ?? 0n) + row.amountDeltaCents
        );
        if (row.correctedPaidAt instanceof Date && !Number.isNaN(row.correctedPaidAt.getTime())) {
          const sortKey =
            row.confirmedAt instanceof Date
              ? row.confirmedAt.getTime()
              : row.createdAt instanceof Date
                ? row.createdAt.getTime()
                : 0;
          const prev = latestCorrectedPaidAtByExecutionId.get(row.paymentExecutionId);
          if (!prev || sortKey >= prev.sortKey) {
            latestCorrectedPaidAtByExecutionId.set(row.paymentExecutionId, {
              paidAt: row.correctedPaidAt,
              sortKey
            });
          }
        }
      }

      const items = [];
      for (const execution of supportedExecutions) {
        const request = requestById.get(execution.paymentRequestId);
        if (!request) continue;
        const receipt = fundingByExecutionId.get(execution.id);
        const outboundOffset = offsetByExecutionId.get(execution.id);
        const isZeroCashFullOffset = Boolean(outboundOffset && outboundOffset.cashPaidCents === 0n);
        const refundedCents = refundByExecutionId.get(execution.id) ?? 0n;
        const correctionDeltaCents = correctionDeltaByExecutionId.get(execution.id) ?? 0n;
        const rawNetCents = execution.amountCents + correctionDeltaCents - refundedCents;
        const netCents = rawNetCents > 0n ? rawNetCents : 0n;
        const isFullyRefunded = netCents === 0n && refundedCents > 0n;
        const effectivePaidAt = latestCorrectedPaidAtByExecutionId.get(execution.id)?.paidAt ?? execution.paidAt;
        const snapshot = receipt?.actualPayerSnapshot;
        const actualPayerName = receipt
          ? (receipt.actualPayerKind === "public_cash"
              ? "\u516c\u5171\u73b0\u91d1"
              : snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && typeof snapshot.name === "string" && snapshot.name.trim()
                ? snapshot.name
                : "\u4ed8\u6b3e\u8d44\u91d1\u8d44\u6599\u5f85\u6838\u5bf9")
          : isZeroCashFullOffset
            ? "对外出借全额抵扣（0元打款）"
            : (execution.companyEntityNameSnapshot?.trim() || "历史实付账户待核对");
        const resolvedVoucherFileId =
          execution.voucherFileId ?? supplementaryVoucherByExecutionId.get(execution.id) ?? null;
        const voucherPending = isZeroCashFullOffset || netCents === 0n ? false : resolvedVoucherFileId === null;
        const projectName = projectNameCache.get(request.projectId) ?? null;
        let payeeName: string | null = null;
        if (request.contractId && canBatchContracts) {
          payeeName = contractCounterpartyById.get(request.contractId) ?? null;
        }
        if (!payeeName && request.affiliateContractFactId && canBatchAffiliates) {
          payeeName = affiliateCounterpartyById.get(request.affiliateContractFactId) ?? null;
        }
        if (!payeeName && ((request.contractId && !canBatchContracts) || (request.affiliateContractFactId && !canBatchAffiliates))) {
          payeeName = await this.readPayeeName(tx, request);
        }
        const paymentMatter = request.paymentMatter?.trim() || request.amountCalculationExplanation?.trim() || null;
        const createdAtIso = (execution.createdAt instanceof Date ? execution.createdAt : execution.paidAt).toISOString();
        items.push({executionId:execution.id,paymentId:request.id,paymentRequestId:request.id,code:request.code,projectId:request.projectId,
          projectName,payeeName,paymentMatter,createdAt:createdAtIso,
          amountCents:netCents.toString(),
          ...(netCents !== execution.amountCents ? { originalAmountCents: execution.amountCents.toString() } : {}),
          ...(refundedCents > 0n ? { refundedAmountCents: refundedCents.toString(), fullyRefunded: isFullyRefunded } : {}),
          paidAt:chinaDateOnly(effectivePaidAt),registeredByName:actorNameById.get(execution.executedByUserId)??"原登记人",actualPayerName,
          voucherPending,canSupplementVoucher:Boolean(!isZeroCashFullOffset && netCents > 0n && receipt && execution.voucherFileId === null && voucherPending),resultKey:execution.idempotencyKey});
      }
      return {items,total:items.length};
    });
  }

  /** Kept on direct `this.prisma.$transaction(..., { isolationLevel: RepeatableRead })` so `proveReadOnlyPaymentRecovery` can statically verify its exact read-only call set. */
  async recoveryProof(actorUserId: string, paymentId: string, input: RegisteredPaymentRecoveryProofDto) {
    return this.prisma.$transaction(async tx => {
      if (!(await this.canRegister(tx, actorUserId))) throw new ForbiddenException("只有当前财务人员或综合部主管可以查询实际付款登记");
      const unconfirmed = {status:"unconfirmed"} as const;
      const execution = await tx.paymentExecution.findUnique({where:{idempotencyKey:input.idempotencyKey.trim().toLowerCase()}});
      if (input.existingSource || !execution || execution.paymentRequestId !== paymentId || execution.executedByUserId !== actorUserId) return unconfirmed;
      const domain = await currentRegisteredPaymentDomain(tx, execution.paymentRequestId);
      if (!domain.supportedDomain || !domain.payment) return unconfirmed;
      const funding = await tx.registeredPaymentFunding.findUnique({where:{executionId:execution.id}});
      if (!funding) {
        const offsetClient = (tx as unknown as {
          paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
        }).paymentExecutionOutboundLoanOffset;
        const offset =
          typeof offsetClient?.findUnique === "function"
            ? await offsetClient.findUnique({ where: { paymentExecutionId: execution.id } })
            : null;
        if (!offset || offset.cashPaidCents !== 0n || !input.outboundLoanOffset) return unconfirmed;
        const normalizedOffset = normalizeOutboundLoanOffsetInput(
          input.outboundLoanOffset,
          execution.amountCents
        );
        if (!normalizedOffset || normalizedOffset.cashPaidCents !== 0n) return unconfirmed;
        const expectedOffsetFingerprint = outboundLoanOffsetFingerprint({
          paymentRequestId: execution.paymentRequestId,
          actorUserId,
          idempotencyKey: input.idempotencyKey.trim().toLowerCase(),
          totalAmountCents: execution.amountCents,
          cashPaidCents: normalizedOffset.cashPaidCents,
          offsetAmountCents: normalizedOffset.offsetAmountCents,
          counterpartyKey: normalizedOffset.counterpartyKey,
          offsetNote: normalizedOffset.offsetNote,
          crossPartyBasis: offset.isCrossParty ? normalizedOffset.crossPartyBasis : null,
          crossPartyEvidenceFileId: offset.isCrossParty
            ? normalizedOffset.crossPartyEvidenceFileId
            : null,
          ...(input.voidRemainingAfterPayment === true
            ? {
                voidRemainingAfterPayment: true,
                voidRemainingReason: (input.voidRemainingReason ?? "").trim()
              }
            : {})
        });
        if (offset.payloadFingerprint !== expectedOffsetFingerprint) return unconfirmed;
        return {status:"matched",executionId:execution.id} as const;
      }
      if (funding.payloadFingerprint !== registeredPaymentFingerprint(execution.paymentRequestId,actorUserId,input)) return unconfirmed;
      if (input.confirmedProjectAdvance && await readRegisteredProjectAdvanceStatus(tx, execution.id, {
        actorUserId, projectId: domain.payment.projectId, accountId: funding.accountId,
        companyId: funding.actualPayerId, input: input.confirmedProjectAdvance
      }) !== "matched") return unconfirmed;
      return {status:"matched",executionId:execution.id} as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async result(actorUserId: string, idempotencyKey: string) {
    const operation = async (tx: Prisma.TransactionClient, read?: RegisteredPaymentImpactReader) => {
      if (!(await this.canRegister(tx, actorUserId))) throw new ForbiddenException("只有当前财务人员或综合部主管可以查询实际付款登记");
      const unconfirmed = { status: "unconfirmed", message: "尚未查到付款登记结果，请保留原请求并继续查询" } as const;
      const execution = await tx.paymentExecution.findUnique({ where: { idempotencyKey: idempotencyKey.trim().toLowerCase() } });
      if (!execution) return unconfirmed;
      const domain = await currentRegisteredPaymentDomain(tx, execution.paymentRequestId);
      if (!domain.supportedDomain || !domain.payment) throw new ForbiddenException("该付款记录不属于此办理入口，请经原业务权限入口核验");
      const funding = await tx.registeredPaymentFunding.findUnique({where:{executionId:execution.id}});
      const offsetClient = (tx as unknown as {
        paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
      }).paymentExecutionOutboundLoanOffset;
      const offset =
        typeof offsetClient?.findUnique === "function"
          ? await offsetClient.findUnique({ where: { paymentExecutionId: execution.id }, include: { slices: { orderBy: { sliceOrder: "asc" } } } })
          : null;
      // New registrations have no original voucher and must carry either the committed funding receipt or a 0-cash full outbound-loan offset.
      if (execution.voucherFileId === null && !funding && !(offset && offset.cashPaidCents === 0n)) return unconfirmed;
      const facts = await tx.operatingFact.findMany({
        where: { sourceType: "payment_execution", sourceBusinessId: execution.id },
        select: { id: true, sourceVersion: true, basisSnapshot: true, actualPayerSubjectKind: true, actualPayerSubjectId: true }
      });
      const factIds = facts.map(fact => fact.id);
      let impacts: RegisteredPaymentImpact[] = [];
      if (factIds.length) {
        impacts = read
          ? await read(tx, { requestKey: execution.idempotencyKey, executionId: execution.id,
              paymentId: domain.payment.id, projectId: domain.payment.projectId }, factIds)
          : await tx.operatingImpactEntry.findMany({
              where: { factId: { in: factIds } },
              select: { factId: true, impactKind: true, amountCents: true, numericProtocolVersion: true, subjectKind: true, subjectId: true }
            });
      }
      const relationshipEntries = await tx.interEntityRelationshipEntry.findMany({where:{paymentExecutionId:execution.id,sourceType:{in:["registered_payment_execution","outbound_loan_offset"]}}});
      const voucherFileId = await paymentExecutionVoucherFileId(tx,execution);
      const canSupplementVoucher = Boolean(funding && execution.voucherFileId === null && voucherFileId === null);
      const intercompany = relationshipEntries.map(entry=>({entryId:entry.id,entryKind:entry.entryKind,debtorCompanyId:entry.originalDebtorCompanyId,creditorCompanyId:entry.creditorCompanyId,amountCents:entry.amountCents.toString(),status:entry.status,voucherPending:entry.sourceType==="registered_payment_execution" ? voucherFileId===null : false}));
      const effects = facts.map(fact=>({ factId: fact.id, sourceVersion: fact.sourceVersion, recordedVoucherPending: fact.basisSnapshot && typeof fact.basisSnapshot === "object" && !Array.isArray(fact.basisSnapshot) ? fact.basisSnapshot.voucherPending === true : false, actualPayerKind: fact.actualPayerSubjectKind, actualPayerId: fact.actualPayerSubjectId,
        impacts: impacts.filter(impact=>impact.factId===fact.id).map(impact=>({ kind: impact.impactKind, amountCents: requireLegacyOperatingCents(impact).toString(), subjectKind: impact.subjectKind, subjectId: impact.subjectId })) }));
      return { status: "recorded", canSupplementVoucher, execution: {
        executionId: execution.id, paymentId: execution.paymentRequestId,
        amountCents: execution.amountCents.toString(), paidAt: chinaDateOnly(execution.paidAt),
        voucherPending: funding ? voucherFileId === null : false
      }, ...(offset ? { outboundLoanOffset: { id: offset.id, code: offset.code, counterpartyKey: offset.counterpartyKey, status: offset.status, isCrossParty: offset.isCrossParty, cashPaidCents: offset.cashPaidCents.toString(), offsetAmountCents: offset.offsetAmountCents.toString(), offsetAmountYuan: offset.offsetAmountYuan.toFixed(4), sliceCount: offset.slices.length } } : {}), effects, intercompany };
    };
    const reader = this.impactReader;
    if (reader && typeof reader !== "function") {
      try {
        return await reader.withTransaction(operation);
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code === "TASK16_APP_IMPACT_READER_PROOF" || code === "TASK16_CLIENT_IMPACT_READER_TRANSACTION") {
          throw new ServiceUnavailableException("暂时无法核对实付影响，请稍后查询");
        }
        throw error;
      }
    }
    return runReadOnlyTransaction(this.prisma, tx => operation(tx, reader));
  }

  async workItems(actorUserId: string) {
    const result = await this.loadWorkItems(actorUserId, false);
    if (!result) throw new ForbiddenException("只有当前财务人员或综合部主管可以办理实际付款");
    return result;
  }

  /**
   * 站内待办铃铛与首页待办统计：公司对公合同付款仅通知出纳（finance_staff），
   * 绝不向财务主管（finance_director）或综合部主管推送日常打款待办。
   */
  async visibleWorkItems(actorUserId: string) {
    return this.loadWorkItems(actorUserId, true);
  }

  private async loadWorkItems(actorUserId: string, primaryDutyOnly: boolean) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      let roles: readonly string[];
      try {
        roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
      } catch {
        return null;
      }
      if (primaryDutyOnly) {
        if (!roles.includes("finance_staff")) return null;
      } else if (!roles.some(role => ["finance_staff", "finance_director", "comprehensive_director"].includes(role))) {
        return null;
      }
      const visibleProjectIds =
        this.visibility && typeof this.visibility.visibleProjectIdsInTransaction === "function"
          ? await this.visibility.visibleProjectIdsInTransaction(tx, actorUserId)
          : null;
      if (visibleProjectIds !== null && visibleProjectIds.length === 0) {
        return { items: [], total: 0 };
      }
      const requests = await tx.paymentRequest.findMany({
        where: {
          status: { in: ["approved_pending_payment", "partially_paid"] },
          paymentSubjectType: "our_company",
          remainingWithdrawnCents: null,
          ...(visibleProjectIds !== null ? { projectId: { in: visibleProjectIds } } : {})
        },
        orderBy: { id: "asc" }
      });
      const planRequestIds = requests.filter((r) => Boolean(r.paymentPlanId)).map((r) => r.id);
      const planIds = [...new Set(requests.map((r) => r.paymentPlanId).filter((id): id is string => Boolean(id)))];
      const [planRows, planItemRows] = planIds.length > 0 && typeof tx.paymentPlan?.findMany === "function" && typeof tx.paymentPlanItem?.findMany === "function"
        ? await Promise.all([
            tx.paymentPlan.findMany({
              where: { id: { in: planIds } },
              select: { id: true, code: true, title: true }
            }),
            tx.paymentPlanItem.findMany({
              where: { paymentRequestId: { in: planRequestIds } },
              select: {
                paymentRequestId: true,
                plannedPayerAccountScopeKey: true,
                plannedPayerAccountNameSnapshot: true
              }
            })
          ])
        : [[], []];
      const planById = new Map(planRows.map((p) => [p.id, p]));
      const planItemByPaymentId = new Map(
        planItemRows
          .filter((item) => item.paymentRequestId)
          .map((item) => [item.paymentRequestId!, item])
      );
      const projectNameCache = new Map<string, string | null>();
      const workItemContractIds = [
        ...new Set(
          requests
            .map((r) => r.contractId)
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
      ];
      const takeoverRootByContractId = await loadTakeoverRootDraftDataByContractIds(
        tx,
        workItemContractIds
      );
      const items = [];
      for (const request of requests) {
        const takeoverRootDraftData = request.contractId
          ? (takeoverRootByContractId.get(request.contractId) ?? null)
          : undefined;
        if (!(await currentRegisteredPaymentDomain(tx, request.id, takeoverRootDraftData)).supportedDomain) continue;
        const round = await currentRegisteredPaymentApproval(tx,request.id);
        const matchesStandalone =
          round &&
          round.status === "approved" &&
          round.businessType === "payment_request" &&
          round.businessId === request.id;
        const matchesFundPlan =
          round &&
          round.status === "approved" &&
          Boolean(request.paymentPlanId) &&
          round.businessType === "project_fund_plan" &&
          round.businessId === request.paymentPlanId;
        if (!matchesStandalone && !matchesFundPlan) continue;
        const remaining = (request.approvedAmountCents ?? request.requestedAmountCents) - request.paidAmountCents;
        if (remaining <= 0n) continue;
        const createdAtIso = request.createdAt instanceof Date ? request.createdAt.toISOString() : request.updatedAt.toISOString();
        const submittedDate = round.createdAt ?? request.createdAt ?? request.updatedAt;
        const submittedAtIso = submittedDate instanceof Date ? submittedDate.toISOString() : createdAtIso;
        if (!projectNameCache.has(request.projectId)) {
          projectNameCache.set(request.projectId, await this.readProjectName(tx, request.projectId));
        }
        const projectName = projectNameCache.get(request.projectId) ?? null;
        const payeeName = await this.readPayeeName(tx, request);
        const paymentMatter = request.paymentMatter?.trim() || request.amountCalculationExplanation?.trim() || null;
        const parentPlan = request.paymentPlanId ? planById.get(request.paymentPlanId) : undefined;
        const planItem = planItemByPaymentId.get(request.id);
        items.push({ paymentId: request.id, paymentRequestId: request.id, code: request.code, projectId: request.projectId,
          projectName,
          payeeName,
          contractId: request.contractId ?? null,
          paymentMatter,
          applicantUserId: round.applicantUserId ?? null,
          createdAt: createdAtIso,
          submittedAt: submittedAtIso,
          paidAmountCents: request.paidAmountCents.toString(), remainingAmountCents: remaining.toString(),
          expectedPaymentUpdatedAt: request.updatedAt.toISOString(),
          ...(request.paymentPlanId
            ? {
                paymentPlanId: request.paymentPlanId,
                paymentPlanCode: parentPlan?.code ?? null,
                paymentPlanTitle: parentPlan?.title ?? null,
                plannedFundAccountScopeKey: planItem?.plannedPayerAccountScopeKey ?? null,
                plannedFundAccountLabel: planItem?.plannedPayerAccountNameSnapshot ?? null
              }
            : {}) });
      }
      return { items, total: items.length };
    });
  }
}
