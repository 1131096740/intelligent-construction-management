import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma, type ContractSignedChange, type ContractVersion } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { businessAmountFromLegacyCents, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import type { AuditService } from "../audit/audit.service";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import {
  isSimpleContractChangeDirection,
  resolveSimpleChangeDeltaYuan,
  SIMPLE_FORM_KEY,
  simpleText
} from "../contract-html-document/contract-simple-workbench.types";
import { fundBalanceWitnessBinding, signFundBalanceWitness } from "../fund-account/fund-balance-witness-signing";
import { CONTRACT_SIGNED_CHANGE_SOURCE_TYPE } from "../operating-ledger/contract-signed-change-operating-source.adapter";
import type { OperatingSourceAppendPort } from "../operating-ledger/operating-source-replay.service";

export const SIMPLE_ORIGINAL_CONTRACT_KEY = "simpleOriginalContract";
export const SIMPLE_ORIGINAL_CONTRACT_CONVERGENCE_KEY = "simpleOriginalContractConvergence";

export interface SimpleOriginalContractLink {
  id: string;
  versionId: string;
  name: string;
  code: string;
}

export interface SimpleOriginalContractConvergence {
  originalContractId: string;
  originalVersionId: string;
  signedChangeId: string;
  appendixFormalFileId: string;
  appendixFileId: string;
  amountDeltaYuan: string;
  convergedAt: string;
}

export interface OriginalContractEffectiveSummary {
  id: string;
  versionId: string;
  name: string;
  code: string;
  isUnlimited: boolean;
  currentEffectiveAmountYuan: string | null;
}

export interface SupplementConvergenceAppendixFile {
  fileId: string;
  contentSha256: string;
  sizeBytes: number;
  pageCount: number;
}

export interface ConvergeChangeSupplementInput {
  carrierContract: {
    id: string;
    projectId: string;
    name: string;
    code: string | null;
    temporaryCode: string | null;
    contractTypeKey: string | null;
  };
  carrierVersion: Pick<
    ContractVersion,
    "id" | "contractId" | "draftData" | "amountCents" | "amountYuan" | "numericProtocolVersion" | "draftRevision"
  >;
  actorUserId: string;
  submitterUserId: string;
  reviewerUserId?: string;
  approvalInstanceId?: string | null;
  appendixFile: SupplementConvergenceAppendixFile;
  convergedAt: Date;
  audit?: Pick<AuditService, "record">;
  operatingSources?: OperatingSourceAppendPort;
}

export function readSimpleOriginalContractLink(draftData: unknown): SimpleOriginalContractLink | null {
  const link = recordValue(recordValue(draftData)[SIMPLE_ORIGINAL_CONTRACT_KEY]);
  const id = simpleText(link.id);
  if (!id) return null;
  return {
    id,
    versionId: simpleText(link.versionId),
    name: simpleText(link.name),
    code: simpleText(link.code)
  };
}

export function readSimpleOriginalContractConvergence(draftData: unknown): SimpleOriginalContractConvergence | null {
  const value = recordValue(recordValue(draftData)[SIMPLE_ORIGINAL_CONTRACT_CONVERGENCE_KEY]);
  const signedChangeId = simpleText(value.signedChangeId);
  const originalContractId = simpleText(value.originalContractId);
  if (!signedChangeId || !originalContractId) return null;
  return {
    originalContractId,
    originalVersionId: simpleText(value.originalVersionId),
    signedChangeId,
    appendixFormalFileId: simpleText(value.appendixFormalFileId),
    appendixFileId: simpleText(value.appendixFileId),
    amountDeltaYuan: simpleText(value.amountDeltaYuan),
    convergedAt: simpleText(value.convergedAt)
  };
}

export function isPendingChangeSupplementConvergence(
  contract: { contractTypeKey?: string | null },
  version: { draftData?: unknown }
): boolean {
  return contract.contractTypeKey === "change_supplement" && Boolean(readSimpleOriginalContractLink(version.draftData)?.id);
}

export function isBridgedChangeSupplementCarrier(
  contract: { contractTypeKey?: string | null },
  version: { draftData?: unknown; status?: string | null }
): boolean {
  if (contract.contractTypeKey !== "change_supplement") return false;
  if (version.status !== undefined && version.status !== null && version.status !== "effective") return false;
  return Boolean(readSimpleOriginalContractConvergence(version.draftData)?.signedChangeId);
}

function isPgCode(error: unknown, pgCode: string): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
    return error.meta?.code === pgCode;
  }
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
    if (candidate.meta?.code === pgCode || candidate.code === pgCode) return true;
    if (typeof candidate.message === "string" && candidate.message.includes(pgCode)) return true;
  }
  return false;
}

function baseVersionAmountYuan(
  version: Pick<ContractVersion, "pricingNature" | "amountLimitType" | "numericProtocolVersion" | "amountYuan" | "amountCents">
): { isUnlimited: boolean; amountYuan: string | null } {
  const isUnlimited =
    version.amountLimitType === "unlimited" ||
    version.amountLimitType === "uncapped" ||
    (version.pricingNature === "framework" && version.amountLimitType === "unlimited");
  if (isUnlimited) {
    return { isUnlimited: true, amountYuan: null };
  }
  if (version.numericProtocolVersion === 2) {
    return {
      isUnlimited: false,
      amountYuan: version.amountYuan == null ? null : version.amountYuan.toFixed(4)
    };
  }
  return {
    isUnlimited: false,
    amountYuan: businessAmountFromLegacyCents(version.amountCents)
  };
}

export async function readOriginalContractEffectiveAmount(
  tx: Prisma.TransactionClient,
  originalContractId: string,
  projectId: string
): Promise<OriginalContractEffectiveSummary | null> {
  const originalContract = await tx.contract.findFirst({
    where: { id: originalContractId, projectId, voidedAt: null },
    select: { id: true, name: true, code: true, temporaryCode: true, projectId: true }
  });
  if (!originalContract) return null;

  const effectiveVersion = await tx.contractVersion.findFirst({
    where: { contractId: originalContract.id, status: "effective" },
    orderBy: [{ versionNo: "desc" }, { id: "asc" }],
    select: {
      id: true,
      pricingNature: true,
      amountLimitType: true,
      numericProtocolVersion: true,
      amountYuan: true,
      amountCents: true
    }
  });
  if (!effectiveVersion) return null;

  const base = baseVersionAmountYuan(effectiveVersion);
  if (base.isUnlimited) {
    return {
      id: originalContract.id,
      versionId: effectiveVersion.id,
      name: originalContract.name,
      code: originalContract.code ?? originalContract.temporaryCode ?? "",
      isUnlimited: true,
      currentEffectiveAmountYuan: null
    };
  }

  let effectiveAmountYuan = base.amountYuan;
  const queryRaw = (tx as { $queryRaw?: Prisma.TransactionClient["$queryRaw"] }).$queryRaw;
  let readViaFunction = false;
  if (typeof queryRaw === "function") {
    try {
      const rows = await tx.$queryRaw<Array<{ effectiveAmountYuan: Prisma.Decimal | string | number | null }>>(Prisma.sql`
        SELECT "effectiveAmountYuan"
        FROM public.jg_read_effective_contract_change_amount_v1(
          ${effectiveVersion.id}::text,
          ${projectId}::text,
          ${originalContract.id}::text
        )
      `);
      readViaFunction = true;
      if (Array.isArray(rows) && rows.length > 0 && rows[0]?.effectiveAmountYuan != null) {
        const raw = rows[0].effectiveAmountYuan;
        effectiveAmountYuan =
          raw instanceof Prisma.Decimal ? raw.toFixed(4) : new Prisma.Decimal(raw).toFixed(4);
      }
    } catch (error) {
      if (isPgCode(error, "42501")) {
        throw new ForbiddenException("当前账号无权读取原合同当前有效金额");
      }
      if (!isPgCode(error, "42883")) {
        throw error;
      }
    }
  }

  if (!readViaFunction) {
    const signedChangeClient = (tx as unknown as {
      contractSignedChange?: {
        findFirst?: (args: {
          where: { contractId: string; baseVersionId: string; status: "approved" };
          orderBy: { sequenceNo: "desc" };
          select: { effectiveAmountYuan: true };
        }) => Promise<{ effectiveAmountYuan: Prisma.Decimal | string | number | null } | null>;
        findMany?: (args: {
          where: { contractId: string; baseVersionId: string; status: "approved" };
          orderBy: { sequenceNo: "desc" };
          take?: number;
          select: { effectiveAmountYuan: true };
        }) => Promise<Array<{ effectiveAmountYuan: Prisma.Decimal | string | number | null }>>;
      };
    }).contractSignedChange;

    if (typeof signedChangeClient?.findFirst === "function") {
      const latest = await signedChangeClient.findFirst({
        where: { contractId: originalContract.id, baseVersionId: effectiveVersion.id, status: "approved" },
        orderBy: { sequenceNo: "desc" },
        select: { effectiveAmountYuan: true }
      });
      if (latest?.effectiveAmountYuan != null) {
        effectiveAmountYuan =
          latest.effectiveAmountYuan instanceof Prisma.Decimal
            ? latest.effectiveAmountYuan.toFixed(4)
            : new Prisma.Decimal(latest.effectiveAmountYuan).toFixed(4);
      }
    } else if (typeof signedChangeClient?.findMany === "function") {
      const rows = await signedChangeClient.findMany({
        where: { contractId: originalContract.id, baseVersionId: effectiveVersion.id, status: "approved" },
        orderBy: { sequenceNo: "desc" },
        take: 1,
        select: { effectiveAmountYuan: true }
      });
      const latest = rows?.[0];
      if (latest?.effectiveAmountYuan != null) {
        effectiveAmountYuan =
          latest.effectiveAmountYuan instanceof Prisma.Decimal
            ? latest.effectiveAmountYuan.toFixed(4)
            : new Prisma.Decimal(latest.effectiveAmountYuan).toFixed(4);
      }
    }
  }

  return {
    id: originalContract.id,
    versionId: effectiveVersion.id,
    name: originalContract.name,
    code: originalContract.code ?? originalContract.temporaryCode ?? "",
    isUnlimited: false,
    currentEffectiveAmountYuan: effectiveAmountYuan
  };
}

export function resolveSupplementSignedDeltaYuan(
  carrierVersion: Pick<ContractVersion, "draftData" | "amountCents" | "amountYuan" | "numericProtocolVersion">
): string {
  const simpleForm = recordValue(recordValue(carrierVersion.draftData)[SIMPLE_FORM_KEY]);
  const rawDelta = simpleText(simpleForm.changeAmountDeltaYuan);
  if (rawDelta) {
    const normalized = normalizeBusinessAmount(rawDelta, { allowNegative: true });
    if (normalized !== null) return normalized;
  }
  const direction = isSimpleContractChangeDirection(simpleForm.changeDirection)
    ? simpleForm.changeDirection
    : undefined;
  const amountNum =
    typeof simpleForm.amountYuan === "number" && Number.isFinite(simpleForm.amountYuan)
      ? simpleForm.amountYuan
      : carrierVersion.amountYuan != null
        ? Number(carrierVersion.amountYuan.toString())
        : Number(carrierVersion.amountCents) / 100;
  const computed = resolveSimpleChangeDeltaYuan({
    contractTypeKey: "change_supplement",
    changeDirection: direction,
    amountYuan: Number.isFinite(amountNum) ? amountNum : 0
  });
  return computed ?? "0.0000";
}

function configuredSignedChangeWitnessKey(): string | null {
  const key = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
  if (
    !key ||
    !/^[a-f0-9]{64}$/u.test(key) ||
    key === process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY ||
    key === process.env.FUND_BALANCE_NOTICE_WITNESS_KEY
  ) {
    return null;
  }
  return key;
}

async function isActiveGlobalContractDirector(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  if (!userId || typeof tx.userPosition?.findMany !== "function" || typeof tx.position?.findMany !== "function") {
    return false;
  }
  const positions = await tx.position.findMany({
    where: { key: { in: ["contract_director"] } },
    select: { id: true, key: true }
  });
  if (!positions.length) return false;
  const assignments = await tx.userPosition.findMany({
    where: { userId, projectId: null, positionId: { in: positions.map(item => item.id) } },
    select: { userId: true }
  });
  return assignments.some(item => item.userId === userId);
}

async function resolveConvergenceReviewerUserId(
  tx: Prisma.TransactionClient,
  input: { explicitReviewerUserId?: string; actorUserId: string; approvalInstanceId?: string | null }
): Promise<string> {
  if (input.explicitReviewerUserId) {
    return input.explicitReviewerUserId;
  }
  if (input.approvalInstanceId && typeof tx.approvalActionLog?.findMany === "function") {
    const logs = await tx.approvalActionLog.findMany({
      where: { approvalInstanceId: input.approvalInstanceId, action: "approve" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { actorUserId: true }
    });
    const candidateIds = [...new Set(logs.map(log => log.actorUserId).filter(Boolean))];
    for (const candidateId of candidateIds) {
      if (await isActiveGlobalContractDirector(tx, candidateId)) {
        return candidateId;
      }
    }
    if (candidateIds.length > 0 && !(await isActiveGlobalContractDirector(tx, input.actorUserId))) {
      return candidateIds[0];
    }
  }
  return input.actorUserId;
}

async function writeSignedChangeViaWitnessRpc(
  tx: Prisma.TransactionClient,
  signingKey: string,
  params: {
    projectId: string;
    originalContractId: string;
    originalVersionId: string;
    submitterUserId: string;
    reviewerUserId: string;
    appendixFile: SupplementConvergenceAppendixFile;
    summary: string;
    paymentAgreementText: string | null;
    amountDeltaYuan: string;
  }
): Promise<ContractSignedChange> {
  const submitBinding = await fundBalanceWitnessBinding(tx);
  const submitProof = signFundBalanceWitness(signingKey, [
    "contract_signed_change_submit_v1",
    submitBinding.database,
    submitBinding.role,
    submitBinding.xid,
    submitBinding.backend,
    submitBinding.expires,
    params.projectId,
    params.originalContractId,
    params.originalVersionId,
    params.submitterUserId,
    params.appendixFile.fileId,
    params.appendixFile.contentSha256,
    String(params.appendixFile.sizeBytes),
    String(params.appendixFile.pageCount),
    params.summary,
    params.paymentAgreementText,
    params.amountDeltaYuan
  ]);
  const [submitted] = await tx.$queryRaw<ContractSignedChange[]>(Prisma.sql`
    SELECT * FROM public.jg_submit_contract_signed_change_v1(
      ${params.projectId}::text,
      ${params.originalContractId}::text,
      ${params.originalVersionId}::text,
      ${params.submitterUserId}::text,
      ${params.appendixFile.fileId}::text,
      ${params.appendixFile.contentSha256}::text,
      ${params.appendixFile.sizeBytes}::integer,
      ${params.appendixFile.pageCount}::integer,
      ${params.summary}::text,
      ${params.paymentAgreementText}::text,
      ${params.amountDeltaYuan}::text,
      ${submitBinding.expires}::text,
      ${submitProof}::text
    )
  `);
  if (!submitted) {
    throw new ConflictException("原合同补充协议并入失败，请刷新后重试");
  }

  const selfReviewReason =
    params.reviewerUserId === params.submitterUserId
      ? "在线补充协议经审批盖章归档自动并入原合同"
      : null;
  const reviewBinding = await fundBalanceWitnessBinding(tx);
  const reviewProof = signFundBalanceWitness(signingKey, [
    "contract_signed_change_review_v1",
    reviewBinding.database,
    reviewBinding.role,
    reviewBinding.xid,
    reviewBinding.backend,
    reviewBinding.expires,
    params.projectId,
    params.originalContractId,
    params.originalVersionId,
    submitted.id,
    params.reviewerUserId,
    "approve",
    null,
    selfReviewReason,
    params.appendixFile.fileId,
    params.appendixFile.contentSha256,
    String(params.appendixFile.sizeBytes),
    String(params.appendixFile.pageCount)
  ]);
  const [approved] = await tx.$queryRaw<ContractSignedChange[]>(Prisma.sql`
    SELECT * FROM public.jg_review_contract_signed_change_v1(
      ${params.projectId}::text,
      ${params.originalContractId}::text,
      ${params.originalVersionId}::text,
      ${submitted.id}::text,
      ${params.reviewerUserId}::text,
      ${"approve"}::text,
      ${null}::text,
      ${selfReviewReason}::text,
      ${params.appendixFile.fileId}::text,
      ${params.appendixFile.contentSha256}::text,
      ${params.appendixFile.sizeBytes}::integer,
      ${params.appendixFile.pageCount}::integer,
      ${reviewBinding.expires}::text,
      ${reviewProof}::text
    )
  `);
  if (!approved) {
    throw new ConflictException("原合同补充协议复核并入失败，请刷新后重试");
  }
  return approved;
}

async function writeSignedChangeDirectly(
  tx: Prisma.TransactionClient,
  params: {
    carrierContractId: string;
    carrierVersionId: string;
    originalContractId: string;
    originalVersion: Pick<
      ContractVersion,
      "id" | "draftRevision" | "pricingNature" | "amountLimitType" | "numericProtocolVersion" | "amountYuan" | "amountCents"
    >;
    submitterUserId: string;
    reviewerUserId: string;
    appendixFile: SupplementConvergenceAppendixFile;
    summary: string;
    paymentAgreementText: string | null;
    amountDeltaYuan: string;
    convergedAt: Date;
  }
): Promise<ContractSignedChange> {
  const pendingExisting = await tx.contractSignedChange.findFirst({
    where: { contractId: params.originalContractId, status: "pending_review" },
    select: { id: true }
  });
  if (pendingExisting) {
    throw new ConflictException("原合同已有待复核的补充协议，请先完成原合同补充协议复核后再归档本协议");
  }

  const latestApproved = await tx.contractSignedChange.findFirst({
    where: {
      contractId: params.originalContractId,
      baseVersionId: params.originalVersion.id,
      status: "approved"
    },
    orderBy: { sequenceNo: "desc" },
    select: { effectiveAmountYuan: true }
  });
  const latestAny = await tx.contractSignedChange.findFirst({
    where: { contractId: params.originalContractId },
    orderBy: { sequenceNo: "desc" },
    select: { sequenceNo: true }
  });
  const nextSequenceNo = (latestAny?.sequenceNo ?? 0) + 1;

  const base = baseVersionAmountYuan(params.originalVersion);
  const precedingAmountYuan = latestApproved
    ? latestApproved.effectiveAmountYuan
    : base.isUnlimited || base.amountYuan === null
      ? null
      : new Prisma.Decimal(base.amountYuan);
  const deltaDecimal = new Prisma.Decimal(params.amountDeltaYuan);
  const effectiveAmountYuan = precedingAmountYuan === null ? null : precedingAmountYuan.plus(deltaDecimal);
  if (effectiveAmountYuan !== null && effectiveAmountYuan.lt(0)) {
    throw new ConflictException("减项后原合同有效金额不能小于零，请核对后重试");
  }

  const appendixFormalFileId = randomUUID();
  const signedChangeId = randomUUID();

  await tx.contractFormalFile.create({
    data: {
      id: appendixFormalFileId,
      contractVersionId: params.originalVersion.id,
      purpose: "signed_change_appendix",
      fileId: params.appendixFile.fileId,
      contentSha256: params.appendixFile.contentSha256,
      pageCount: params.appendixFile.pageCount,
      sourceRevision: params.originalVersion.draftRevision,
      status: "active",
      uploadedByUserId: params.submitterUserId,
      declaredByUserId: params.submitterUserId,
      declaredAt: params.convergedAt,
      declarationSnapshot: {
        includesMutualSignatures: true,
        baseVersionId: params.originalVersion.id,
        sourceChangeSupplementContractId: params.carrierContractId,
        sourceChangeSupplementVersionId: params.carrierVersionId
      } as Prisma.InputJsonValue
    }
  });

  await tx.contractSignedChange.create({
    data: {
      id: signedChangeId,
      contractId: params.originalContractId,
      baseVersionId: params.originalVersion.id,
      appendixFormalFileId,
      sequenceNo: nextSequenceNo,
      status: "pending_review",
      summary: params.summary,
      paymentAgreementText: params.paymentAgreementText,
      amountDeltaYuan: deltaDecimal,
      precedingAmountYuan,
      effectiveAmountYuan,
      submittedByUserId: params.submitterUserId
    }
  });

  await tx.contractFormalFile.update({
    where: { id: appendixFormalFileId },
    data: {
      confirmedByUserId: params.reviewerUserId,
      confirmedAt: params.convergedAt,
      confirmationSnapshot: {
        changeId: signedChangeId,
        baseVersionId: params.originalVersion.id,
        sourceChangeSupplementContractId: params.carrierContractId,
        sourceChangeSupplementVersionId: params.carrierVersionId
      } as Prisma.InputJsonValue
    }
  });

  return tx.contractSignedChange.update({
    where: { id: signedChangeId },
    data: {
      status: "approved",
      reviewedByUserId: params.reviewerUserId,
      reviewedAt: params.convergedAt,
      reviewReason: null
    }
  });
}

export async function convergeChangeSupplementToOriginalContract(
  tx: Prisma.TransactionClient,
  input: ConvergeChangeSupplementInput
): Promise<SimpleOriginalContractConvergence | null> {
  if (!isPendingChangeSupplementConvergence(input.carrierContract, input.carrierVersion)) {
    return null;
  }

  const existing = readSimpleOriginalContractConvergence(input.carrierVersion.draftData);
  if (existing) {
    return existing;
  }

  const link = readSimpleOriginalContractLink(input.carrierVersion.draftData);
  if (!link) return null;

  if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${link.id} FOR UPDATE`);
  }

  const originalContract = await tx.contract.findUnique({
    where: { id: link.id },
    select: { id: true, projectId: true, voidedAt: true }
  });
  if (!originalContract || originalContract.projectId !== input.carrierContract.projectId || originalContract.voidedAt) {
    throw new ConflictException("原合同已作废或不存在，无法归档并入该补充协议");
  }

  const originalVersion = await tx.contractVersion.findFirst({
    where: { contractId: originalContract.id, status: "effective" },
    orderBy: [{ versionNo: "desc" }, { id: "asc" }]
  });
  if (!originalVersion) {
    throw new ConflictException("原合同尚无当前生效版本，无法归档并入该补充协议");
  }

  const draft = recordValue(input.carrierVersion.draftData);
  const simpleForm = recordValue(draft[SIMPLE_FORM_KEY]);
  const amountDeltaYuan = resolveSupplementSignedDeltaYuan(input.carrierVersion);
  const namePart = simpleText(simpleForm.contractName) || input.carrierContract.name;
  const codePart = simpleText(simpleForm.contractNo) || input.carrierContract.code || input.carrierContract.temporaryCode || "";
  const summary = [namePart, codePart].filter(Boolean).join(" / ").slice(0, 1000) || "合同补充协议";
  const rawPaymentTerms = simpleText(simpleForm.paymentTermsText);
  const paymentAgreementText = rawPaymentTerms ? rawPaymentTerms.slice(0, 5000) : null;

  const reviewerUserId = await resolveConvergenceReviewerUserId(tx, {
    explicitReviewerUserId: input.reviewerUserId,
    actorUserId: input.actorUserId,
    approvalInstanceId: input.approvalInstanceId
  });

  const witnessKey = configuredSignedChangeWitnessKey();
  let approved: ContractSignedChange | undefined;
  let shouldFallbackDirect = !witnessKey;

  if (witnessKey) {
    try {
      approved = await writeSignedChangeViaWitnessRpc(tx, witnessKey, {
        projectId: originalContract.projectId,
        originalContractId: originalContract.id,
        originalVersionId: originalVersion.id,
        submitterUserId: input.submitterUserId,
        reviewerUserId,
        appendixFile: input.appendixFile,
        summary,
        paymentAgreementText,
        amountDeltaYuan
      });
    } catch (error) {
      if (isPgCode(error, "42883")) {
        shouldFallbackDirect = true;
      } else if (isPgCode(error, "42501")) {
        throw new ForbiddenException("原合同补充协议并入权限校验未通过，请核对经办或主管权限");
      } else if (isPgCode(error, "23505")) {
        throw new ConflictException("原合同已有待复核的补充协议，请先完成原合同补充协议复核后再归档本协议");
      } else if (isPgCode(error, "23514")) {
        throw new ConflictException("原合同版本状态、附件或变更金额不满足并入条件，请核对后重试");
      } else {
        throw error;
      }
    }
  }

  if (shouldFallbackDirect) {
    try {
      approved = await writeSignedChangeDirectly(tx, {
        carrierContractId: input.carrierContract.id,
        carrierVersionId: input.carrierVersion.id,
        originalContractId: originalContract.id,
        originalVersion,
        submitterUserId: input.submitterUserId,
        reviewerUserId,
        appendixFile: input.appendixFile,
        summary,
        paymentAgreementText,
        amountDeltaYuan,
        convergedAt: input.convergedAt
      });
    } catch (error) {
      if (isPgCode(error, "42501")) {
        throw new ForbiddenException("原合同补充协议并入权限校验未通过，请核对经办或主管权限");
      }
      if (isPgCode(error, "23505")) {
        throw new ConflictException("原合同已有待复核的补充协议，请先完成原合同补充协议复核后再归档本协议");
      }
      if (isPgCode(error, "23514")) {
        throw new ConflictException("原合同版本状态、附件或变更金额不满足并入条件，请核对后重试");
      }
      throw error;
    }
  }

  if (!approved) {
    throw new ConflictException("原合同补充协议并入未完成，请刷新后重试");
  }

  const approvedDelta =
    approved.amountDeltaYuan instanceof Prisma.Decimal
      ? approved.amountDeltaYuan
      : new Prisma.Decimal(approved.amountDeltaYuan);
  const convergence: SimpleOriginalContractConvergence = {
    originalContractId: originalContract.id,
    originalVersionId: originalVersion.id,
    signedChangeId: approved.id,
    appendixFormalFileId: approved.appendixFormalFileId,
    appendixFileId: input.appendixFile.fileId,
    amountDeltaYuan: approvedDelta.toFixed(4),
    convergedAt: input.convergedAt.toISOString()
  };

  await tx.contractVersion.update({
    where: { id: input.carrierVersion.id },
    data: {
      draftData: {
        ...draft,
        [SIMPLE_ORIGINAL_CONTRACT_CONVERGENCE_KEY]: convergence
      } as unknown as Prisma.InputJsonObject
    }
  });

  await input.audit?.record(tx, {
    actorUserId: input.actorUserId,
    action: "contract.change_supplement.converge",
    businessType: "contract_version",
    businessId: input.carrierVersion.id,
    metadata: {
      originalContractId: originalContract.id,
      originalVersionId: originalVersion.id,
      signedChangeId: approved.id,
      appendixFormalFileId: approved.appendixFormalFileId,
      appendixFileId: input.appendixFile.fileId,
      amountDeltaYuan: convergence.amountDeltaYuan
    }
  });

  if (!approvedDelta.equals(0)) {
    await input.operatingSources?.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId: originalContract.projectId,
        sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
        sourceBusinessId: approved.id
      },
      input.actorUserId
    );
  }

  return convergence;
}
