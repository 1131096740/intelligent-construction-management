import {
  isBridgedChangeSupplementCarrier,
  isPendingChangeSupplementConvergence
} from "./contract-supplement-convergence";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { readGeneratedArchiveWriteInstallation } from "./contract-generated-archive-write-authority";
import { assertNotDirectPendingVersion } from "./contract-direct-pending-policy";
import { requiresGeneratedArchiveOriginals } from "./contract-generated-archive-original-read";
import { readGeneratedArchiveOperatingPolicy } from "./contract-generated-archive-operating-policy";
import { GENERATED_UPWARD_OPERATING_ACTIVATION, assertGeneratedUpwardHasNoOperatingFact, generatedOperatingUnavailable,
  requireGeneratedUpwardActivation, type GeneratedUpwardOperatingActivation } from "./contract-generated-upward-operating";
import { assertEconomicContractReady, lockEconomicProject } from "../contract-ledger/contract-economic-coverage";
import { OperatingSourceReplayService, missingOperatingSourceReplayService, type OperatingSourceAppendPort } from "../operating-ledger/operating-source-replay.service";
import { ConflictException, Injectable, Inject, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { loadSettlementLineOccupancy } from "../settlement/settlement-line-occupancy";

type ContractVersion = {
  id: string;
  contractId: string;
  status: string;
  changeType: string;
  baseVersionId: string | null;
};

type BillRow = {
  id: string;
  lineageId: string | null;
  unit: string;
  quantity: Prisma.Decimal | null;
  remainderDisposition: string | null;
};

type TargetAllocation = {
  sourceId: string;
  quantity: Prisma.Decimal | null;
  amountCents: bigint;
  transitionId?: string;
  sourceSnapshotToken?: string | null;
};

type PendingTransitionUpdate = {
  id: string;
  quantity: Prisma.Decimal | null;
  amountCents: bigint;
};

type SettlementLine = {
  contractBillRowId: string | null;
  quantity: Prisma.Decimal | null;
  amountCents: bigint;
  settlementId: string;
};

type Transition = {
  id: string;
  sourceContractBillRowId: string;
  targetContractBillRowId: string;
  relationType: string;
  status: string;
  sourceSettledQuantityAllocated: Prisma.Decimal | null;
  targetOpeningQuantity: Prisma.Decimal | null;
  settledAmountAllocatedCents: bigint | null;
  quantityConversionBasis?: string | null;
};

type ActivationStore = {
  contractSettlementProcess?: {
    findMany(args: { where: { contractId: string; contractVersionId: string; status: "open" } }): Promise<Array<{
      id: string;
      sequenceNo: number;
      settlementDraftId: string | null;
      settlementId: string | null;
    }>>;
    updateMany(args: {
      where: { id: string; status: "open"; settlementId: null };
      data: {
        status: "invalidated";
        endedAt: Date;
        endedByUserId: string;
        endedReason: string;
        invalidatedByContractVersionId: string;
      };
    }): Promise<{ count: number }>;
  };
  settlementDraft?: {
    findMany(args: { where: { id: { in: string[] } }; select: { id: true; code: true; status: true; submittedSettlementId: true; submittedAt: true } }): Promise<Array<{
      id: string;
      code: string;
      status: string;
      submittedSettlementId: string | null;
      submittedAt: Date | null;
    }>>;
    updateMany(args: { where: { id: { in: string[] }; status: "draft" }; data: { status: "invalidated" } }): Promise<{ count: number }>;
  };
  contractBill?: {
    findMany(args: { where: { contractVersionId: string }; select: { id: true } }): Promise<Array<{ id: string }>>;
  };
  contractBillRow?: {
    findMany(args: {
      where: { contractBillId: { in: string[] } };
      select: {
        id: true;
        lineageId: true;
        unit: true;
        quantity: true;
        remainderDisposition: true;
      };
    }): Promise<BillRow[]>;
  };
  settlement?: {
    findMany(args: { where: { contractId: string; status: { in: string[] } }; select: { id: true } }): Promise<Array<{ id: string }>>;
  };
  settlementLine?: {
    findMany(args: { where: { settlementId: { in: string[] }; contractBillRowId: { in: string[] } }; select: { contractBillRowId: true; quantity: true; amountCents: true; settlementId: true } }): Promise<SettlementLine[]>;
  };
  contractBillRowTransition?: {
    findMany(args: { where: { fromContractVersionId: string; toContractVersionId: string; sourceContractBillRowId: { in: string[] }; status: "confirmed" } }): Promise<Transition[]>;
    update(args: {
      where: { id: string };
      data: {
        sourceSettledQuantityAllocated: Prisma.Decimal | null;
        targetOpeningQuantity: Prisma.Decimal | null;
        settledAmountAllocatedCents: bigint;
      };
    }): Promise<unknown>;
  };
  contractBillRowCarryForward?: {
    findMany?: (args: {
      where: { contractVersionId: string; contractBillRowId: { in: string[] } };
      select: {
        contractBillRowId: true;
        lineageId: true;
        priorSettledQuantity: true;
        priorSettledAmountCents: true;
        sourceSnapshotHash: true;
        updatedAt: true;
      };
    }) => Promise<Array<{
      contractBillRowId: string;
      lineageId: string;
      priorSettledQuantity: Prisma.Decimal | null;
      priorSettledAmountCents: bigint;
      sourceSnapshotHash: string;
      updatedAt: Date;
    }>>;
    create(args: {
      data: {
        contractVersionId: string;
        contractBillRowId: string;
        lineageId: string;
        priorSettledQuantity: Prisma.Decimal | null;
        priorSettledAmountCents: bigint;
        sourceSnapshotHash: string;
      };
    }): Promise<unknown>;
  };
};

export interface ActivateContractVersionInput {
  contractVersionId: string;
  actorUserId: string;
  effectiveAt?: Date;
}

@Injectable()
export class ContractVersionActivationService {
  constructor(@Optional() @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort = missingOperatingSourceReplayService(),
    @Optional() @Inject(GENERATED_UPWARD_OPERATING_ACTIVATION)
    private readonly upwardOperating?: GeneratedUpwardOperatingActivation,
    @Optional() @Inject(OperatingLedgerService)
    private readonly operatingLedger?: OperatingLedgerService) {}

  async activate(tx: Prisma.TransactionClient, input: ActivateContractVersionInput) {
    const sourceVersion = await tx.contractVersion.findUnique({ where: { id: input.contractVersionId } });
    if (!sourceVersion) throw new ConflictException("合同版本不存在，请刷新后重试");
    assertNotDirectPendingVersion(sourceVersion);
    const version: ContractVersion = sourceVersion;
    if (version.status !== "pending_archive_confirm") {
      throw new ConflictException("当前合同版本尚不能确认归档，请先完成用印并上传已签署合同归档文件");
    }
    const sourceContract = await tx.contract.findUnique({ where: { id: version.contractId }, select: { projectId: true } });
    if (!sourceContract) throw new ConflictException("合同所属项目不存在");
    await lockEconomicProject(tx,sourceContract.projectId);
    await this.lockContract(tx, version.contractId);
    await assertEconomicContractReady(tx, sourceContract.projectId, `contract:${version.contractId}`, undefined, undefined, version.id);

    let predecessor: ContractVersion | null = null;
    if (version.changeType === "change" || version.changeType === "supplement") {
      predecessor = await this.lockAndAssertPredecessor(tx, version);
      await this.invalidateOrBlockOldProcesses(tx, predecessor, version, input.actorUserId);
      await this.generateCarryForward(tx, predecessor, version);
    } else {
      await this.generateCarryForward(tx, null, version);
    }

    if (predecessor) {
      const superseded = await tx.contractVersion.updateMany({
        where: { id: predecessor.id, status: "effective" },
        data: { status: "superseded" }
      });
      if (superseded.count !== 1) {
        throw new ConflictException("被替代合同版本状态已变化，请刷新后重试");
      }
      await tx.paymentTermsVersion.updateMany({
        where: { contractVersionId: predecessor.id, status: "effective" },
        data: { status: "superseded" }
      });
    }

    const effectiveAt = input.effectiveAt ?? new Date();
    const effectiveVersion = await tx.contractVersion.update({
      where: { id: version.id },
      data: {
        status: "effective",
        taxFactStatus: "confirmed",
        effectiveAt,
        ...(predecessor ? { supersedesVersionId: predecessor.id } : {})
      }
    });
    await tx.paymentTermsVersion.updateMany({
      where: { contractVersionId: version.id },
      data: { status: "effective" }
    });
    const contract = await tx.contract.findUnique({ where: { id: version.contractId }, select: { projectId: true, contractTypeKey: true } });
    if (contract && predecessor) {
      const project = await tx.project.findUnique({ where: { id: contract.projectId }, select: { operatingLedgerEffectiveDate: true } });
      if (project?.operatingLedgerEffectiveDate) {
        const previousCommitment = await tx.operatingFact.findFirst({ where: {
          projectId: contract.projectId, sourceType: "contract_version", sourceBusinessId: predecessor.id, entryKind: "original"
        }, select: { id: true } });
        if (!previousCommitment) throw new ConflictException("前版合同承诺尚未完成经营来源核对，不能只登记本次差额；请先核对该合同的历史承诺基线");
      }
    }
    if (
      contract &&
      !isPendingChangeSupplementConvergence(contract, effectiveVersion) &&
      !isBridgedChangeSupplementCarrier(contract, effectiveVersion)
    ) {
      await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(tx, {
        projectId: contract.projectId, sourceType: "contract_version", sourceBusinessId: version.id
      }, input.actorUserId);
    }
    return { effectiveVersion, supersededVersionId: predecessor?.id ?? null };
  }

  /** New archive authority only. Preserve unknown tax and free-form payment facts. */
  async activateArchivedV2(tx: Prisma.TransactionClient, versionId: string, actorUserId: string, effectiveAt: Date, archiveId: string) {
    const archive = await tx.contractArchiveFile.findUnique({ where: { id: archiveId } });
    const version = await tx.contractVersion.findUniqueOrThrow({ where: { id: versionId } });
    assertNotDirectPendingVersion(version);
    if (!archive || archive.archiveProtocolVersion !== 2 || archive.contractVersionId !== versionId || archive.uploadedByUserId !== actorUserId || !archive.authoritySha256 || version.numericProtocolVersion !== 2 || version.changeType !== "original" || version.supersedesVersionId || version.status !== "seal_approved_pending_archive") throw new ConflictException("新版合同缺少同一归档权威，不能生效");
    const generatedExternal = requiresGeneratedArchiveOriginals(version, archive);
    const externalContract = generatedExternal ? await tx.contract.findUniqueOrThrow({ where: { id: version.contractId } }) : null;
    const projectBefore = externalContract && await tx.project.findUniqueOrThrow({ where: { id: externalContract.projectId } });
    const ledgerDay = projectBefore?.operatingLedgerEffectiveDate?.toISOString().slice(0, 10);
    const outside = Boolean(externalContract && ledgerDay && version.signingSubjectType === "affiliate");
    if (outside && (!this.operatingLedger || (await readGeneratedArchiveWriteInstallation(tx))?.outsideWriteQualified !== true)) {
      throw generatedOperatingUnavailable();
    }
    const upward = externalContract && ledgerDay && !outside
      ? await requireGeneratedUpwardActivation(tx, externalContract, version, archive, ledgerDay, this.upwardOperating) : null;
    if (upward) await assertGeneratedUpwardHasNoOperatingFact(tx, version.id);

    const effective = await tx.contractVersion.update({ where: { id: versionId }, data: { status: "effective", effectiveAt, taxFactsFrozenAt: effectiveAt } });
    await tx.paymentTermsVersion.updateMany({ where: { contractVersionId: versionId }, data: { status: "effective" } });
    const contract = externalContract ?? await tx.contract.findUniqueOrThrow({ where: { id: version.contractId } });
    const currentProject = await tx.project.findUniqueOrThrow({ where: { id: contract.projectId } });
    const currentLedgerDay = currentProject.operatingLedgerEffectiveDate?.toISOString().slice(0, 10);
    if (generatedExternal && currentLedgerDay !== ledgerDay) throw generatedOperatingUnavailable();
    if (!currentLedgerDay) return;
    if (generatedExternal) {
      const policy = readGeneratedArchiveOperatingPolicy({ archive, contract, version: effective });
      if (outside) {
        if (!this.operatingLedger || policy?.mode !== "outside_downstream_commitment") throw generatedOperatingUnavailable();
        const appended = await this.operatingLedger.appendConfirmedSourceInTransaction(tx, policy.fact.input, actorUserId);
        if (!appended.created || appended.impactIds.length !== 1) throw generatedOperatingUnavailable();
        return;
      }
      if (!upward || policy?.mode !== "upward_internal_reference"
        || policy.reference.operatingLedgerEffectiveDateSnapshot !== currentLedgerDay) throw generatedOperatingUnavailable();
      await assertGeneratedUpwardHasNoOperatingFact(tx, version.id);
      return;
    }
    if (
      isPendingChangeSupplementConvergence(contract, effective) ||
      isBridgedChangeSupplementCarrier(contract, effective)
    ) {
      return;
    }
    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(tx, {
      projectId: contract.projectId, sourceType: "contract_version", sourceBusinessId: versionId
    }, actorUserId);
  }

  private async lockContract(tx: Prisma.TransactionClient, contractId: string) {
    if (typeof (tx as { $queryRaw?: unknown }).$queryRaw !== "function") return;
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "Contract" WHERE "id" = ${contractId} FOR UPDATE
    `);
  }

  private async lockAndAssertPredecessor(tx: Prisma.TransactionClient, version: ContractVersion) {
    if (!version.baseVersionId) {
      throw new ConflictException("合同变更缺少直接来源版本，不能确认归档");
    }
    if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "ContractVersion" WHERE "id" = ${version.baseVersionId} FOR UPDATE
      `);
    }
    const predecessor = await tx.contractVersion.findUnique({ where: { id: version.baseVersionId } }) as ContractVersion | null;
    if (!predecessor || predecessor.contractId !== version.contractId || predecessor.status !== "effective") {
      throw new ConflictException("被替代合同版本已不是当前生效版本，请刷新后重试");
    }
    const latest = await tx.contractVersion.findFirst({
      where: { contractId: version.contractId, status: "effective" },
      orderBy: { versionNo: "desc" },
      select: { id: true }
    });
    if (latest?.id !== predecessor.id) {
      throw new ConflictException("只能让当前最新生效版本的直接变更版本生效");
    }
    return predecessor;
  }

  private async invalidateOrBlockOldProcesses(
    tx: Prisma.TransactionClient,
    predecessor: ContractVersion,
    version: ContractVersion,
    actorUserId: string
  ) {
    const store = tx as unknown as ActivationStore;
    if (!store.contractSettlementProcess || !store.settlementDraft) return;
    const processes = await store.contractSettlementProcess.findMany({
      where: { contractId: version.contractId, contractVersionId: predecessor.id, status: "open" }
    });
    if (!processes.length) return;
    const draftIds = processes.flatMap((process) => process.settlementDraftId ? [process.settlementDraftId] : []);
    const drafts = await store.settlementDraft.findMany({
      where: { id: { in: draftIds } },
      select: { id: true, code: true, status: true, submittedSettlementId: true, submittedAt: true }
    });
    const draftById = new Map(drafts.map((draft) => [draft.id, draft]));
    const blocking = processes.find((process) => {
      const draft = process.settlementDraftId ? draftById.get(process.settlementDraftId) : null;
      return Boolean(
        process.settlementId ||
        !draft ||
        draft.status !== "draft" ||
        draft.submittedSettlementId ||
        draft.submittedAt
      );
    });
    if (blocking) {
      const draft = blocking.settlementDraftId ? draftById.get(blocking.settlementDraftId) : null;
      const settlementCode = draft?.code ?? `第${blocking.sequenceNo}期结算`;
      throw new ConflictException({
        code: "CONTRACT_VERSION_BLOCKED_BY_ACTIVE_SETTLEMENT",
        message: `旧版结算 ${settlementCode} 已提交或正在办理；请先使其生效或正式作废后，再确认新合同版本。`
      });
    }
    const reason = `CSW-VER-003：合同版本 ${version.id} 生效前使旧版未提交结算草稿失效`;
    for (const process of processes) {
      const ended = await store.contractSettlementProcess.updateMany({
        where: { id: process.id, status: "open", settlementId: null },
        data: {
          status: "invalidated",
          endedAt: new Date(),
          endedByUserId: actorUserId,
          endedReason: reason,
          invalidatedByContractVersionId: version.id
        }
      });
      if (ended.count !== 1) {
        throw new ConflictException("旧版结算过程已变化，请刷新后重试");
      }
    }
    const invalidated = await store.settlementDraft.updateMany({
      where: { id: { in: draftIds }, status: "draft" },
      data: { status: "invalidated" }
    });
    if (invalidated.count !== draftIds.length) {
      throw new ConflictException("旧版结算草稿已变化，请刷新后重试");
    }
  }

  private async generateCarryForward(
    tx: Prisma.TransactionClient,
    predecessor: ContractVersion | null,
    version: ContractVersion
  ) {
    const store = tx as unknown as ActivationStore;
    if (!store.contractBill || !store.contractBillRow || !store.contractBillRowCarryForward) return;
    const targetRows = await this.rowsForVersion(store, version.id);
    if (targetRows.some((row) => !row.lineageId)) {
      throw this.unresolvedLineage("新合同版本存在未确认来源身份的清单行");
    }

    const targetAllocations = new Map<string, TargetAllocation[]>();
    const pendingTransitionUpdates: PendingTransitionUpdate[] = [];
    if (predecessor) {
      const sourceRows = await this.rowsForVersion(store, predecessor.id);
      await this.allocateHistoricalSettlement(
        store,
        predecessor,
        version,
        sourceRows,
        targetRows,
        targetAllocations,
        pendingTransitionUpdates
      );
    }

    const targetCarryFacts = targetRows.map((target) => {
      const allocations = (targetAllocations.get(target.id) ?? []).sort((left, right) => left.sourceId.localeCompare(right.sourceId));
      const priorSettledQuantity = this.sumQuantity(allocations.map((allocation) => allocation.quantity));
      const priorSettledAmountCents = allocations.reduce((total, allocation) => total + allocation.amountCents, 0n);
      if (target.remainderDisposition === "cancelled" && (
        target.quantity === null ||
        priorSettledQuantity === null ||
        priorSettledQuantity.isNegative() ||
        !target.quantity.equals(priorSettledQuantity)
      )) {
        throw new ConflictException({
          code: "SETTLEMENT_SOURCE_OCCUPANCY_CHANGED",
          message: "已取消未实施余量的历史累计数量已变化；请重新建立合同变更版本并再次处置后再确认生效。"
        });
      }
      return { target, allocations, priorSettledQuantity, priorSettledAmountCents };
    });

    for (const pending of pendingTransitionUpdates) {
      await store.contractBillRowTransition!.update({
        where: { id: pending.id },
        data: {
          sourceSettledQuantityAllocated: pending.quantity,
          targetOpeningQuantity: pending.quantity,
          settledAmountAllocatedCents: pending.amountCents
        }
      });
    }

    for (const {
      target,
      allocations,
      priorSettledQuantity,
      priorSettledAmountCents
    } of targetCarryFacts) {
      await store.contractBillRowCarryForward.create({
        data: {
          contractVersionId: version.id,
          contractBillRowId: target.id,
          lineageId: target.lineageId!,
          priorSettledQuantity,
          priorSettledAmountCents,
          sourceSnapshotHash: this.snapshotHash({
            contractVersionId: version.id,
            contractBillRowId: target.id,
            lineageId: target.lineageId,
            allocations: allocations.map((allocation) => ({
              sourceId: allocation.sourceId,
              quantity: allocation.quantity?.toString() ?? null,
              amountCents: allocation.amountCents.toString(),
              sourceSnapshotToken: allocation.sourceSnapshotToken ?? null
            }))
          })
        }
      });
    }
  }

  private async allocateHistoricalSettlement(
    store: ActivationStore,
    predecessor: ContractVersion,
    version: ContractVersion,
    sourceRows: BillRow[],
    targetRows: BillRow[],
    targetAllocations: Map<string, TargetAllocation[]>,
    pendingTransitionUpdates: PendingTransitionUpdate[]
  ) {
    if (!store.settlement || !store.settlementLine || !store.contractBillRowTransition) return;
    if (!sourceRows.length) return;
    const occupancy = await loadSettlementLineOccupancy(
      {
        settlement: store.settlement,
        settlementLine: store.settlementLine,
        ...(store.contractBillRowCarryForward?.findMany
          ? { contractBillRowCarryForward: store.contractBillRowCarryForward }
          : {})
      },
      predecessor.id,
      sourceRows,
      { mode: "irreversible_history" }
    );
    if ([...occupancy.values()].some((facts) => facts.hasReversibleOccupancy)) {
      throw new ConflictException({
        code: "CONTRACT_VERSION_BLOCKED_BY_ACTIVE_SETTLEMENT",
        message: "旧版存在尚未生效的在途结算；请先使其生效、退回或正式作废后再确认新合同版本。"
      });
    }
    const occupiedSourceIds = sourceRows
      .filter((row) => {
        const facts = occupancy.get(row.id);
        return Boolean(facts && (
          !facts.quantityComplete ||
          !facts.quantity.isZero() ||
          facts.amountCents !== 0n ||
          facts.count > (row.lineageId ? 1 : 0)
        ));
      })
      .map((row) => row.id);
    if (!occupiedSourceIds.length) return;
    const sourceById = new Map(sourceRows.map((row) => [row.id, row]));
    if (occupiedSourceIds.some((id) => !sourceById.get(id)?.lineageId)) {
      throw this.unresolvedLineage("历史结算占用的旧版清单行尚未确认来源身份");
    }
    const transitions = await store.contractBillRowTransition.findMany({
      where: {
        fromContractVersionId: predecessor.id,
        toContractVersionId: version.id,
        sourceContractBillRowId: { in: occupiedSourceIds },
        status: "confirmed"
      }
    });
    const targetById = new Map(targetRows.map((row) => [row.id, row]));
    for (const sourceId of occupiedSourceIds) {
      const source = sourceById.get(sourceId)!;
      const matching = transitions.filter((transition) =>
        transition.sourceContractBillRowId === sourceId &&
        targetById.has(transition.targetContractBillRowId)
      );
      if (!matching.length) {
        throw this.unresolvedLineage("历史结算占用的清单行缺少已确认的跨版本映射");
      }
      const sourceOccupancy = occupancy.get(sourceId)!;
      const quantity = sourceOccupancy.quantityComplete
        ? sourceOccupancy.quantity
        : null;
      const amountCents = sourceOccupancy.amountCents;
      const autoOneToOne = matching.length === 1 &&
        matching[0].relationType === "one_to_one" &&
        targetById.get(matching[0].targetContractBillRowId)?.lineageId === source.lineageId &&
        targetById.get(matching[0].targetContractBillRowId)?.unit === source.unit &&
        matching[0].sourceSettledQuantityAllocated === null &&
        matching[0].targetOpeningQuantity === null &&
        matching[0].settledAmountAllocatedCents === null;

      if (autoOneToOne) {
        const transition = matching[0];
        pendingTransitionUpdates.push({
          id: transition.id,
          quantity,
          amountCents
        });
        this.appendTargetAllocation(targetAllocations, transition.targetContractBillRowId, {
          sourceId,
          quantity,
          amountCents,
          transitionId: transition.id,
          sourceSnapshotToken: sourceOccupancy.sourceSnapshotToken
        });
        continue;
      }

      this.assertManualAllocationConserved({
        source,
        sourceQuantity: quantity,
        sourceAmountCents: amountCents,
        transitions: matching,
        targetById
      });
      for (const transition of matching) {
        this.appendTargetAllocation(targetAllocations, transition.targetContractBillRowId, {
          sourceId,
          quantity: transition.targetOpeningQuantity,
          amountCents: transition.settledAmountAllocatedCents!,
          transitionId: transition.id,
          sourceSnapshotToken: sourceOccupancy.sourceSnapshotToken
        });
      }
    }
  }

  private appendTargetAllocation(
    targetAllocations: Map<string, TargetAllocation[]>,
    targetId: string,
    allocation: TargetAllocation
  ) {
    const allocations = targetAllocations.get(targetId) ?? [];
    allocations.push(allocation);
    targetAllocations.set(targetId, allocations);
  }

  private assertManualAllocationConserved(input: {
    source: BillRow;
    sourceQuantity: Prisma.Decimal | null;
    sourceAmountCents: bigint;
    transitions: Transition[];
    targetById: Map<string, BillRow>;
  }) {
    const allowedRelationTypes = new Set(["one_to_one", "split", "merge"]);
    if (input.transitions.some((transition) => !allowedRelationTypes.has(transition.relationType))) {
      throw this.unresolvedLineage("已确认跨版本映射关系类型无效");
    }
    if (input.transitions.some((transition) =>
      transition.sourceSettledQuantityAllocated === null ||
      transition.targetOpeningQuantity === null ||
      transition.settledAmountAllocatedCents === null
    )) {
      throw this.unresolvedLineage("人工跨版本映射缺少已确认的数量或金额分配");
    }
    const sourceQuantityAllocated = this.sumQuantity(input.transitions.map(
      (transition) => transition.sourceSettledQuantityAllocated
    ));
    if (!this.quantitiesEqual(sourceQuantityAllocated, input.sourceQuantity)) {
      throw this.unresolvedLineage("同一来源清单行的历史数量分配不守恒");
    }
    const amountAllocated = input.transitions.reduce(
      (total, transition) => total + transition.settledAmountAllocatedCents!,
      0n
    );
    if (amountAllocated !== input.sourceAmountCents) {
      throw this.unresolvedLineage("同一来源清单行的历史金额分配不守恒");
    }
    if (input.transitions.some((transition) => {
      const target = input.targetById.get(transition.targetContractBillRowId)!;
      return target.unit !== input.source.unit && !transition.quantityConversionBasis?.trim();
    })) {
      throw this.unresolvedLineage("单位变化的跨版本映射缺少换算依据");
    }
  }

  private quantitiesEqual(left: Prisma.Decimal | null, right: Prisma.Decimal | null) {
    if (left === null || right === null) return left === right;
    return left.equals(right);
  }

  private async rowsForVersion(store: ActivationStore, contractVersionId: string) {
    const bills = await store.contractBill!.findMany({
      where: { contractVersionId },
      select: { id: true }
    });
    if (!bills.length) return [];
    return store.contractBillRow!.findMany({
      where: { contractBillId: { in: bills.map((bill) => bill.id) } },
      select: {
        id: true,
        lineageId: true,
        unit: true,
        quantity: true,
        remainderDisposition: true
      }
    });
  }

  private sumQuantity(values: Array<Prisma.Decimal | null>) {
    if (values.some((value) => value === null)) return null;
    return (values as Prisma.Decimal[]).reduce(
      (total, value) => total.plus(value),
      new Prisma.Decimal(0)
    );
  }

  private snapshotHash(value: unknown) {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
  }

  private unresolvedLineage(message: string) {
    return new ConflictException({
      code: "SETTLEMENT_SOURCE_LINEAGE_UNRESOLVED",
      message: `${message}；请由合同部确认映射后再使新版本生效。`
    });
  }
}
