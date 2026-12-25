import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { isBridgedChangeSupplementCarrier } from "./contract-supplement-convergence";

export const DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE =
  "对上合同为施工企业向我方拨款合同，不支持下游付款或资金计划业务";

export interface UpwardContractVersionInput {
  signingSubjectType?: string | null;
  draftData?: unknown;
}

export interface DownstreamContractSubjectInput {
  contract?: { contractTypeKey?: string | null } | null;
  version?: {
    signingSubjectType?: string | null;
    draftData?: unknown;
    status?: string | null;
    changeType?: string | null;
    templateSnapshot?: unknown;
  } | null;
  takeoverRootDraftData?: unknown;
}

export type DownstreamPaymentSubject = "our_company" | "affiliate";

export interface TakeoverRootDraftPrismaClient {
  contractTakeover?: {
    findMany?: (args: {
      where: { contractId: { in: string[] } };
      select: { contractId: true; contractVersionId: true };
    }) => Promise<Array<{ contractId: string; contractVersionId: string }>>;
  };
  contractVersion?: {
    findMany?: (args: {
      where: { id: { in: string[] } };
      select: { id: true; draftData: true };
    }) => Promise<Array<{ id: string; draftData: unknown }>>;
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function isBridgedCarrier(input: DownstreamContractSubjectInput): boolean {
  if (!input.contract || !input.version) {
    return false;
  }
  return isBridgedChangeSupplementCarrier(input.contract, {
    draftData: input.version.draftData,
    status: input.version.status
  });
}

/**
 * 判定单份合同 `draftData` 是否带有对上合同标记（涵盖 `#682 Option A` 历史接管、
 * 极简表单 `simpleForm.contractRelationship`、基础信息 `contractBasics.relationship`
 * 以及直接签约 `directSigningInput.relationship`）。
 */
export function isUpwardDraftData(draftData: unknown): boolean {
  if (isHistoricalUpwardDraft((draftData ?? null) as Prisma.JsonValue)) {
    return true;
  }
  const draft = asRecord(draftData);
  if (!draft) {
    return false;
  }
  if (draft.relationship === "upward") {
    return true;
  }
  const simpleForm = asRecord(draft.simpleForm);
  if (simpleForm?.contractRelationship === "upward") {
    return true;
  }
  const contractBasics = asRecord(draft.contractBasics);
  if (contractBasics?.relationship === "upward") {
    return true;
  }
  const directSigningInput = asRecord(draft.directSigningInput);
  if (directSigningInput?.relationship === "upward") {
    return true;
  }
  return false;
}

/**
 * 后端唯一权威的「对上合同」版本判定入口：
 * - 兼容 V2 原生 `signingSubjectType === "upward"`
 * - 兼容 `#682 Option A` 历史接管对上（`signingSubjectType === "our_company"` + `draftData` 对上标记）
 * - 兼容历史接管对上合同发起正式变更 `v2` 后通过接管根版本 `takeoverRootDraftData` 回溯识别
 */
export function isUpwardContractVersion(
  input: UpwardContractVersionInput | null | undefined,
  takeoverRootDraftData?: unknown
): boolean {
  if (input?.signingSubjectType === "upward") {
    return true;
  }
  if (isUpwardDraftData(input?.draftData)) {
    return true;
  }
  if (isUpwardDraftData(takeoverRootDraftData)) {
    return true;
  }
  return false;
}

/**
 * 仅当版本为真实「下游表内（我方签约）」合同时返回 `true`：
 * 要求 `signingSubjectType === "our_company"`，且不是对上合同、也不是已归并的变更补充协议载体。
 */
export function isEffectiveInsideDownstreamContract(
  input: DownstreamContractSubjectInput
): boolean {
  if (!input.version || input.version.signingSubjectType !== "our_company") {
    return false;
  }
  if (isUpwardContractVersion(input.version, input.takeoverRootDraftData)) {
    return false;
  }
  if (isBridgedCarrier(input)) {
    return false;
  }
  return true;
}

/**
 * 仅当版本为真实「下游表外（施工企业签约）」合同时返回 `true`：
 * 要求 `signingSubjectType === "affiliate"`，且不是对上合同、也不是已归并的变更补充协议载体。
 */
export function isEffectiveAffiliateDownstreamContract(
  input: DownstreamContractSubjectInput
): boolean {
  if (!input.version || input.version.signingSubjectType !== "affiliate") {
    return false;
  }
  if (isUpwardContractVersion(input.version, input.takeoverRootDraftData)) {
    return false;
  }
  if (isBridgedCarrier(input)) {
    return false;
  }
  return true;
}

/**
 * 解析下游付款/资金计划可用的签约主体：
 * - 对上合同、已归并变更补充协议载体、未确认主体（如 `draft_unconfirmed`）均返回 `null`
 * - 否则返回 `"our_company"` 或 `"affiliate"`
 */
export function resolveDownstreamPaymentSubject(
  input: DownstreamContractSubjectInput
): DownstreamPaymentSubject | null {
  if (isEffectiveInsideDownstreamContract(input)) {
    return "our_company";
  }
  if (isEffectiveAffiliateDownstreamContract(input)) {
    return "affiliate";
  }
  return null;
}

/**
 * 若目标版本为对上合同，则抛出 `BadRequestException` 拦截下游付款/资金计划等业务写入。
 */
export function assertContractNotUpward(
  input: UpwardContractVersionInput | null | undefined,
  takeoverRootDraftData?: unknown,
  message = DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE
): void {
  if (isUpwardContractVersion(input, takeoverRootDraftData)) {
    throw new BadRequestException(message);
  }
}

/**
 * 批量读取一批合同关联的 `ContractTakeover` 根版本 `draftData`，用于列表与批量校验回溯
 * 历史接管合同在发起正式变更 `v2` 后的原始对上身份。
 *
 * 注意：`ContractTakeover` 在 Prisma Schema 中仅通过标量 `contractVersionId` 关联根版本，
 * 因此采用「先查 `contractTakeover`，仅命中接管合同时再一次批量查 `contractVersion`」的两步批量查询，
 * 空数组零查询，非接管合同仅 1 次轻量索引查询，避免 N+1。
 */
export async function loadTakeoverRootDraftDataByContractIds(
  client: TakeoverRootDraftPrismaClient,
  contractIds: readonly string[]
): Promise<Map<string, unknown>> {
  const result = new Map<string, unknown>();
  const uniqueIds = Array.from(
    new Set(
      contractIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0
      )
    )
  );
  if (uniqueIds.length === 0) {
    return result;
  }
  if (
    typeof client.contractTakeover?.findMany !== "function" ||
    typeof client.contractVersion?.findMany !== "function"
  ) {
    return result;
  }

  const takeovers = await client.contractTakeover.findMany({
    where: { contractId: { in: uniqueIds } },
    select: { contractId: true, contractVersionId: true }
  });
  if (takeovers.length === 0) {
    return result;
  }

  const versionIds = Array.from(
    new Set(
      takeovers
        .map((row) => row.contractVersionId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );
  if (versionIds.length === 0) {
    return result;
  }

  const rootVersions = await client.contractVersion.findMany({
    where: { id: { in: versionIds } },
    select: { id: true, draftData: true }
  });
  const draftDataByVersionId = new Map<string, unknown>(
    rootVersions.map((version) => [version.id, version.draftData])
  );

  for (const takeover of takeovers) {
    if (!draftDataByVersionId.has(takeover.contractVersionId)) {
      continue;
    }
    const draftData = draftDataByVersionId.get(takeover.contractVersionId);
    if (!result.has(takeover.contractId) || isUpwardDraftData(draftData)) {
      result.set(takeover.contractId, draftData);
    }
  }
  return result;
}

/**
 * 读取单份合同关联的 `ContractTakeover` 根版本 `draftData`。
 */
export async function loadTakeoverRootDraftDataForContract(
  client: TakeoverRootDraftPrismaClient,
  contractId: string
): Promise<unknown> {
  if (typeof contractId !== "string" || contractId.trim().length === 0) {
    return undefined;
  }
  const map = await loadTakeoverRootDraftDataByContractIds(client, [contractId]);
  return map.get(contractId);
}
