import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { Prisma, type Contract, type ContractVersion } from "@prisma/client";
import {
  isContractSettlementMode,
  isDirectPaymentContract,
  type ContractEffectiveTypeCorrectionContextReadModel,
  type ContractSettlementMode,
  type CorrectableEffectiveContractTypeKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { SIMPLE_FORM_KEY } from "../contract-html-document/contract-simple-workbench.types";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { hasDirectSigningInput } from "./contract-direct-pending-source";
import { isUpwardDraftData } from "./contract-subject-guard";
import {
  CORRECTABLE_TARGET_CONTRACT_TYPE_KEYS,
  type CorrectContractTypeDto
} from "./dto/correct-contract-type.dto";

type Tx = Prisma.TransactionClient;

const CORRECTABLE_CURRENT_CONTRACT_TYPE_KEYS = new Set<string>([
  "other",
  "generic_contract",
  "general_settlement",
  "general_direct_payment"
]);

const REASON_MIN_LENGTH = 2;
const REASON_MAX_LENGTH = 500;

export interface EffectiveContractTypeCorrectionResult {
  contractId: string;
  contractVersionId: string;
  previousContractTypeKey: string;
  contractTypeKey: CorrectableEffectiveContractTypeKey;
  previousSettlementMode: ContractSettlementMode | null;
  settlementMode: ContractSettlementMode;
  settlementModeSource: "contract_director";
  settlementModeConfirmedByUserId: string;
  settlementModeConfirmedAt: string;
  reason: string;
}

export interface EvaluateEffectiveTypeCorrectionInput {
  actorUserId?: string;
  actorGlobalRoleKeys?: readonly string[];
  contract: Pick<
    Contract,
    | "id"
    | "projectId"
    | "source"
    | "contractTypeKey"
    | "voidedAt"
    | "settlementClosedAt"
    | "finalSettlementId"
  >;
  version: Pick<
    ContractVersion,
    | "id"
    | "contractId"
    | "versionNo"
    | "changeType"
    | "status"
    | "effectiveAt"
    | "numericProtocolVersion"
    | "signingSubjectType"
    | "settlementMode"
    | "draftData"
  >;
  projectIsActive?: boolean | null;
}

type ReadonlyCorrectionClient = Partial<
  Pick<
    Tx,
    | "user"
    | "position"
    | "userPosition"
    | "project"
    | "contractVersion"
    | "settlement"
    | "settlementDraft"
    | "signedContractSettlement"
    | "paymentRequest"
    | "paymentPlanItem"
    | "contractSignedChange"
    | "contractWorkCompletion"
    | "contractTakeover"
    | "contractEconomicReview"
    | "temporaryContractAdvanceContractConversion"
    | "contractProxyExecution"
    | "projectProxyPayment"
    | "paymentTermsVersion"
    | "paymentTermsStage"
  >
>;

function targetSettlementModeForType(
  targetContractTypeKey: CorrectableEffectiveContractTypeKey
): ContractSettlementMode {
  return targetContractTypeKey === "general_direct_payment"
    ? "direct_payment"
    : "settlement_required";
}

function resolveEffectiveDirectPaymentState(
  contractTypeKey: string | null | undefined,
  settlementMode: string | null | undefined
): boolean {
  return (
    isDirectPaymentContract(contractTypeKey, settlementMode) ||
    (contractTypeKey === "generic_contract" &&
      settlementMode !== "settlement_required")
  );
}

function isStructurallyApplicableContract(
  contract: Pick<Contract, "source" | "contractTypeKey" | "voidedAt">,
  version: Pick<
    ContractVersion,
    | "versionNo"
    | "changeType"
    | "status"
    | "effectiveAt"
    | "numericProtocolVersion"
    | "signingSubjectType"
    | "draftData"
  >
): boolean {
  return (
    contract.voidedAt === null &&
    contract.source === "system" &&
    version.status === "effective" &&
    version.effectiveAt !== null &&
    version.versionNo === 1 &&
    version.changeType === "original" &&
    version.numericProtocolVersion === 2 &&
    version.signingSubjectType === "our_company" &&
    !isHistoricalUpwardDraft(version.draftData) &&
    !isUpwardDraftData(version.draftData) &&
    !hasDirectSigningInput(version.draftData) &&
    typeof contract.contractTypeKey === "string" &&
    CORRECTABLE_CURRENT_CONTRACT_TYPE_KEYS.has(contract.contractTypeKey)
  );
}

async function isActiveGlobalContractDirector(
  client: Pick<ReadonlyCorrectionClient, "user" | "position" | "userPosition">,
  actorUserId: string
): Promise<boolean> {
  if (
    typeof client.user?.findUnique !== "function" ||
    typeof client.position?.findUnique !== "function" ||
    typeof client.position?.findMany !== "function" ||
    typeof client.userPosition?.findFirst !== "function" ||
    typeof client.userPosition?.findMany !== "function"
  ) {
    return false;
  }
  const actor = await client.user.findUnique({
    where: { id: actorUserId },
    select: { isActive: true }
  });
  if (!actor?.isActive) {
    return false;
  }
  if (
    await isActiveSuperAdmin(
      {
        user: client.user,
        userPosition: client.userPosition,
        position: client.position
      },
      actorUserId
    )
  ) {
    return false;
  }
  const directorPosition = await client.position.findUnique({
    where: { key: "contract_director" },
    select: { id: true }
  });
  if (!directorPosition) {
    return false;
  }
  const assignment = await client.userPosition.findFirst({
    where: {
      userId: actorUserId,
      projectId: null,
      positionId: directorPosition.id
    },
    select: { id: true }
  });
  return Boolean(assignment);
}

async function checkZeroActivityAndTermsBlockReason(
  client: ReadonlyCorrectionClient,
  input: {
    contract: Pick<
      Contract,
      "id" | "projectId" | "settlementClosedAt" | "finalSettlementId"
    >;
    version: Pick<ContractVersion, "id">;
    targetContractTypeKey: CorrectableEffectiveContractTypeKey;
    projectIsActive?: boolean | null;
    strictDelegates: boolean;
  }
): Promise<{ blockedReason: string | null; unavailable?: boolean }> {
  if (input.contract.settlementClosedAt || input.contract.finalSettlementId) {
    return { blockedReason: "该合同已完成最终结算闭环，不可执行类型纠偏" };
  }

  let projectActive = input.projectIsActive;
  if (projectActive === undefined || projectActive === null) {
    if (typeof client.project?.findUnique === "function") {
      const project = await client.project.findUnique({
        where: { id: input.contract.projectId },
        select: { isActive: true }
      });
      projectActive = project?.isActive ?? false;
    } else if (input.strictDelegates) {
      throw new ConflictException("项目状态暂不可核验，无法执行合同类型纠偏");
    } else {
      return { blockedReason: null, unavailable: true };
    }
  }
  if (!projectActive) {
    return { blockedReason: "所属项目已停用，不可执行合同类型纠偏" };
  }

  const requiredCountDelegates = [
    client.contractVersion?.count,
    client.settlement?.count,
    client.signedContractSettlement?.count,
    client.paymentRequest?.count,
    client.paymentPlanItem?.count,
    client.contractSignedChange?.count,
    client.contractWorkCompletion?.count,
    client.contractTakeover?.count,
    client.contractEconomicReview?.count,
    client.temporaryContractAdvanceContractConversion?.count,
    client.contractProxyExecution?.count
  ];
  if (requiredCountDelegates.some((fn) => typeof fn !== "function")) {
    if (input.strictDelegates) {
      throw new ConflictException("数据库校验服务未就绪，暂不能执行合同类型纠偏");
    }
    return { blockedReason: null, unavailable: true };
  }

  const contractId = input.contract.id;
  const versionId = input.version.id;
  const contractRef = `contract:${contractId}`;

  const [
    versionCount,
    settlementCount,
    settlementDraftCount,
    signedSettlementCount,
    paymentRequestCount,
    paymentPlanItemCount,
    signedChangeCount,
    workCompletionCount,
    takeoverCount,
    economicReviewCount,
    tempAdvanceConversionCount,
    proxyExecutionCount,
    legacyProxyCount
  ] = await Promise.all([
    client.contractVersion!.count({ where: { contractId } }),
    client.settlement!.count({
      where: { OR: [{ contractId }, { contractVersionId: versionId }] }
    }),
    typeof client.settlementDraft?.count === "function"
      ? client.settlementDraft.count({
          where: {
            OR: [{ contractId }, { contractVersionId: versionId }],
            status: { not: "abandoned" }
          }
        })
      : Promise.resolve(0),
    client.signedContractSettlement!.count({
      where: { contractId }
    }),
    client.paymentRequest!.count({
      where: { OR: [{ contractId }, { contractVersionId: versionId }] }
    }),
    client.paymentPlanItem!.count({
      where: { OR: [{ contractId }, { contractVersionId: versionId }] }
    }),
    client.contractSignedChange!.count({
      where: { OR: [{ contractId }, { baseVersionId: versionId }] }
    }),
    client.contractWorkCompletion!.count({
      where: { contractVersionId: versionId }
    }),
    client.contractTakeover!.count({
      where: { OR: [{ contractId }, { contractVersionId: versionId }] }
    }),
    client.contractEconomicReview!.count({
      where: {
        OR: [
          { leftSourceRef: contractRef },
          { rightSourceRef: contractRef },
          { targetSourceRef: contractRef },
          { targetVersionId: versionId }
        ]
      }
    }),
    client.temporaryContractAdvanceContractConversion!.count({
      where: { OR: [{ contractId }, { contractVersionId: versionId }] }
    }),
    client.contractProxyExecution!.count({
      where: {
        projectId: input.contract.projectId,
        OR: [
          { sourceRef: contractRef },
          {
            frozenSource: {
              path: ["sourceRefs"],
              array_contains: [contractRef]
            }
          },
          { frozenSource: { path: ["contractId"], equals: contractId } },
          { frozenSource: { path: ["contractVersionId"], equals: versionId } }
        ]
      }
    }),
    typeof client.projectProxyPayment?.count === "function"
      ? client.projectProxyPayment.count({
          where: { contractId, voidedAt: null }
        })
      : Promise.resolve(0)
  ]);

  if (versionCount !== 1) {
    return { blockedReason: "该合同已存在多个版本或变更草稿，不可执行类型纠偏" };
  }
  if (settlementCount > 0 || settlementDraftCount > 0 || signedSettlementCount > 0) {
    return { blockedReason: "该合同已有结算记录或已签结算登记，不可执行类型纠偏" };
  }
  if (paymentRequestCount > 0) {
    return { blockedReason: "该合同已有付款申请记录，不可执行类型纠偏" };
  }
  if (paymentPlanItemCount > 0) {
    return { blockedReason: "该合同已纳入项目资金计划，不可执行类型纠偏" };
  }
  if (signedChangeCount > 0) {
    return { blockedReason: "该合同已有已签补充协议变更记录，不可执行类型纠偏" };
  }
  if (workCompletionCount > 0) {
    return { blockedReason: "该合同已有履约完工登记记录，不可执行类型纠偏" };
  }
  if (takeoverCount > 0) {
    return { blockedReason: "该合同关联合同接管记录，不可执行类型纠偏" };
  }
  if (economicReviewCount > 0) {
    return { blockedReason: "该合同已关联履约复核记录，不可执行类型纠偏" };
  }
  if (tempAdvanceConversionCount > 0) {
    return { blockedReason: "该合同已有待补合同暂付转挂记录，不可执行类型纠偏" };
  }
  if (proxyExecutionCount > 0 || legacyProxyCount > 0) {
    return { blockedReason: "该合同已有代付记录，不可执行类型纠偏" };
  }

  if (input.targetContractTypeKey === "general_direct_payment") {
    if (
      typeof client.paymentTermsVersion?.findFirst !== "function" ||
      typeof client.paymentTermsStage?.count !== "function"
    ) {
      if (input.strictDelegates) {
        throw new ConflictException("付款条款核验服务未就绪，暂不能切换为直接付款合同");
      }
      return { blockedReason: null, unavailable: true };
    }
    const effectiveTerms = await client.paymentTermsVersion.findFirst({
      where: {
        contractId,
        contractVersionId: versionId,
        status: "effective"
      },
      orderBy: { versionNo: "desc" },
      select: { id: true, originalText: true }
    });
    if (!effectiveTerms || !effectiveTerms.originalText?.trim()) {
      return {
        blockedReason: "当前合同缺少已生效的非空付款约定正文，暂不能切换为直接付款合同"
      };
    }
    const stageCount = await client.paymentTermsStage.count({
      where: { paymentTermsVersionId: effectiveTerms.id }
    });
    if (stageCount > 0) {
      return {
        blockedReason:
          "当前合同付款条款包含分期阶段，不符合免结算直接付款条件，不能切换为直接付款合同"
      };
    }
  }

  return { blockedReason: null };
}

function buildCorrectedDraftData(
  rawDraftData: Prisma.JsonValue,
  targetContractTypeKey: CorrectableEffectiveContractTypeKey
): Prisma.InputJsonValue {
  const baseDraft: Record<string, unknown> =
    rawDraftData && typeof rawDraftData === "object" && !Array.isArray(rawDraftData)
      ? { ...(rawDraftData as Record<string, unknown>) }
      : {};

  const rawSimpleForm = baseDraft[SIMPLE_FORM_KEY];
  if (
    rawSimpleForm &&
    typeof rawSimpleForm === "object" &&
    !Array.isArray(rawSimpleForm)
  ) {
    const nextSimpleForm: Record<string, unknown> = {
      ...(rawSimpleForm as Record<string, unknown>),
      contractTypeKey: targetContractTypeKey
    };
    if (targetContractTypeKey === "general_direct_payment") {
      delete nextSimpleForm.advanceLimitYuan;
    }
    baseDraft[SIMPLE_FORM_KEY] = nextSimpleForm;
  }

  const rawBasics = baseDraft.contractBasics;
  if (
    rawBasics &&
    typeof rawBasics === "object" &&
    !Array.isArray(rawBasics)
  ) {
    baseDraft.contractBasics = {
      ...(rawBasics as Record<string, unknown>),
      businessType: targetContractTypeKey
    };
  }

  return baseDraft as Prisma.InputJsonValue;
}

function extractPgErrorMetadata(error: unknown): {
  pgCode: string | null;
  prismaCode: string | null;
  message: string;
} {
  const visited = new Set<unknown>();
  let current: unknown = error;
  let pgCode: string | null = null;
  let prismaCode: string | null = null;
  const messages: string[] = [];

  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    const rec = current as {
      code?: unknown;
      sqlstate?: unknown;
      sqlState?: unknown;
      message?: unknown;
      meta?: { code?: unknown; message?: unknown; database_error?: unknown };
      cause?: unknown;
    };
    if (typeof rec.code === "string") {
      if (/^P\d{4}$/u.test(rec.code) && rec.code !== "P0001") {
        prismaCode ??= rec.code;
      } else {
        pgCode ??= rec.code;
      }
    }
    if (typeof rec.sqlstate === "string") pgCode ??= rec.sqlstate;
    if (typeof rec.sqlState === "string") pgCode ??= rec.sqlState;
    if (typeof rec.meta?.code === "string") pgCode ??= rec.meta.code;
    if (typeof rec.message === "string") messages.push(rec.message);
    if (typeof rec.meta?.message === "string") messages.push(rec.meta.message);
    if (typeof rec.meta?.database_error === "string") {
      messages.push(rec.meta.database_error);
    }
    current = rec.cause;
  }

  const combined = messages.join(" ");
  if (!pgCode) {
    const match =
      /(?:PostgresError\s*\{\s*code:\s*"(23514|P0001|40001|40P01)"|SQLSTATE\s*[:=]?\s*(23514|P0001|40001|40P01)|code:\s*["']?(23514|P0001|40001|40P01)["']?)/iu.exec(
        combined
      );
    if (match) {
      pgCode = match[1] ?? match[2] ?? match[3] ?? null;
    }
  }
  return { pgCode, prismaCode, message: combined };
}

function mapCorrectionDatabaseError(error: unknown): never {
  const { pgCode, prismaCode, message } = extractPgErrorMetadata(error);
  if (prismaCode === "P2034" || pgCode === "40001" || pgCode === "40P01") {
    throw new ConflictException("合同状态存在并发变更，请刷新页面后重试");
  }
  if (pgCode === "23514" || pgCode === "P0001" || prismaCode === "P2004") {
    if (message.includes("施工企业")) {
      throw new ConflictException(
        "该项目施工企业档案已变更或与原合同快照不一致，暂不能执行类型纠偏，请先核对项目施工企业配置"
      );
    }
    if (message.includes("参与公司")) {
      throw new ConflictException(
        "原合同签约公司不在本项目有效参与公司范围内，暂不能执行类型纠偏，请先核对参与公司配置"
      );
    }
    throw new ConflictException(
      "当前合同或项目约束条件已变化，暂不能执行类型纠偏，请刷新后核对"
    );
  }
  throw error;
}

/**
 * Read-only evaluation helper reused by `ContractReadService` to build
 * `ContractDetailReadModel.typeCorrectionContext`.
 *
 * Returns `null` unless actor is an active global `contract_director`
 * (strictly excluding `super_admin`) AND the contract is a structurally
 * applicable effective v1 inside system `other`/`general_direct_payment` contract.
 */
export async function evaluateEffectiveTypeCorrectionContext(
  client: ReadonlyCorrectionClient,
  input: EvaluateEffectiveTypeCorrectionInput
): Promise<ContractEffectiveTypeCorrectionContextReadModel | null> {
  if (!input.actorUserId) {
    return null;
  }
  if (!isStructurallyApplicableContract(input.contract, input.version)) {
    return null;
  }

  let eligibleDirector: boolean;
  if (
    typeof client.user?.findUnique === "function" &&
    typeof client.position?.findUnique === "function" &&
    typeof client.position?.findMany === "function" &&
    typeof client.userPosition?.findFirst === "function" &&
    typeof client.userPosition?.findMany === "function"
  ) {
    eligibleDirector = await isActiveGlobalContractDirector(
      client,
      input.actorUserId
    );
  } else if (Array.isArray(input.actorGlobalRoleKeys)) {
    eligibleDirector =
      input.actorGlobalRoleKeys.includes("contract_director") &&
      !input.actorGlobalRoleKeys.includes("super_admin");
  } else {
    eligibleDirector = false;
  }

  if (!eligibleDirector) {
    return null;
  }

  const currentIsDirect = resolveEffectiveDirectPaymentState(
    input.contract.contractTypeKey,
    input.version.settlementMode
  );
  const currentContractTypeKey: CorrectableEffectiveContractTypeKey =
    currentIsDirect ? "general_direct_payment" : "other";
  const targetContractTypeKey: CorrectableEffectiveContractTypeKey =
    currentIsDirect ? "other" : "general_direct_payment";
  const currentSettlementMode: ContractSettlementMode = currentIsDirect
    ? "direct_payment"
    : "settlement_required";
  const targetSettlementMode: ContractSettlementMode = currentIsDirect
    ? "settlement_required"
    : "direct_payment";

  const guard = await checkZeroActivityAndTermsBlockReason(client, {
    contract: input.contract,
    version: input.version,
    targetContractTypeKey,
    projectIsActive: input.projectIsActive,
    strictDelegates: false
  });
  if (guard.unavailable) {
    return null;
  }

  return {
    canCorrect: guard.blockedReason === null,
    currentContractTypeKey,
    targetContractTypeKey,
    currentSettlementMode,
    targetSettlementMode,
    blockedReason: guard.blockedReason
  };
}

@Injectable()
export class ContractTypeCorrectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService
  ) {}

  evaluateEffectiveTypeCorrectionContext(
    input: EvaluateEffectiveTypeCorrectionInput
  ): Promise<ContractEffectiveTypeCorrectionContextReadModel | null> {
    return evaluateEffectiveTypeCorrectionContext(this.prisma, input);
  }

  async correctType(
    contractVersionId: string,
    actorUserId: string,
    input: CorrectContractTypeDto
  ): Promise<EffectiveContractTypeCorrectionResult> {
    const cleanVersionId = contractVersionId?.trim() ?? "";
    if (!cleanVersionId) {
      throw new BadRequestException("合同版本参数不能为空");
    }

    const targetContractTypeKey = input.targetContractTypeKey;
    if (!CORRECTABLE_TARGET_CONTRACT_TYPE_KEYS.includes(targetContractTypeKey)) {
      throw new BadRequestException("目标合同类型仅支持其他合同或直接付款合同");
    }

    const trimmedReason =
      typeof input.reason === "string" ? input.reason.trim() : "";
    if (
      trimmedReason.length < REASON_MIN_LENGTH ||
      trimmedReason.length > REASON_MAX_LENGTH
    ) {
      throw new BadRequestException("纠偏原因长度须为 2 至 500 个字符");
    }

    const confirmationPassword =
      typeof input.confirmationPassword === "string"
        ? input.confirmationPassword
        : "";

    // Fast non-locking authorization pre-check before touching bcrypt.
    if (!(await isActiveGlobalContractDirector(this.prisma, actorUserId))) {
      throw new ForbiddenException(
        "仅在任全局合同部主管可执行已生效合同类型纠偏（禁止系统超级管理员越权）"
      );
    }

    if (!confirmationPassword.trim()) {
      throw new BadRequestException("请输入当前登录密码完成二次确认");
    }

    // Off-thread bcrypt verification OUTSIDE any DB transaction or row lock.
    const assertPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
      this.auth,
      actorUserId,
      confirmationPassword
    );

    const targetSettlementMode = targetSettlementModeForType(
      targetContractTypeKey
    );

    try {
      return await withSerializableRetry(
        this.prisma,
        async (tx) => {
          if (!(await isActiveGlobalContractDirector(tx, actorUserId))) {
            throw new ForbiddenException(
              "仅在任全局合同部主管可执行已生效合同类型纠偏（禁止系统超级管理员越权）"
            );
          }

          await assertPasswordInTx(tx);

          const versionLookup = await tx.contractVersion.findUnique({
            where: { id: cleanVersionId },
            select: { id: true, contractId: true }
          });
          if (!versionLookup) {
            throw new NotFoundException("未找到目标合同版本");
          }

          // Lock Contract first, then ContractVersion (matches SQL trigger lock ordering).
          const [lockedContract] = await tx.$queryRaw<Contract[]>(Prisma.sql`
            SELECT *
            FROM "Contract"
            WHERE "id" = ${versionLookup.contractId}
            FOR UPDATE
          `);
          if (!lockedContract) {
            throw new NotFoundException("未找到目标合同");
          }

          const [lockedVersion] = await tx.$queryRaw<ContractVersion[]>(Prisma.sql`
            SELECT *
            FROM "ContractVersion"
            WHERE "id" = ${cleanVersionId}
              AND "contractId" = ${lockedContract.id}
            FOR UPDATE
          `);
          if (!lockedVersion) {
            throw new NotFoundException("未找到目标合同版本");
          }

          if (lockedContract.voidedAt !== null) {
            throw new ConflictException("已作废合同不可执行类型纠偏");
          }
          if (lockedContract.source !== "system") {
            throw new ConflictException("历史接管或非系统合同不可在此处执行类型纠偏");
          }
          if (
            lockedVersion.status !== "effective" ||
            lockedVersion.effectiveAt === null
          ) {
            throw new ConflictException("仅已正式生效的合同版本支持类型纠偏");
          }
          if (lockedVersion.versionNo !== 1) {
            throw new ConflictException(
              "仅第 1 版原合同支持类型纠偏，已有变更版本的合同不可纠偏"
            );
          }
          if (lockedVersion.changeType !== "original") {
            throw new ConflictException("仅原始合同版本支持类型纠偏");
          }
          if (lockedVersion.numericProtocolVersion !== 2) {
            throw new ConflictException("仅新版合同（V2 精度协议）支持类型纠偏");
          }
          if (lockedVersion.signingSubjectType !== "our_company") {
            throw new ConflictException("仅表内我方签约合同支持类型纠偏");
          }
          if (
            isHistoricalUpwardDraft(lockedVersion.draftData) ||
            isUpwardDraftData(lockedVersion.draftData)
          ) {
            throw new ConflictException("对上合同不可执行类型纠偏");
          }
          if (hasDirectSigningInput(lockedVersion.draftData)) {
            throw new ConflictException("直接登记类已签合同不可执行类型纠偏");
          }
          if (
            !lockedContract.contractTypeKey ||
            !CORRECTABLE_CURRENT_CONTRACT_TYPE_KEYS.has(
              lockedContract.contractTypeKey
            )
          ) {
            throw new ConflictException(
              "仅「其他合同」与「直接付款合同」之间支持零业务受控纠偏，四类标准结算合同不支持直接切换"
            );
          }

          if (
            lockedContract.contractTypeKey === targetContractTypeKey &&
            lockedVersion.settlementMode === targetSettlementMode
          ) {
            throw new ConflictException(
              targetContractTypeKey === "general_direct_payment"
                ? "当前合同已是「直接付款合同（免结算按合同直付）」，无需重复纠偏"
                : "当前合同已是「其他合同（需要结算）」，无需重复纠偏"
            );
          }

          const guard = await checkZeroActivityAndTermsBlockReason(tx, {
            contract: lockedContract,
            version: lockedVersion,
            targetContractTypeKey,
            strictDelegates: true
          });
          if (guard.blockedReason) {
            throw new ConflictException(guard.blockedReason);
          }

          const now = new Date();
          const nextDraftData = buildCorrectedDraftData(
            lockedVersion.draftData,
            targetContractTypeKey
          );

          await tx.contract.update({
            where: { id: lockedContract.id },
            data: {
              contractTypeKey: targetContractTypeKey
            }
          });

          await tx.contractVersion.update({
            where: { id: lockedVersion.id },
            data: {
              settlementMode: targetSettlementMode,
              settlementModeSource: "contract_director",
              settlementModeConfirmedByUserId: actorUserId,
              settlementModeConfirmedAt: now,
              draftData: nextDraftData
            }
          });

          const previousSettlementMode = isContractSettlementMode(
            lockedVersion.settlementMode
          )
            ? lockedVersion.settlementMode
            : null;

          await this.audit.record(tx, {
            actorUserId,
            action: "contract.effective_type.correct",
            businessType: "contract_version",
            businessId: lockedVersion.id,
            metadata: {
              projectId: lockedContract.projectId,
              contractId: lockedContract.id,
              contractCode: lockedContract.code,
              contractVersionId: lockedVersion.id,
              previousContractTypeKey: lockedContract.contractTypeKey,
              contractTypeKey: targetContractTypeKey,
              previousSettlementMode,
              settlementMode: targetSettlementMode,
              settlementModeSource: "contract_director",
              reason: trimmedReason,
              actorUserId
            }
          });

          return {
            contractId: lockedContract.id,
            contractVersionId: lockedVersion.id,
            previousContractTypeKey: lockedContract.contractTypeKey,
            contractTypeKey: targetContractTypeKey,
            previousSettlementMode,
            settlementMode: targetSettlementMode,
            settlementModeSource: "contract_director",
            settlementModeConfirmedByUserId: actorUserId,
            settlementModeConfirmedAt: now.toISOString(),
            reason: trimmedReason
          };
        },
        { timeout: 15_000 }
      );
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ConflictException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      ) {
        throw error;
      }
      mapCorrectionDatabaseError(error);
    }
  }
}
