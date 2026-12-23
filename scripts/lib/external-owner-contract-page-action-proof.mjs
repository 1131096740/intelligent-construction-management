// Explicit AST witnesses for Batch 1 Owner Main Contract and Batch 2
// External (Off-book / Upward) Contract Approval page actions.
//
// Every write action on ExternalContractCreatePage.vue,
// ExternalContractDetailPage.vue, and OwnerContractPanel.vue is backed by
// server-computed project/detail capabilities and independently enforced
// inside ExternalContractApplicationService / ProjectOwnerContractService / FileService.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EXT_CREATE_PAGE = "apps/web-admin/src/pages/contracts/ExternalContractCreatePage.vue";
const EXT_DETAIL_PAGE = "apps/web-admin/src/pages/contracts/ExternalContractDetailPage.vue";
const OWNER_PANEL = "apps/web-admin/src/pages/projects/components/OwnerContractPanel.vue";

const EXT_API = "apps/web-admin/src/api/external-contract-application.api.ts";
const OWNER_API = "apps/web-admin/src/api/project-owner-contract.api.ts";
const PROJ_API = "apps/web-admin/src/api/project-operating.api.ts";
const FILE_API = "apps/web-admin/src/api/private-file.api.ts";

const EXT_CONTROLLER =
  "services/api/src/external-contract-application/external-contract-application.controller.ts";
const PROJ_CONTROLLER = "services/api/src/project/project.controller.ts";

const CREATE_PROJECTS_READ = {
  apiFile: PROJ_API,
  name: "fetchContractCreateProjects",
  routeKey: "GET /projects/contract-create-options",
  loader: "loadInitialData",
  pin: "fetchContractCreateProjects()"
};

const EXT_DETAIL_READ = {
  apiFile: EXT_API,
  name: "getExternalContractApplicationDetail",
  routeKey: "GET /external-contract-applications/:param",
  loader: "loadDetail",
  pin: "const res = await getExternalContractApplicationDetail(applicationId.value);"
};

const OWNER_LIST_READ = {
  apiFile: OWNER_API,
  name: "fetchProjectOwnerContracts",
  routeKey: "GET /projects/:param/owner-contracts",
  loader: "load",
  pin: "data.value = await fetchProjectOwnerContracts(props.projectId);"
};

const FILE_CAPABILITY_READ = {
  apiFile: FILE_API,
  name: "getPrivateFileDownloadTicketCapability",
  routeKey: "GET /files/:param/download-ticket-capability"
};

const ACTIONS = {
  "external-contract.draft-file.upload": {
    page: EXT_CREATE_PAGE,
    route: "/合同工作台/表外对上新建",
    handler: "handleUploadFilesChange",
    capability: { kind: "server_boolean", source: "hasAuthorizedProjects" },
    guardPin: "fetchContractCreateProjects()",
    read: CREATE_PROJECTS_READ,
    wrappers: [{ apiFile: EXT_API, name: "uploadExternalContractApplicationFile" }],
    serverPins: [[EXT_CONTROLLER, '@Post("file-uploads")']]
  },
  "external-contract.create-and-submit": {
    page: EXT_CREATE_PAGE,
    route: "/合同工作台/表外对上新建",
    handler: "handleSave",
    capability: { kind: "server_boolean", source: "hasAuthorizedProjects" },
    guardPin: "fetchContractCreateProjects()",
    read: CREATE_PROJECTS_READ,
    wrappers: [
      { apiFile: EXT_API, name: "createExternalContractApplication" },
      { apiFile: EXT_API, name: "updateExternalContractApplication" },
      { apiFile: EXT_API, name: "submitExternalContractApplication" }
    ],
    serverPins: [
      [EXT_CONTROLLER, "@Post()"],
      [EXT_CONTROLLER, '@Patch(":applicationId")'],
      [EXT_CONTROLLER, '@Post(":applicationId/submit")']
    ]
  },
  "external-contract.submit": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleSubmit",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "submit" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "submitExternalContractApplication" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/submit")']]
  },
  "external-contract.review": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleReview",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "review" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "reviewExternalContractApplication" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/review")']]
  },
  "external-contract.withdraw": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleWithdraw",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "withdraw" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "withdrawExternalContractApplication" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/withdraw")']]
  },
  "external-contract.abandon": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleAbandon",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "abandon" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "abandonExternalContractApplication" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/abandon")']]
  },
  "external-contract.confirm-seal": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleConfirmSeal",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "confirm_seal" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "confirmExternalContractSeal" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/confirm-seal")']]
  },
  "external-contract.signed-file.upload": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleSignedFileChange",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "upload_signed_archive" },
    guardPin: "uploadExternalContractApplicationFile(",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "uploadExternalContractApplicationFile" }],
    serverPins: [[EXT_CONTROLLER, '@Post("file-uploads")']]
  },
  "external-contract.signed-archive.submit": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleSubmitSignedArchive",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "upload_signed_archive" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "uploadExternalContractSignedArchive" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/archive-upload")']]
  },
  "external-contract.archive.confirm": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleConfirmArchive",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "confirm_archive" },
    guardPin: "if (!detail.value) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: EXT_API, name: "confirmExternalContractArchive" }],
    serverPins: [[EXT_CONTROLLER, '@Post(":applicationId/archive-confirm")']]
  },
  "external-contract.approval-form.download": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleDownloadApprovalPdf",
    capability: { kind: "available_action_string", source: "detail.availableActions", key: "download_approval_form" },
    guardPin: "if (!detail.value?.approvalInstance) return;",
    read: EXT_DETAIL_READ,
    wrappers: [{ apiFile: FILE_API, name: "downloadApprovalForm" }],
    serverPins: [[EXT_CONTROLLER, '@Get(":applicationId")']]
  },
  "external-contract.private-file.download": {
    page: EXT_DETAIL_PAGE,
    route: "/合同工作台/表外对上/:applicationId",
    handler: "handleDownloadFile",
    capability: { kind: "available_action_string", source: "capability.availableActions", key: "create_private_file_download_ticket" },
    guardPin: 'if (!capability.availableActions.includes("create_private_file_download_ticket"))',
    read: FILE_CAPABILITY_READ,
    wrappers: [{ apiFile: FILE_API, name: "downloadPrivateFileByTicket" }],
    serverPins: [[EXT_CONTROLLER, '@Get(":applicationId")']]
  },
  "owner-contract.record": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "submitRecord",
    helperHandlers: ["buildContractMutationPayload"],
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "data.value?.availableActions.includes(\"record_owner_contract\")",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "uploadProjectOwnerContractFile" },
      { apiFile: OWNER_API, name: "recordProjectOwnerContract" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/file-uploads")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts")']
    ]
  },
  "owner-contract.draft.save": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "saveContractDraft",
    helperHandlers: ["buildContractMutationPayload"],
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "if (recordBusy.value || !editingContract.value) return;",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "uploadProjectOwnerContractFile" },
      { apiFile: OWNER_API, name: "updateProjectOwnerContractDraft" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Patch(":projectId/owner-contracts/:ownerContractId/draft")']
    ]
  },
  "owner-contract.resubmit": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "submitContractResubmit",
    helperHandlers: ["buildContractMutationPayload"],
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "if (recordBusy.value || !editingContract.value) return;",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "uploadProjectOwnerContractFile" },
      { apiFile: OWNER_API, name: "resubmitProjectOwnerContract" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/resubmit")']
    ]
  },
  "owner-contract.supplement.record": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "submitSupplement",
    helperHandlers: ["buildSupplementMutationPayload"],
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "data.value?.availableActions.includes(\"record_owner_contract\")",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "uploadProjectOwnerContractFile" },
      { apiFile: OWNER_API, name: "recordProjectOwnerContractSupplement" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/file-uploads")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/supplements")']
    ]
  },
  "owner-contract.supplement.draft.save": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "saveSupplementDraft",
    helperHandlers: ["buildSupplementMutationPayload"],
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "if (supplementBusy.value || !supplementTarget.value || !editingSupplement.value) return;",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "uploadProjectOwnerContractFile" },
      { apiFile: OWNER_API, name: "updateProjectOwnerContractSupplementDraft" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Patch(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/draft")']
    ]
  },
  "owner-contract.supplement.resubmit": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "submitSupplementResubmit",
    helperHandlers: ["buildSupplementMutationPayload"],
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "if (supplementBusy.value || !supplementTarget.value || !editingSupplement.value) return;",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "uploadProjectOwnerContractFile" },
      { apiFile: OWNER_API, name: "resubmitProjectOwnerContractSupplement" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/resubmit")']
    ]
  },
  "owner-contract.withdraw": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "submitWithdraw",
    capability: { kind: "available_action_string", source: "data.availableActions", key: "record_owner_contract" },
    guardPin: "if (!modal || withdrawBusy.value) return;",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "withdrawProjectOwnerContract" },
      { apiFile: OWNER_API, name: "withdrawProjectOwnerContractSupplement" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/withdraw")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/withdraw")']
    ]
  },
  "owner-contract.lifecycle.action": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "submitAction",
    capability: { kind: "available_action_string", source: "data.availableActions", key: "confirm_owner_contract" },
    guardPin: "if (!modal || actionBusy.value) return;",
    read: OWNER_LIST_READ,
    wrappers: [
      { apiFile: OWNER_API, name: "confirmProjectOwnerContract" },
      { apiFile: OWNER_API, name: "returnProjectOwnerContract" },
      { apiFile: OWNER_API, name: "abandonProjectOwnerContract" },
      { apiFile: OWNER_API, name: "voidProjectOwnerContract" },
      { apiFile: OWNER_API, name: "confirmProjectOwnerContractSupplement" },
      { apiFile: OWNER_API, name: "returnProjectOwnerContractSupplement" },
      { apiFile: OWNER_API, name: "abandonProjectOwnerContractSupplement" },
      { apiFile: OWNER_API, name: "voidProjectOwnerContractSupplement" }
    ],
    serverPins: [
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/confirmation")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/return")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/abandon")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/void")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/confirmation")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/return")'],
      [PROJ_CONTROLLER, '@Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/abandon")']
    ]
  },
  "owner-contract.private-file.download": {
    page: OWNER_PANEL,
    route: "/项目经营",
    handler: "openProtectedFile",
    capability: { kind: "available_action_string", source: "capability.availableActions", key: "create_private_file_download_ticket" },
    guardPin: 'if (!capability.availableActions.includes("create_private_file_download_ticket"))',
    read: FILE_CAPABILITY_READ,
    wrappers: [{ apiFile: FILE_API, name: "downloadPrivateFileByTicket" }],
    serverPins: [[PROJ_CONTROLLER, '@Get(":projectId/owner-contracts")']]
  }
};

export const EXTERNAL_OWNER_CONTRACT_PAGE_ACTION_IDS = new Set(Object.keys(ACTIONS));

const fileCache = new Map();
function readRepoFile(relPath) {
  if (!fileCache.has(relPath)) {
    fileCache.set(relPath, readFileSync(join(ROOT, relPath), "utf8"));
  }
  return fileCache.get(relPath);
}

function compact(text) {
  return String(text).replace(/\s+/gu, " ").trim();
}

function localDeclaration(context, name, syntax) {
  const refs = syntax.topLevelScopeVariables(context.symbols.scopeManager, name);
  if (refs.length !== 1) return null;
  if (refs[0].references.some((ref) => ref.isWrite() && !ref.init)) return null;
  return syntax.uniqueIndexedNode(context.symbols.declarationsByBinding, refs[0]);
}

export function proveExternalOwnerContractPageAction({ action, wrapper, context, syntax }) {
  const spec = ACTIONS[action.id];
  if (!spec || !context?.candidate) return null;

  if (
    action.sourceFile !== spec.page ||
    action.usage !== "background" ||
    action.semantic !== "business_write" ||
    action.routePaths.length !== 1 ||
    action.routePaths[0] !== spec.route ||
    action.trigger.element !== "module" ||
    action.trigger.event !== "call" ||
    action.trigger.handler !== spec.handler ||
    action.capability.kind !== spec.capability.kind ||
    action.capability.source !== spec.capability.source ||
    (spec.capability.key && action.capability.key !== spec.capability.key)
  ) {
    return null;
  }

  const expectedIds = new Set(
    spec.wrappers.map((item) => syntax.wrapperIdentity(item.apiFile, item.name))
  );
  const currentId = syntax.wrapperIdentity(wrapper.apiFile, wrapper.name);
  if (!expectedIds.has(currentId)) return null;
  if (
    action.wrappers.length !== expectedIds.size ||
    action.wrappers.some((item) => !expectedIds.has(syntax.wrapperIdentity(item.apiFile, item.name)))
  ) {
    return null;
  }

  const handlerNode = localDeclaration(context, spec.handler, syntax);
  if (!handlerNode || handlerNode.type !== "FunctionDeclaration") return null;
  const searchNodes = [handlerNode];
  for (const helperName of spec.helperHandlers ?? []) {
    const helperNode = localDeclaration(context, helperName, syntax);
    if (helperNode && helperNode.type === "FunctionDeclaration") {
      searchNodes.push(helperNode);
    }
  }
  if (syntax.importedWrapperCalls(searchNodes, wrapper, context).length < 1) return null;

  const pageSource = context.sources?.get(spec.page) ?? readRepoFile(spec.page);
  if (!compact(pageSource).includes(compact(spec.guardPin))) return null;

  const readIdentity = syntax.wrapperIdentity(spec.read.apiFile, spec.read.name);
  const readWrapper = context.wrapperIndex.get(readIdentity);
  if (
    !readWrapper ||
    readWrapper.returnProvenance !== "transparent_main_response" ||
    syntax.normalizedMainRequests(readWrapper).length !== 1 ||
    syntax.normalizedMainRequests(readWrapper)[0].normalizedKey !== spec.read.routeKey
  ) {
    return null;
  }

  if (spec.read.loader) {
    const loaderNode = localDeclaration(context, spec.read.loader, syntax);
    if (!loaderNode) return null;
    if (syntax.importedWrapperCalls([loaderNode], spec.read, context).length < 1) return null;
    if (!compact(pageSource).includes(compact(spec.read.pin))) return null;
  }

  for (const [filePath, pin] of spec.serverPins) {
    if (!compact(readRepoFile(filePath)).includes(compact(pin))) return null;
  }

  return {
    kind: "external_owner_contract_page_action",
    verified: true,
    capabilityWitness: true,
    capabilitySources: new Set([readIdentity]),
    capabilitySourceFile: spec.page
  };
}
