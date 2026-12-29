import { assertRichSubmissionFiles } from "./contract-rich-submission-source";
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { assertContractV2ArchivePersistentProof } from "./contract-v2-archive-persistent-proof";
import { isDeepStrictEqual } from "node:util";
import type { ApprovalInstance, Contract, ContractSealTask, ContractVersion, Prisma } from "@prisma/client";
import {
  chinaDateOnly,
  isAsyncDocumentJobSucceeded,
  type ContractV2LifecycleActionReadModel,
  type ContractV2LifecycleReadModel,
  type ContractV2PendingArchiveReviewReadModel,
  type ContractV2ReturnedArchiveReviewReadModel
} from "@jiangkong/shared-domain";
import { activeApprovalNodeIndexes } from "../approval/parallel-approval-protocol";
import { contractRoundSubmissionSnapshot, hasActiveContractGlobalRole } from "./contract-parallel-duty-access";
import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";
import { generatedArchiveSealScope } from "./contract-generated-archive-seal-authority";
import { qualifyGeneratedArchiveSealAuthority } from "./contract-generated-archive-installation";
import { qualifyGeneratedUpwardSealCompletion } from "./contract-upward-pending-save-profile";

const V2_SIGNED_FILE_POLICY = {
  mimeType: "application/pdf" as const,
  mimeTypes: ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const,
  minCount: 1 as const,
  maxCount: 20 as const,
  ordered: true as const
};

const V2_EXTERNAL_SIGNED_FILE_POLICY = {
  mimeType: "application/pdf" as const,
  mimeTypes: ["application/pdf"] as const,
  minCount: 1 as const,
  maxCount: 20 as const,
  ordered: true as const
};

const WEB_WRITE_CLOSED = "新版合同办理入口尚未开放";
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function action(key: ContractV2LifecycleActionReadModel["key"], eligible: boolean, reason: string, released = false): ContractV2LifecycleActionReadModel {
  const enabled = eligible && released;
  return { key, eligible, enabled, reason: enabled ? null : eligible ? WEB_WRITE_CLOSED : reason };
}

async function readArchiveReviewContext(
  tx: Prisma.TransactionClient,
  contract: Contract,
  version: ContractVersion,
  actorUserId: string,
  handlerUserId: string
): Promise<{
  pendingArchiveReview: ContractV2PendingArchiveReviewReadModel | null;
  lastReturnedArchiveReview: ContractV2ReturnedArchiveReviewReadModel | null;
  access: Awaited<ReturnType<typeof resolveGovernedFinalArchiveAccess>>;
}> {
  const reviewClient = (tx as unknown as {
    contractV2ArchiveReview?: {
      findFirst?: Prisma.TransactionClient["contractV2ArchiveReview"]["findFirst"];
    };
  }).contractV2ArchiveReview;
  const [pendingRow, returnedRow] = reviewClient?.findFirst
    ? await Promise.all([
        reviewClient.findFirst({
          where: { contractVersionId: version.id, status: "pending_confirm" },
          orderBy: { createdAt: "desc" }
        }),
        reviewClient.findFirst({
          where: { contractVersionId: version.id, status: "returned" },
          orderBy: { reviewedAt: "desc" }
        })
      ])
    : [null, null];

  const access = await resolveGovernedFinalArchiveAccess(tx, {
    actorUserId,
    projectId: contract.projectId,
    handlerUserId,
    uploadedByUserId: pendingRow?.submittedByUserId ?? actorUserId
  });

  const userIds = [
    ...(pendingRow ? [pendingRow.submittedByUserId] : []),
    ...(returnedRow?.reviewedByUserId ? [returnedRow.reviewedByUserId] : [])
  ];
  const pendingFileIds = pendingRow && Array.isArray(pendingRow.fileIds)
    ? pendingRow.fileIds.filter((item): item is string => typeof item === "string")
    : [];
  const [users, files] = await Promise.all([
    userIds.length && typeof tx.user?.findMany === "function"
      ? tx.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    pendingFileIds.length && typeof tx.fileObject?.findMany === "function"
      ? tx.fileObject.findMany({
          where: { id: { in: pendingFileIds } },
          select: { id: true, originalName: true, sizeBytes: true }
        })
      : Promise.resolve([])
  ]);
  const userNameById = new Map(users.map(u => [u.id, u.name]));
  const fileById = new Map(files.map(f => [f.id, f]));
  const canDownloadPending = Boolean(
    pendingRow && (access.canConfirm || access.canCollaborateUpload)
  );

  const pendingArchiveReview: ContractV2PendingArchiveReviewReadModel | null = pendingRow
    ? {
        reviewId: pendingRow.id,
        submittedByUserId: pendingRow.submittedByUserId,
        submittedByName: userNameById.get(pendingRow.submittedByUserId) ?? "合同员",
        submittedAt: pendingRow.createdAt.toISOString(),
        files: pendingFileIds.map((fileId, displayOrder) => {
          const file = fileById.get(fileId);
          return {
            fileId,
            fileName: file?.originalName ?? `双方签章件_${displayOrder + 1}.pdf`,
            sizeBytes: file?.sizeBytes ?? 0,
            displayOrder,
            canDownload: canDownloadPending
          };
        })
      }
    : null;

  const lastReturnedArchiveReview: ContractV2ReturnedArchiveReviewReadModel | null = !pendingRow && returnedRow
    ? {
        reviewId: returnedRow.id,
        returnReason: returnedRow.returnReason ?? "",
        reviewedByName: (returnedRow.reviewedByUserId ? userNameById.get(returnedRow.reviewedByUserId) : null) ?? "合同部主管",
        reviewedAt: (returnedRow.reviewedAt ?? returnedRow.updatedAt).toISOString()
      }
    : null;

  return { pendingArchiveReview, lastReturnedArchiveReview, access };
}

function resolveV2ArchiveControls(
  baseState: "pending_seal" | "pending_archive" | "archived",
  reviewCtx: {
    pendingArchiveReview: ContractV2PendingArchiveReviewReadModel | null;
    lastReturnedArchiveReview: ContractV2ReturnedArchiveReviewReadModel | null;
    access: Awaited<ReturnType<typeof resolveGovernedFinalArchiveAccess>>;
  },
  actorUserId: string,
  isOwnerOrHandler: boolean,
  archiveBlockedReason: string | null,
  allowCollaborativeUpload = true
) {
  if (baseState !== "pending_archive") {
    return {
      state: baseState as "pending_seal" | "pending_archive" | "pending_archive_confirm" | "archived",
      archiveMode: "none" as const,
      archiveAction: action("archive_signed_v2", false, "当前不处于待归档阶段", true),
      submitArchiveAction: action("submit_archive_v2", false, "当前不处于待归档阶段", true),
      confirmArchiveAction: action("confirm_archive_v2", false, "当前不处于待主管确认归档阶段", true),
      returnArchiveAction: action("return_archive_v2", false, "当前不处于待主管确认归档阶段", true),
      pendingArchiveReview: null,
      lastReturnedArchiveReview: null
    };
  }
  const { pendingArchiveReview, lastReturnedArchiveReview, access } = reviewCtx;
  if (pendingArchiveReview) {
    const isEligibleDirector = !archiveBlockedReason && access.canConfirm &&
      (pendingArchiveReview.submittedByUserId !== actorUserId || access.canSelfConfirm);
    const confirmReason = archiveBlockedReason ??
      (access.canConfirm ? "上传人与归档确认人不能是同一人" : "仅当前全局合同部主管可二次确认合同归档");
    return {
      state: "pending_archive_confirm" as const,
      archiveMode: isEligibleDirector ? "director_review" as const : "none" as const,
      archiveAction: action("archive_signed_v2", false, "已提交合同部主管二次确认，等待主管审核", true),
      submitArchiveAction: action("submit_archive_v2", false, "已提交合同部主管二次确认，等待主管审核", true),
      confirmArchiveAction: action("confirm_archive_v2", isEligibleDirector, confirmReason, true),
      returnArchiveAction: action("return_archive_v2", isEligibleDirector, confirmReason, true),
      pendingArchiveReview,
      lastReturnedArchiveReview: null
    };
  }
  if (archiveBlockedReason) {
    return {
      state: "pending_archive" as const,
      archiveMode: "none" as const,
      archiveAction: action("archive_signed_v2", false, archiveBlockedReason, true),
      submitArchiveAction: action("submit_archive_v2", false, archiveBlockedReason, true),
      confirmArchiveAction: action("confirm_archive_v2", false, "当前不处于待主管确认归档阶段", true),
      returnArchiveAction: action("return_archive_v2", false, "当前不处于待主管确认归档阶段", true),
      pendingArchiveReview: null,
      lastReturnedArchiveReview
    };
  }
  const canDirectSelfConfirm = isOwnerOrHandler && access.canUpload && access.canSelfConfirm;
  const canSubmitForReview =
    (allowCollaborativeUpload ? access.canCollaborateUpload : access.canUpload) &&
    !canDirectSelfConfirm;
  const archiveMode = canDirectSelfConfirm
    ? "direct_self_confirm" as const
    : canSubmitForReview
      ? "submit_for_director_confirm" as const
      : "none" as const;
  return {
    state: "pending_archive" as const,
    archiveMode,
    archiveAction: action(
      "archive_signed_v2",
      canDirectSelfConfirm,
      canSubmitForReview
        ? "上传双方签章原件后，须由合同部主管二次确认方可归档生效"
        : "仅当前原经办人且具备当前合同部主管权限可直接归档生效",
      true
    ),
    submitArchiveAction: action(
      "submit_archive_v2",
      canSubmitForReview,
      canDirectSelfConfirm
        ? "当前合同部主管本人经办可直接归档生效"
        : "仅本项目合同员或合同部主管可上传双方签章原件",
      true
    ),
    confirmArchiveAction: action("confirm_archive_v2", false, "请先由合同经办人上传双方签章原件", true),
    returnArchiveAction: action("return_archive_v2", false, "请先由合同经办人上传双方签章原件", true),
    pendingArchiveReview: null,
    lastReturnedArchiveReview
  };
}

async function readExternalLifecycle(tx: Prisma.TransactionClient, contract: Contract, version: ContractVersion,
  round: ApprovalInstance, task: ContractSealTask, snapshot: Record<string, unknown>, actorUserId: string,
  unavailable: (reason: string) => ContractV2LifecycleReadModel): Promise<ContractV2LifecycleReadModel> {
  const fingerprint = version.documentContentFingerprint;
  if (!fingerprint || object(version.draftData)?.directSigningInput) return unavailable("当前签约来源尚未支持此办理入口");
  const pendingSeal = version.status === "approved_pending_seal" && task.status === "in_seal"
    && task.approvedAt && task.approvedByUserId && !task.completedAt && !task.completedByUserId;
  const completedSeal = task.status === "completed" && task.completedAt && task.completedByUserId;
  const state = pendingSeal ? "pending_seal" : completedSeal && version.status === "seal_approved_pending_archive"
    ? "pending_archive" : completedSeal && version.status === "effective" ? "archived" : null;
  if (!state) return unavailable("当前合同或盖章任务状态不可办理");
  const confirmer = state === "pending_seal" ? actorUserId : task.completedByUserId;
  if (!confirmer) return unavailable("当前盖章任务来源尚未完整确认");

  let relationship: "outside" | "upward";
  try {
    const scope = generatedArchiveSealScope(contract, version, round, task, snapshot, confirmer, fingerprint);
    if (!scope) return unavailable("当前签约主体与审批冻结来源不一致");
    relationship = scope.relationship;
    if (state === "archived") {
      const archive = await tx.contractArchiveFile.findFirst({ where: { contractVersionId: version.id,
        archiveProtocolVersion: 2, archiveSource: "generated_approval", status: "confirmed" } });
      if (!archive || archive.approvalInstanceId !== round.id || archive.sealTaskId !== task.id) {
        return unavailable("当前归档持久证据尚未完整确认，请查询原归档标识");
      }
      await assertContractV2ArchivePersistentProof(tx, contract, version, archive);
    } else {
      if (state === "pending_seal" && !await hasActiveContractGlobalRole(tx, actorUserId, "comprehensive_director")) {
        return unavailable("仅当前有效综合主管可确认已盖章");
      }
      if (state === "pending_seal" && relationship === "upward") await qualifyGeneratedUpwardSealCompletion(tx);
      await qualifyGeneratedArchiveSealAuthority(tx, scope);
    }
  } catch {
    return unavailable(state === "archived" ? "当前归档持久证据尚未完整确认，请查询原归档标识" : "当前盖章或归档办理资格尚未就绪，请保留当前资料");
  }

  const reviewCtx = state === "pending_archive"
    ? await readArchiveReviewContext(tx, contract, version, actorUserId, task.handlerUserId)
    : { pendingArchiveReview: null, lastReturnedArchiveReview: null, access: { actingRoleKey: null, canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false } };
  const controls = resolveV2ArchiveControls(state, reviewCtx, actorUserId, actorUserId === task.handlerUserId, null, false);
  return { protocolVersion: 2, contractVersionId: version.id, status: "ready", source: "generated_approval",
    scope: relationship === "outside" ? "outside_original" : "upward_original", webWriteReleased: controls.state !== "archived", actorUserId,
    approvalInstanceId: round.id, sealTaskId: task.id, documentContentRevision: version.documentContentRevision, documentContentFingerprint: fingerprint,
    state: controls.state, archiveMode: controls.archiveMode, pendingArchiveReview: controls.pendingArchiveReview, lastReturnedArchiveReview: controls.lastReturnedArchiveReview,
    sealAction: action("confirm_seal_v2", state === "pending_seal", "当前不处于待盖章确认阶段", true),
    archiveAction: controls.archiveAction,
    submitArchiveAction: controls.submitArchiveAction,
    confirmArchiveAction: controls.confirmArchiveAction,
    returnArchiveAction: controls.returnArchiveAction,
    sealOutcome: { status: completedSeal ? "completed" : "pending", completedAt: task.completedAt?.toISOString() ?? null, completedByUserId: task.completedByUserId },
    approvalSource: { status: "references_ready" }, signedFilePolicy: V2_EXTERNAL_SIGNED_FILE_POLICY };
}

/** Read hint only. Commands independently recheck current authority in their TX. */
export async function readContractV2LifecycleContext(
  tx: Prisma.TransactionClient, contract: Contract, version: ContractVersion,
  actorUserId: string | undefined, historyReadOnly: boolean
): Promise<ContractV2LifecycleReadModel | undefined> {
  if (version.numericProtocolVersion !== 2) return undefined;
  const unavailable = (reason: string): ContractV2LifecycleReadModel => ({
    protocolVersion: 2, contractVersionId: version.id, webWriteReleased: false,
    status: "unavailable", state: "unavailable", reason,
    sealAction: action("confirm_seal_v2", false, reason), archiveAction: action("archive_signed_v2", false, reason)
  });
  if (historyReadOnly) return unavailable("历史版本仅供查阅，不能办理当前盖章或归档");
  const external = version.signingSubjectType === "affiliate" || version.signingSubjectType === "upward";
  if (contract.voidedAt || version.changeType !== "original" || version.supersedesVersionId || !external && version.signingSubjectType !== "our_company") return unavailable("当前签约来源尚未支持此办理入口");
  if (!actorUserId || !(await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } }))?.isActive) return unavailable("当前登录身份不可办理合同");
  const tasks = await tx.contractSealTask.findMany({ where: { contractVersionId: version.id, status: { not: "cancelled" } } });
  if (tasks.length !== 1) return unavailable("当前盖章任务来源尚未完整确认");
  const task = tasks[0];
  const round = await tx.approvalInstance.findUnique({ where: { id: task.approvalInstanceId } });
  const snapshot = contractRoundSubmissionSnapshot(round?.frozenNodes);
  if (!round || round.businessType !== "contract_version" || round.flowType !== "contract.approve" || round.businessId !== version.id || round.status !== "approved" || activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex).length || !snapshot || snapshot.contractVersionId !== version.id || snapshot.documentContentRevision !== version.documentContentRevision || snapshot.documentContentFingerprint !== version.documentContentFingerprint || !version.documentContentFingerprint || round.applicantUserId !== contract.ownerUserId || task.handlerUserId !== contract.ownerUserId) return unavailable("当前审批轮次或正文已变化，请核对当前合同");
  if (external) return readExternalLifecycle(tx, contract, version, round, task, snapshot, actorUserId, unavailable);
  const identity = object(snapshot.signingIdentity), company = object(identity?.company);
  if (identity?.relationship !== "inside" || company?.id !== version.companyEntityVersionId || company?.companyEntityId !== version.companyEntityIdSnapshot) return unavailable("当前签约主体与审批冻结来源不一致");
  const rich = snapshot.bodySource === "rich_html_pdf";
  if (!rich && (typeof snapshot.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(snapshot.sourceSha256))) return unavailable("当前审批文书原文校验来源不完整");
  const counterparties = await tx.contractPartySnapshot.findMany({ where: { contractVersionId: version.id, roleKey: "party_b" }, orderBy: { displayOrder: "asc" } });
  const frozenParties = Array.isArray(snapshot.parties) ? snapshot.parties.map(object).filter(party => party?.roleKey === "party_b") : [];
  if (!counterparties.length || counterparties.length !== frozenParties.length) return unavailable("当前相对方身份与本轮冻结来源不一致");
  for (const counterparty of counterparties) {
    const frozen = frozenParties.find(party => party?.id === counterparty.id && party?.displayOrder === counterparty.displayOrder);
    if (!frozen || counterparty.contractVersionId !== version.id || frozen.businessPartyVersionId !== counterparty.businessPartyVersionId || !object(counterparty.snapshot) || !isDeepStrictEqual(frozen.snapshot, counterparty.snapshot)) return unavailable("当前相对方身份与本轮冻结来源不一致");
    if (counterparty.businessPartyVersionId) {
      const partyVersion = await tx.businessPartyVersion.findUnique({ where: { id: counterparty.businessPartyVersionId }, select: { id: true } });
      if (!partyVersion || partyVersion.id !== counterparty.businessPartyVersionId) return unavailable("受控相对方版本来源尚未完整确认");
    }
  }
  const generatedId = rich ? null : snapshot.generatedDocumentId;
  let generatedDocumentFiles: { word: unknown; pdf: unknown };
  if (rich) {
    try {
      const source = await assertRichSubmissionFiles(tx, version.id, snapshot);
      generatedDocumentFiles = { word: null, pdf: source.pdf };
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      return unavailable("当前合同正文或乙方盖章回传件来源尚未就绪");
    }
  } else {
    if (typeof generatedId !== "string" || !generatedId) return unavailable("当前审批文书来源未完整确认");
    const generated = await tx.contractGeneratedDocument.findUnique({ where: { id: generatedId } });
    const trace = object(generated?.inputSnapshot), layout = object(snapshot.layoutSnapshot), mapping = object(trace?.layoutSourceMapping);
    const refs = Array.isArray(snapshot.files) ? snapshot.files.map(object) : [];
    if (!generated || generated.contractVersionId !== version.id || !isAsyncDocumentJobSucceeded(generated.status) || generated.sourceRevision !== snapshot.draftRevision || generated.layoutTemplateVersionId !== snapshot.layoutTemplateVersionId || trace?.documentContentRevision !== snapshot.documentContentRevision || trace?.documentContentFingerprint !== snapshot.documentContentFingerprint || trace?.templateFileId !== layout?.docxFileId || mapping?.sourceSha256 !== snapshot.sourceSha256 || refs.length !== 2 || refs.some(ref => !ref) || !generated.docxFileId || !generated.pdfFileId || generated.docxFileId === generated.pdfFileId) return unavailable("当前Word及PDF审批文书来源尚未就绪");
    if (refs.some(ref => !ref || typeof ref.fileId !== "string" || !ref.fileId.trim() || typeof ref.contentSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(ref.contentSha256) || typeof ref.sizeBytes !== "number" || !Number.isInteger(ref.sizeBytes) || ref.sizeBytes <= 0)) return unavailable("当前审批文书的文件校验元数据不完整");
    const word = refs.filter(ref => ref?.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const pdf = refs.filter(ref => ref?.mimeType === "application/pdf");
    if (word.length !== 1 || pdf.length !== 1 || word[0]?.fileId !== generated.docxFileId || pdf[0]?.fileId !== generated.pdfFileId || refs[0]?.fileId !== generated.docxFileId || refs[1]?.fileId !== generated.pdfFileId) return unavailable("当前Word及PDF双格式引用不完整");
    const files = await tx.fileObject.findMany({ where: { id: { in: [generated.docxFileId, generated.pdfFileId] } }, select: { id: true, storageStatus: true, mimeType: true, sizeBytes: true, contentSha256: true } });
    if (files.length !== 2 || refs.some(ref => !files.some(file => file.id === ref?.fileId && file.storageStatus === "active" && file.mimeType === ref.mimeType && file.sizeBytes === ref.sizeBytes && file.contentSha256 === ref.contentSha256))) return unavailable("当前审批文书的文件元数据已变化");
    generatedDocumentFiles = { word: word[0], pdf: pdf[0] };
  }
  let state: "pending_seal" | "pending_archive" | "archived";
  if (version.status === "approved_pending_seal" && task.status === "in_seal" && task.approvedAt && task.approvedByUserId && !task.completedAt && !task.completedByUserId) state = "pending_seal";
  else if (version.status === "seal_approved_pending_archive" && task.status === "completed" && task.completedAt && task.completedByUserId) state = "pending_archive";
  else if (version.status === "effective" && task.status === "completed" && task.completedAt && task.completedByUserId) {
    const archive = await tx.contractArchiveFile.findFirst({ where: { contractVersionId: version.id, archiveProtocolVersion: 2, status: "confirmed" } });
    const authority = object(archive?.authoritySnapshot), basis = object(authority?.sourceBasis), evidence = object(basis?.versionEvidence);
    if (!archive || archive.archiveProtocolVersion !== 2 || archive.archiveSource !== "generated_approval" || archive.approvalInstanceId !== round.id || archive.sealTaskId !== task.id || archive.documentContentRevision !== version.documentContentRevision || archive.documentContentFingerprint !== version.documentContentFingerprint || !archive.confirmedAt || archive.confirmedAt.getTime() !== version.effectiveAt?.getTime() || !archive.authoritySha256 || !archive.fileManifestSha256 || authority?.projectId !== contract.projectId || authority?.contractVersionId !== version.id || !evidence || evidence.generatedDocumentId !== generatedId || !isDeepStrictEqual(evidence.generatedDocumentFiles, generatedDocumentFiles)
      || rich && (evidence.bodySource !== "rich_html_pdf" || !isDeepStrictEqual(evidence.counterpartySignedFiles, snapshot.counterpartySignedFiles))) return unavailable("当前归档权威尚未完整确认，请查询原归档标识");
    try { await assertContractV2ArchivePersistentProof(tx, contract, version, archive); }
    catch (error) {
      if (error instanceof ServiceUnavailableException) return unavailable("当前归档持久证据尚未完整确认，请查询原归档标识");
      throw error;
    }
    state = "archived";
  } else return unavailable("当前合同或盖章任务状态不可办理");
  const canSeal = state === "pending_seal" && await hasActiveContractGlobalRole(tx, actorUserId, "comprehensive_director");
  let archiveBlockedReason: string | null = null;
  if (state === "pending_archive") {
    const project = await tx.project.findUnique({ where: { id: contract.projectId }, select: { isActive: true } });
    const participant = typeof company.projectParticipatingCompanyId === "string" ? await tx.projectParticipatingCompany.findUnique({ where: { id: company.projectParticipatingCompanyId } }) : null;
    const day = new Date(`${chinaDateOnly(new Date())}T00:00:00.000Z`);
    if (!project?.isActive) { archiveBlockedReason = "项目当前不可办理归档"; }
    else if (!participant || participant.projectId !== contract.projectId || participant.companyEntityId !== version.companyEntityIdSnapshot || participant.effectiveFrom > day || participant.endedAt && participant.endedAt <= day) {
      archiveBlockedReason = "签约公司在当前归档日期的项目参与资格已变化";
    }
  }
  const reviewCtx = state === "pending_archive"
    ? await readArchiveReviewContext(tx, contract, version, actorUserId, task.handlerUserId)
    : { pendingArchiveReview: null, lastReturnedArchiveReview: null, access: { actingRoleKey: null, canUpload: false, canCollaborateUpload: false, canConfirm: false, canSelfConfirm: false } };
  const controls = resolveV2ArchiveControls(state, reviewCtx, actorUserId, actorUserId === contract.ownerUserId, archiveBlockedReason);
  return { protocolVersion: 2, contractVersionId: version.id, status: "ready", source: "generated_approval", scope: "inside_original", webWriteReleased: controls.state !== "archived", actorUserId,
    approvalInstanceId: round.id, sealTaskId: task.id, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint,
    state: controls.state, archiveMode: controls.archiveMode, pendingArchiveReview: controls.pendingArchiveReview, lastReturnedArchiveReview: controls.lastReturnedArchiveReview,
    sealAction: action("confirm_seal_v2", canSeal, state === "pending_seal" ? "仅当前有效综合主管可确认已盖章" : "当前不处于待盖章确认阶段", true),
    archiveAction: controls.archiveAction,
    submitArchiveAction: controls.submitArchiveAction,
    confirmArchiveAction: controls.confirmArchiveAction,
    returnArchiveAction: controls.returnArchiveAction,
    sealOutcome: { status: task.status === "completed" ? "completed" : "pending", completedAt: task.completedAt?.toISOString() ?? null, completedByUserId: task.completedByUserId },
    approvalSource: { status: "references_ready" }, signedFilePolicy: V2_SIGNED_FILE_POLICY };
}
