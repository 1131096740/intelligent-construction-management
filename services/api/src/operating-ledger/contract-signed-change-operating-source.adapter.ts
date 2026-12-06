import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  downstreamContractRelationship,
  normalizeBusinessAmount
} from "@jiangkong/shared-domain";

import {
  frozenAffiliateFromJson,
  occurredBeforeEffectiveDate,
  optionalJsonText,
  readAffiliateSnapshot,
  readOperatingLedgerEffectiveDate,
  requiredJsonDate,
  requiredJsonRecord,
  requiredJsonText,
  sourceJson,
  stableNamedSubjectId
} from "./formal-operating-source.helpers";
import type {
  OperatingSourceAdapter,
  OperatingSourceFactInput,
  OperatingSourceLocator,
  OperatingSourceSnapshot
} from "./operating-source-adapter";

export const CONTRACT_SIGNED_CHANGE_SOURCE_TYPE = "contract_signed_change";
const SOURCE_LABEL = "合同补充协议";

type OperatingTx = Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0];

interface SignedChangeRecord {
  id: string;
  contractId: string;
  baseVersionId: string;
  appendixFormalFileId?: string | null;
  appendixFileId?: string | null;
  sequenceNo: number;
  status: string;
  summary: string;
  amountDeltaYuan: Prisma.Decimal | string | number;
  precedingAmountYuan: Prisma.Decimal | string | number | null;
  effectiveAmountYuan: Prisma.Decimal | string | number | null;
  reviewedByUserId?: string | null;
  reviewedAt: Date | string | null;
}

interface ContractScopeRow {
  id: string;
  projectId: string;
  code: string | null;
  temporaryCode: string | null;
  name: string;
  counterparty: string;
  voidedAt: Date | null;
}

interface ContractVersionScopeRow {
  id: string;
  contractId: string;
  versionNo: number;
  status: string;
  effectiveAt: Date | null;
  signingSubjectType: string | null;
  companyEntityVersionId: string | null;
  companyEntityIdSnapshot: string | null;
  companyEntityNameSnapshot: string | null;
  affiliateAssignmentId: string | null;
  affiliateBusinessPartyVersionId: string | null;
}

/**
 * 增量投影已复核通过的合同补充协议（ContractSignedChange）净增减额，
 * 不修改历史 V1/V2 ContractOperatingSourceAdapter 行为。
 */
export class ContractSignedChangeOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = CONTRACT_SIGNED_CHANGE_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: OperatingTx,
    projectId: string,
    cutoff?: Date
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const contracts = (
      await tx.contract.findMany({
        where: { projectId, voidedAt: null },
        select: {
          id: true,
          projectId: true,
          code: true,
          temporaryCode: true,
          name: true,
          counterparty: true,
          voidedAt: true
        }
      })
    ).filter((contract) => !contract.voidedAt);
    if (!contracts.length) return [];

    const changes = await this.readApprovedChangesForContracts(
      tx,
      projectId,
      contracts,
      cutoff
    );
    if (!changes.length) return [];

    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versionIds = [...new Set(changes.map((change) => change.baseVersionId))];
    const versions = await tx.contractVersion.findMany({
      where: { id: { in: versionIds } },
      select: {
        id: true,
        contractId: true,
        versionNo: true,
        status: true,
        effectiveAt: true,
        signingSubjectType: true,
        companyEntityVersionId: true,
        companyEntityIdSnapshot: true,
        companyEntityNameSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true
      }
    });
    const versionById = new Map(versions.map((version) => [version.id, version]));
    const effectiveDate = await readOperatingLedgerEffectiveDate(tx, projectId);

    const snapshots: OperatingSourceSnapshot[] = [];
    for (const change of changes) {
      const contract = contractById.get(change.contractId);
      const version = versionById.get(change.baseVersionId);
      if (!contract || !version) continue;
      const snapshot = await this.buildSnapshot(
        tx,
        projectId,
        contract,
        version,
        change,
        effectiveDate
      );
      if (snapshot) snapshots.push(snapshot);
    }
    return snapshots;
  }

  async readSourceSnapshot(
    tx: OperatingTx,
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const signedChangeClient = signedChangeModel(tx);
    if (!signedChangeClient) {
      return null;
    }

    let change: SignedChangeRecord | null = null;
    try {
      change =
        typeof signedChangeClient.findUnique === "function"
          ? await signedChangeClient.findUnique({
              where: { id: locator.sourceBusinessId },
              select: {
                id: true,
                contractId: true,
                baseVersionId: true,
                appendixFormalFileId: true,
                sequenceNo: true,
                status: true,
                summary: true,
                amountDeltaYuan: true,
                precedingAmountYuan: true,
                effectiveAmountYuan: true,
                reviewedByUserId: true,
                reviewedAt: true
              }
            })
          : null;
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        const snapshots = await this.readProjectSnapshots(tx, locator.projectId);
        return (
          snapshots.find(
            (snapshot) => snapshot.sourceBusinessId === locator.sourceBusinessId
          ) ?? null
        );
      }
      throw error;
    }

    if (!change || change.status !== "approved" || !change.reviewedAt) {
      return null;
    }

    const contract = await tx.contract.findFirst({
      where: { id: change.contractId, projectId: locator.projectId, voidedAt: null },
      select: {
        id: true,
        projectId: true,
        code: true,
        temporaryCode: true,
        name: true,
        counterparty: true,
        voidedAt: true
      }
    });
    if (!contract || contract.voidedAt) return null;

    const version = await tx.contractVersion.findUnique({
      where: { id: change.baseVersionId },
      select: {
        id: true,
        contractId: true,
        versionNo: true,
        status: true,
        effectiveAt: true,
        signingSubjectType: true,
        companyEntityVersionId: true,
        companyEntityIdSnapshot: true,
        companyEntityNameSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true
      }
    });
    if (!version) return null;

    const effectiveDate = await readOperatingLedgerEffectiveDate(
      tx,
      locator.projectId
    );
    return this.buildSnapshot(
      tx,
      locator.projectId,
      contract,
      version,
      change,
      effectiveDate
    );
  }

  toOperatingFactInput(snapshot: OperatingSourceSnapshot): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, SOURCE_LABEL);
    const affiliate = frozenAffiliateFromJson(source, SOURCE_LABEL);
    const occurredAt = requiredJsonDate(source, "occurredAt", SOURCE_LABEL);
    const confirmedAt = requiredJsonDate(source, "confirmedAt", SOURCE_LABEL);
    const operatingLedgerEffectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      SOURCE_LABEL
    );
    const deltaYuan = normalizeBusinessAmount(
      requiredJsonText(source, "amountDeltaYuan", SOURCE_LABEL),
      { allowNegative: true }
    );
    if (deltaYuan === null || deltaYuan === "0.0000") {
      throw new BadRequestException("合同补充协议经营调整必须是已确认的非零金额");
    }
    const deltaDecimal = new Prisma.Decimal(deltaYuan);
    const amountYuan = deltaDecimal.abs().toFixed(4);
    const direction = deltaDecimal.lt(0)
      ? ("decrease" as const)
      : ("increase" as const);

    const signingSubjectType = optionalJsonText(source, "signingSubjectType");
    if (signingSubjectType === "draft_unconfirmed") {
      throw new BadRequestException("合同签约主体待补充，不能形成正式经营事实");
    }
    const debtor =
      signingSubjectType === "affiliate"
        ? {
            kind: "construction_enterprise" as const,
            id: affiliate.businessPartyVersionId
          }
        : {
            kind: "participating_company" as const,
            id:
              optionalJsonText(source, "companyEntityVersionId") ??
              requiredJsonText(source, "companyEntityIdSnapshot", "合同签约主体")
          };
    const creditor = {
      kind: "downstream_counterparty" as const,
      id: requiredJsonText(source, "counterpartySubjectId", "合同相对方")
    };

    return {
      entryKind: "original",
      input: {
        projectId: snapshot.projectId,
        sourceType: snapshot.sourceType,
        sourceBusinessId: snapshot.sourceBusinessId,
        sourceBusinessCode: snapshot.sourceBusinessCode,
        sourceVersion: snapshot.sourceVersion,
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}`,
        occurredAt,
        confirmedAt,
        confirmedByUserId: requiredJsonText(
          source,
          "confirmedByUserId",
          SOURCE_LABEL
        ),
        factKind: "downstream_contract",
        operatingLevel: "project",
        evidenceLevel: "A",
        numericProtocolVersion: 2 as const,
        amountCents: null,
        amountYuan,
        currencyCode: "CNY",
        direction: "neutral",
        isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
          occurredAt,
          operatingLedgerEffectiveDate
        ),
        affiliateAssignmentId: affiliate.assignmentId,
        affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
        affiliateNameSnapshot: affiliate.name,
        ...(affiliate.creditCode
          ? { affiliateCreditCodeSnapshot: affiliate.creditCode }
          : {}),
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: "approved_contract_signed_change",
          contractId: requiredJsonText(source, "contractId", SOURCE_LABEL),
          contractVersionId: requiredJsonText(
            source,
            "contractVersionId",
            SOURCE_LABEL
          ),
          sequenceNo: snapshot.sourceVersion
        }),
        subjects: { debtor, creditor },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:commitment`,
            sourceImpactKey: "contract_commitment_reference",
            impactKind: "contract_commitment_reference",
            numericProtocolVersion: 2 as const,
            amountCents: null,
            amountYuan,
            direction,
            subjectRole: "debtor",
            subject: debtor,
            description: "已复核合同补充协议净增减，仅影响承诺，不形成成本或应付"
          }
        ]
      }
    };
  }

  private async readApprovedChangesForContracts(
    tx: OperatingTx,
    projectId: string,
    contracts: readonly ContractScopeRow[],
    cutoff?: Date
  ): Promise<SignedChangeRecord[]> {
    const contractIds = contracts.map((contract) => contract.id);
    const contractIdSet = new Set(contractIds);
    const signedChangeClient = signedChangeModel(tx);

    let rows: SignedChangeRecord[] = [];
    if (typeof signedChangeClient?.findMany === "function") {
      try {
        rows = await signedChangeClient.findMany({
          where: {
            contractId: { in: contractIds },
            status: "approved",
            reviewedAt: {
              not: null,
              ...(cutoff ? { lte: cutoff } : {})
            }
          },
          orderBy: [{ reviewedAt: "asc" }, { sequenceNo: "asc" }],
          select: {
            id: true,
            contractId: true,
            baseVersionId: true,
            appendixFormalFileId: true,
            sequenceNo: true,
            status: true,
            summary: true,
            amountDeltaYuan: true,
            precedingAmountYuan: true,
            effectiveAmountYuan: true,
            reviewedByUserId: true,
            reviewedAt: true
          }
        });
      } catch (error) {
        if (!isPermissionDeniedError(error)) throw error;
        rows = await this.readApprovedChangesViaSecurityDefiner(
          tx,
          projectId,
          contracts
        );
      }
    } else if (typeof tx.$queryRaw === "function") {
      rows = await this.readApprovedChangesViaSecurityDefiner(
        tx,
        projectId,
        contracts
      );
    }

    return (rows ?? []).filter((row) => {
      if (!contractIdSet.has(row.contractId)) return false;
      if (row.status !== "approved") return false;
      const reviewedAt = parseOptionalDate(row.reviewedAt);
      if (!reviewedAt) return false;
      if (cutoff && reviewedAt.getTime() > cutoff.getTime()) return false;
      const deltaYuan = normalizeDeltaYuan(row.amountDeltaYuan);
      return deltaYuan !== null && deltaYuan !== "0.0000";
    });
  }

  private async readApprovedChangesViaSecurityDefiner(
    tx: OperatingTx,
    projectId: string,
    contracts: readonly ContractScopeRow[]
  ): Promise<SignedChangeRecord[]> {
    if (typeof tx.$queryRaw !== "function") return [];
    const contractIds = contracts.map((contract) => contract.id);
    const versions = await tx.contractVersion.findMany({
      where: { contractId: { in: contractIds }, status: "effective" },
      orderBy: { versionNo: "desc" },
      select: { id: true, contractId: true, versionNo: true }
    });
    const latestVersionByContract = new Map<string, string>();
    for (const version of versions ?? []) {
      if (!latestVersionByContract.has(version.contractId)) {
        latestVersionByContract.set(version.contractId, version.id);
      }
    }
    const collected: SignedChangeRecord[] = [];
    for (const [contractId, versionId] of latestVersionByContract.entries()) {
      const listed = await tx.$queryRaw<
        Array<{
          id: string;
          baseVersionId: string;
          sequenceNo: number;
          status: string;
          summary: string;
          amountDeltaYuan: Prisma.Decimal | string | number;
          precedingAmountYuan: Prisma.Decimal | string | number | null;
          effectiveAmountYuan: Prisma.Decimal | string | number | null;
          reviewedAt: Date | string | null;
          appendixFileId: string | null;
        }>
      >`
        SELECT * FROM public.jg_list_contract_signed_changes_v1(${versionId}::text, ${projectId}::text, ${contractId}::text)
      `;
      for (const row of listed ?? []) {
        collected.push({
          ...row,
          contractId,
          reviewedByUserId: null
        });
      }
    }
    return collected;
  }

  private async buildSnapshot(
    tx: OperatingTx,
    projectId: string,
    contract: ContractScopeRow,
    version: ContractVersionScopeRow,
    change: SignedChangeRecord,
    effectiveDate: Date
  ): Promise<OperatingSourceSnapshot | null> {
    if (
      contract.projectId !== projectId ||
      contract.voidedAt ||
      version.contractId !== contract.id ||
      !version.effectiveAt
    ) {
      return null;
    }

    const deltaYuan = normalizeDeltaYuan(change.amountDeltaYuan);
    if (deltaYuan === null || deltaYuan === "0.0000") {
      return null;
    }

    const reviewedAt = parseOptionalDate(change.reviewedAt);
    if (!reviewedAt) {
      return null;
    }

    const relationship = downstreamContractRelationship(version);
    if (relationship === "upward") {
      return null;
    }
    if (relationship === "unclassified") {
      throw new BadRequestException(
        "生效合同缺少签约主体快照，请先核对，不能默认为表内"
      );
    }

    const confirmedByUserId = await this.resolveConfirmedByUserId(
      tx,
      version.id,
      change
    );
    if (!confirmedByUserId) {
      throw new BadRequestException("已复核补充协议缺少复核人信息");
    }

    const [affiliate, counterparty] = await Promise.all([
      readAffiliateSnapshot(tx, {
        projectId,
        occurredAt: reviewedAt,
        assignmentId: version.affiliateAssignmentId,
        businessPartyVersionId: version.affiliateBusinessPartyVersionId
      }),
      readPartyB(tx, version.id)
    ]);

    const counterpartySubjectId =
      counterparty?.businessPartyVersionId ??
      (counterparty?.id
        ? `contract_party_snapshot:${counterparty.id}`
        : stableNamedSubjectId("downstream_counterparty", contract.counterparty));

    const contractCode =
      contract.code ?? contract.temporaryCode ?? contract.name;

    return {
      projectId,
      sourceType: this.sourceType,
      sourceBusinessId: change.id,
      sourceBusinessCode: `${contractCode}/补充协议#${change.sequenceNo}`,
      sourceVersion: change.sequenceNo,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        contractId: contract.id,
        contractVersionId: version.id,
        signedChangeId: change.id,
        sequenceNo: change.sequenceNo,
        contractRelationship: relationship,
        signingSubjectType: version.signingSubjectType,
        companyEntityVersionId: version.companyEntityVersionId,
        companyEntityIdSnapshot: version.companyEntityIdSnapshot,
        companyEntityNameSnapshot: version.companyEntityNameSnapshot,
        counterpartyName: contract.counterparty,
        counterpartySubjectId,
        numericProtocolVersion: 2,
        amountDeltaYuan: deltaYuan,
        precedingAmountYuan: normalizeNullableYuan(change.precedingAmountYuan),
        effectiveAmountYuan: normalizeNullableYuan(change.effectiveAmountYuan),
        summary: change.summary,
        occurredAt: reviewedAt.toISOString(),
        confirmedAt: reviewedAt.toISOString(),
        confirmedByUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async resolveConfirmedByUserId(
    tx: OperatingTx,
    contractVersionId: string,
    change: SignedChangeRecord
  ): Promise<string | null> {
    if (change.reviewedByUserId?.trim()) {
      return change.reviewedByUserId.trim();
    }
    const formalFileClient = (
      tx as unknown as {
        contractFormalFile?: {
          findUnique?: (args: {
            where: { id: string };
            select: { confirmedByUserId: true };
          }) => Promise<{ confirmedByUserId: string | null } | null>;
          findFirst?: (args: {
            where: {
              contractVersionId: string;
              purpose: string;
              fileId: string;
            };
            select: { confirmedByUserId: true };
          }) => Promise<{ confirmedByUserId: string | null } | null>;
        };
      }
    ).contractFormalFile;

    if (change.appendixFormalFileId && typeof formalFileClient?.findUnique === "function") {
      const appendix = await formalFileClient.findUnique({
        where: { id: change.appendixFormalFileId },
        select: { confirmedByUserId: true }
      });
      if (appendix?.confirmedByUserId?.trim()) {
        return appendix.confirmedByUserId.trim();
      }
    }
    if (change.appendixFileId && typeof formalFileClient?.findFirst === "function") {
      const appendix = await formalFileClient.findFirst({
        where: {
          contractVersionId,
          purpose: "signed_change_appendix",
          fileId: change.appendixFileId
        },
        select: { confirmedByUserId: true }
      });
      if (appendix?.confirmedByUserId?.trim()) {
        return appendix.confirmedByUserId.trim();
      }
    }
    return null;
  }
}

function signedChangeModel(tx: OperatingTx) {
  return (
    tx as unknown as {
      contractSignedChange?: {
        findMany?: (args: {
          where: {
            contractId: { in: string[] };
            status: "approved";
            reviewedAt: { not: null; lte?: Date };
          };
          orderBy: Array<{ reviewedAt: "asc" } | { sequenceNo: "asc" }>;
          select: {
            id: true;
            contractId: true;
            baseVersionId: true;
            appendixFormalFileId: true;
            sequenceNo: true;
            status: true;
            summary: true;
            amountDeltaYuan: true;
            precedingAmountYuan: true;
            effectiveAmountYuan: true;
            reviewedByUserId: true;
            reviewedAt: true;
          };
        }) => Promise<SignedChangeRecord[]>;
        findUnique?: (args: {
          where: { id: string };
          select: {
            id: true;
            contractId: true;
            baseVersionId: true;
            appendixFormalFileId: true;
            sequenceNo: true;
            status: true;
            summary: true;
            amountDeltaYuan: true;
            precedingAmountYuan: true;
            effectiveAmountYuan: true;
            reviewedByUserId: true;
            reviewedAt: true;
          };
        }) => Promise<SignedChangeRecord | null>;
      };
    }
  ).contractSignedChange;
}

async function readPartyB(tx: OperatingTx, contractVersionId: string) {
  const client = (
    tx as unknown as {
      contractPartySnapshot?: {
        findFirst?: (args: {
          where: { contractVersionId: string; roleKey: "party_b" };
          orderBy: { displayOrder: "asc" };
          select: { id: true; businessPartyVersionId: true };
        }) => Promise<{ id: string; businessPartyVersionId: string | null } | null>;
      };
    }
  ).contractPartySnapshot;
  if (typeof client?.findFirst !== "function") return null;
  return client.findFirst({
    where: { contractVersionId, roleKey: "party_b" },
    orderBy: { displayOrder: "asc" },
    select: { id: true, businessPartyVersionId: true }
  });
}

function normalizeDeltaYuan(value: Prisma.Decimal | string | number): string | null {
  try {
    return normalizeBusinessAmount(value.toString(), { allowNegative: true });
  } catch {
    return null;
  }
}

function normalizeNullableYuan(
  value: Prisma.Decimal | string | number | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  try {
    return normalizeBusinessAmount(value.toString(), { allowNegative: true });
  } catch {
    return null;
  }
}

function parseOptionalDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isPermissionDeniedError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.meta?.code === "42501") return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("42501") || message.includes("permission denied");
}
