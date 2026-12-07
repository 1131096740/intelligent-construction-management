import { canPerform, resolveEffectiveRoleKeys } from "@jiangkong/shared-domain";
import type { Contract, ContractVersion, Prisma } from "@prisma/client";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import { hasDirectSigningInput } from "../contract/contract-direct-pending-source";
import { resolveContractPaymentAgreementText } from "../contract/contract-payment-agreement";
import {
  CONTRACT_COUNTERPARTY_SCAN_SLOT, contractCounterpartyScanObjectPrefix, contractQualificationObjectPrefix
} from "../file/contract-rich-body-file";
import { readRichBodyDocument, recordValue } from "./contract-html-document.types";
import {
  NOTION_BILL_KEY, QUALIFICATION_FILES_KEY, SIMPLE_EDITABLE_STATUSES, SIMPLE_SCAN_FILES_KEY,
  normalizeNotionBill, readSimpleForm, simpleFileIds
} from "./contract-simple-workbench.types";

type Tx = Prisma.TransactionClient;
type ContractScope = Pick<Contract, "id" | "projectId" | "ownerUserId" | "voidedAt" | "source">;
type VersionScope = Pick<ContractVersion, "id" | "status" | "changeType" | "versionNo" | "draftData" | "endedAt">;

export function isSimpleWorkbenchEditable(contract: ContractScope, version: VersionScope) {
  return contract.source === "system" && !contract.voidedAt && !version.endedAt &&
    SIMPLE_EDITABLE_STATUSES.includes(version.status) && !hasDirectSigningInput(version.draftData) &&
    (version.changeType === "original" && version.versionNo === 1 || ["change", "supplement"].includes(version.changeType));
}

export async function hasSimpleWorkbenchRole(
  tx: Tx, visibility: ProjectVisibilityService, actor: string, projectId: string
) {
  const [visible, roles] = await Promise.all([
    visibility.visibleRequestedProjectIdsInTransaction(tx, actor, [projectId]),
    visibility.effectiveRoleScopesInTransaction(tx, actor, projectId)
  ]);
  return visible.includes(projectId) && canPerform("contract.create", resolveEffectiveRoleKeys(roles.globalRoleKeys, roles.projectRoleKeys));
}

export async function canEditSimpleWorkbench(
  tx: Tx, visibility: ProjectVisibilityService, contract: ContractScope, version: VersionScope, actor: string
) {
  return contract.ownerUserId === actor && isSimpleWorkbenchEditable(contract, version) &&
    await hasSimpleWorkbenchRole(tx, visibility, actor, contract.projectId);
}

export async function simpleWorkbenchScanIds(tx: Tx, versionId: string, draftData: unknown) {
  const draft = recordValue(draftData);
  if (Object.hasOwn(draft, SIMPLE_SCAN_FILES_KEY)) return simpleFileIds(draft[SIMPLE_SCAN_FILES_KEY]);
  return (await tx.contractDraftAttachment.findMany({
    where: { contractVersionId: versionId, slotKey: CONTRACT_COUNTERPARTY_SCAN_SLOT },
    orderBy: [{ displayOrder: "asc" }, { id: "asc" }], select: { fileId: true }
  })).map(row => row.fileId);
}

export async function readSimpleWorkbenchFiles(tx: Tx, versionId: string, draftData: unknown) {
  const draft = recordValue(draftData);
  const qualificationIds = simpleFileIds(draft[QUALIFICATION_FILES_KEY]);
  const [scanIds, formal] = await Promise.all([
    simpleWorkbenchScanIds(tx, versionId, draft),
    tx.contractFormalFile.findMany({
      where: { contractVersionId: versionId, purpose: { in: ["counterparty_signed", "counterparty_signed_original"] }, status: "active", invalidatedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { fileId: true }
    })
  ]);
  const formalIds = new Set(formal.map(row => row.fileId));
  const ids = [...new Set([...qualificationIds, ...scanIds, ...formalIds])];
  const files = new Map((ids.length ? await tx.fileObject.findMany({
    where: { id: { in: ids }, storageStatus: "active", purgeReceiptId: null },
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true, contentSha256: true, objectKey: true }
  }) : []).map(file => [file.id, file]));
  const project = (keys: Iterable<string>, prefix: string, allowed = new Set<string>()) => [...new Set(keys)].flatMap(id => {
    const file = files.get(id);
    if (!file || !(allowed.has(id) || file.objectKey.startsWith(prefix))) return [];
    const { originalName, mimeType, sizeBytes, contentSha256 } = file;
    return [{ id, originalName, mimeType, sizeBytes, contentSha256, downloadUrl: `/contract-drafts/${versionId}/simple/files/${id}` }];
  });
  return {
    qualificationFiles: project(qualificationIds, contractQualificationObjectPrefix(versionId)),
    counterpartyScans: project([...scanIds, ...formalIds], contractCounterpartyScanObjectPrefix(versionId), formalIds)
  };
}

export async function readSimpleWorkbenchForm(tx: Tx, contract: Contract, version: ContractVersion) {
  const [parties, terms] = await Promise.all([
    tx.contractPartySnapshot.findMany({
      where: { contractVersionId: version.id }, orderBy: [{ roleKey: "asc" }, { displayOrder: "asc" }]
    }),
    tx.paymentTermsVersion.findFirst({
      where: { contractVersionId: version.id }, orderBy: { versionNo: "desc" }, select: { originalText: true }
    })
  ]);
  return readSimpleForm({
    contract,
    version,
    parties,
    paymentText: resolveContractPaymentAgreementText(version, terms) ?? undefined
  });
}

export async function readSimpleWorkbenchData(tx: Tx, contract: Contract, version: ContractVersion) {
  const [form, files] = await Promise.all([
    readSimpleWorkbenchForm(tx, contract, version),
    readSimpleWorkbenchFiles(tx, version.id, version.draftData)
  ]);
  return {
    form, notionBill: normalizeNotionBill(recordValue(version.draftData)[NOTION_BILL_KEY], form.taxRatePercent), ...files,
    richBody: readRichBodyDocument(version.draftData)
  };
}
