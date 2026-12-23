// Explicit AST witnesses for Issue #560 TemporaryContractAdvance page actions.
//
// Every write action on TemporaryContractAdvanceListPage.vue and
// TemporaryContractAdvanceDetailPage.vue is backed by server-computed capability
// booleans returned by GET /temporary-contract-advances/create-options,
// GET /temporary-contract-advances/:advanceId, or GET /files/:fileId/download-ticket-capability,
// and independently enforced inside TemporaryContractAdvanceService / FileService.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const LIST_PAGE =
  "apps/web-admin/src/pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue";
const DETAIL_PAGE =
  "apps/web-admin/src/pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue";
const API = "apps/web-admin/src/api/temporary-contract-advance.api.ts";
const CONTROLLER =
  "services/api/src/temporary-contract-advance/temporary-contract-advance.controller.ts";
const SERVICE =
  "services/api/src/temporary-contract-advance/temporary-contract-advance.service.ts";

const CREATE_OPTIONS_READ = {
  apiFile: API,
  name: "fetchTemporaryContractAdvanceCreateOptions",
  routeKey: "GET /temporary-contract-advances/create-options",
  loader: "loadOptions",
  pin: "createOptions.value = await fetchTemporaryContractAdvanceCreateOptions();"
};

const DETAIL_READ = {
  apiFile: API,
  name: "fetchTemporaryContractAdvanceDetail",
  routeKey: "GET /temporary-contract-advances/:param",
  loader: "loadDetail",
  pin: "const data = await fetchTemporaryContractAdvanceDetail(advanceId.value);"
};

const ACTIONS = {
  "temporary-contract-advance.attachment.upload": {
    page: LIST_PAGE,
    route: "/待补合同暂付款",
    handler: "handleAttachmentUpload",
    capability: { kind: "server_boolean", source: "canCreateAny" },
    guardPin: "if (!canCreateAny.value || !files.length) return;",
    read: CREATE_OPTIONS_READ,
    wrapper: { apiFile: API, name: "uploadTemporaryContractAdvanceAttachment" },
    serverPins: [
      [CONTROLLER, '@Post("attachment-uploads")'],
      [CONTROLLER, 'canPerform("temporary_contract_advance.create", roles)']
    ]
  },
  "temporary-contract-advance.create": {
    page: LIST_PAGE,
    route: "/待补合同暂付款",
    handler: "submitCreate",
    capability: { kind: "server_boolean", source: "canCreateAny" },
    guardPin: "if (!canCreateAny.value) return;",
    read: CREATE_OPTIONS_READ,
    wrapper: { apiFile: API, name: "createTemporaryContractAdvance" },
    serverPins: [
      [CONTROLLER, "@Post()"],
      [SERVICE, 'canPerform("temporary_contract_advance.create", actorRoles)']
    ]
  },
  "temporary-contract-advance.revision-attachment.upload": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "handleReviseAttachmentUpload",
    capability: { kind: "server_boolean", source: "capabilities.canRevise" },
    guardPin: "if (!capabilities.value?.canRevise || !files.length || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "uploadTemporaryContractAdvanceAttachment" },
    serverPins: [
      [CONTROLLER, '@Post("attachment-uploads")'],
      [SERVICE, "canRevise:"]
    ]
  },
  "temporary-contract-advance.revise": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "submitRevision",
    capability: { kind: "server_boolean", source: "capabilities.canRevise" },
    guardPin: "if (!capabilities.value?.canRevise || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "reviseTemporaryContractAdvance" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/revision-submission")'],
      [SERVICE, 'current.status !== "returned_for_revision"']
    ]
  },
  "temporary-contract-advance.save-draft": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "saveDraftRevision",
    capability: { kind: "server_boolean", source: "capabilities.canRevise" },
    guardPin: "if (!capabilities.value?.canRevise || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "saveTemporaryContractAdvanceDraft" },
    serverPins: [
      [CONTROLLER, '@Patch(":advanceId/draft")'],
      [SERVICE, "saveDraft("]
    ]
  },
  "temporary-contract-advance.abandon": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "confirmAbandon",
    capability: { kind: "server_boolean", source: "capabilities.canAbandon" },
    guardPin: "if (!capabilities.value?.canAbandon || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "abandonTemporaryContractAdvance" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/abandonment")'],
      [SERVICE, 'if (current.status !== "draft" && current.status !== "returned_for_revision")']
    ]
  },
  "temporary-contract-advance.withdraw": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "handleWithdrawApproval",
    capability: { kind: "server_boolean", source: "approval.canWithdraw" },
    guardPin: "if (!item.value || !approval.value || !approval.value.canWithdraw) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "withdrawTemporaryContractAdvanceApproval" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/approval-withdrawal")'],
      [SERVICE, 'if (current.status !== "approval_pending")']
    ]
  },
  "temporary-contract-advance.approve": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "submitMainApproval",
    capability: { kind: "server_boolean", source: "approval.canApprove" },
    guardPin: "if (!item.value || !approval.value || !approval.value.canApprove) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "reviewTemporaryContractAdvanceApproval" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/approval")'],
      [SERVICE, "resolveApprovalReviewIdentity({"]
    ]
  },
  "temporary-contract-advance.voucher.upload": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "handleExecVoucherUpload",
    capability: { kind: "server_boolean", source: "capabilities.canExecute" },
    guardPin: "if (!capabilities.value?.canExecute || !first?.raw || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "uploadTemporaryContractAdvanceVoucher" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/voucher-uploads")'],
      [CONTROLLER, "if (!detail.capabilities.canExecute && !detail.capabilities.canRefund)"]
    ]
  },
  "temporary-contract-advance.refund-voucher.upload": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "handleRefundVoucherUpload",
    capability: { kind: "server_boolean", source: "capabilities.canRefund" },
    guardPin: "if (!capabilities.value?.canRefund || !first?.raw || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "uploadTemporaryContractAdvanceVoucher" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/voucher-uploads")'],
      [CONTROLLER, "if (!detail.capabilities.canExecute && !detail.capabilities.canRefund)"]
    ]
  },
  "temporary-contract-advance.execute": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "confirmRecordExecution",
    capability: { kind: "server_boolean", source: "capabilities.canExecute" },
    guardPin: "if (!capabilities.value?.canExecute || !item.value || !execVoucher.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "recordTemporaryContractAdvanceExecution" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/executions")'],
      [SERVICE, "assertPaymentExecutionAuthority(tx, {"]
    ]
  },
  "temporary-contract-advance.bind-contract": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "submitBindContract",
    capability: { kind: "server_boolean", source: "capabilities.canBindContract" },
    guardPin: "if (!capabilities.value?.canBindContract || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "bindTemporaryContractAdvanceToContract" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/contract-bindings")'],
      [SERVICE, 'canPerform("temporary_contract_advance.bind_contract", actorRoles)']
    ]
  },
  "temporary-contract-advance.refund": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "confirmRecordRefund",
    capability: { kind: "server_boolean", source: "capabilities.canRefund" },
    guardPin: "if (!capabilities.value?.canRefund || !item.value || !refundVoucher.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "recordTemporaryContractAdvanceRefund" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/refunds")'],
      [SERVICE, 'canPerform("temporary_contract_advance.refund", actorRoles)']
    ]
  },
  "temporary-contract-advance.expense-conversion.request": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "submitExpenseConversionRequest",
    capability: { kind: "server_boolean", source: "capabilities.canRequestExpenseConversion" },
    guardPin: "if (!capabilities.value?.canRequestExpenseConversion || !item.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "requestTemporaryContractAdvanceExpenseConversion" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/expense-conversions")'],
      [SERVICE, 'canPerform("temporary_contract_advance.convert_expense", actorRoles)']
    ]
  },
  "temporary-contract-advance.expense-conversion.approve": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "submitExpenseConversionApproval",
    capability: { kind: "server_boolean", source: "conv.approval.canApprove" },
    guardPin: "if (!item.value || !conv.approval || !conv.approval.canApprove) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "reviewTemporaryContractAdvanceExpenseConversion" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/expense-conversions/:conversionId/approval")'],
      [SERVICE, "resolveApprovalReviewIdentity({"]
    ]
  },
  "temporary-contract-advance.expense-conversion.withdraw": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "confirmExpenseWithdraw",
    capability: { kind: "server_boolean", source: "expenseWithdrawTarget.canWithdrawApproval" },
    guardPin: "if (!item.value || !expenseWithdrawTarget.value?.canWithdrawApproval || expenseDraftActionBusy.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "withdrawTemporaryContractAdvanceExpenseConversion" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/expense-conversions/:conversionId/withdrawal")'],
      [SERVICE, "withdrawExpenseConversion("]
    ]
  },
  "temporary-contract-advance.expense-conversion.save-draft": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "saveExpenseDraftEdit",
    capability: { kind: "server_boolean", source: "expenseDraftTarget.canEditDraft" },
    guardPin: "if (!item.value || !expenseDraftTarget.value?.canEditDraft || expenseDraftActionBusy.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "updateTemporaryContractAdvanceExpenseConversionDraft" },
    serverPins: [
      [CONTROLLER, '@Patch(":advanceId/expense-conversions/:conversionId/draft")'],
      [SERVICE, "updateExpenseConversionDraft("]
    ]
  },
  "temporary-contract-advance.expense-conversion.resubmit": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "resubmitExpenseDraftEdit",
    capability: { kind: "server_boolean", source: "expenseDraftTarget.canResubmit" },
    guardPin: "if (!item.value || !expenseDraftTarget.value?.canResubmit || expenseDraftActionBusy.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "resubmitTemporaryContractAdvanceExpenseConversion" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/expense-conversions/:conversionId/resubmission")'],
      [SERVICE, "resubmitExpenseConversion("]
    ]
  },
  "temporary-contract-advance.expense-conversion.abandon": {
    page: DETAIL_PAGE,
    route: "/待补合同暂付款/:advanceId",
    handler: "confirmExpenseAbandon",
    capability: { kind: "server_boolean", source: "expenseAbandonTarget.canAbandonDraft" },
    guardPin: "if (!item.value || !expenseAbandonTarget.value?.canAbandonDraft || expenseDraftActionBusy.value) return;",
    read: DETAIL_READ,
    wrapper: { apiFile: API, name: "abandonTemporaryContractAdvanceExpenseConversion" },
    serverPins: [
      [CONTROLLER, '@Post(":advanceId/expense-conversions/:conversionId/abandonment")'],
      [SERVICE, "abandonExpenseConversion("]
    ]
  }
};

export const TEMPORARY_CONTRACT_ADVANCE_PAGE_ACTION_IDS = new Set(Object.keys(ACTIONS));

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

export function proveTemporaryContractAdvancePageAction({ action, wrapper, context, syntax }) {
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

  const expectedId = syntax.wrapperIdentity(spec.wrapper.apiFile, spec.wrapper.name);
  if (syntax.wrapperIdentity(wrapper.apiFile, wrapper.name) !== expectedId) return null;
  if (
    action.wrappers.length !== 1 ||
    syntax.wrapperIdentity(action.wrappers[0].apiFile, action.wrappers[0].name) !== expectedId
  ) {
    return null;
  }

  const handlerNode = localDeclaration(context, spec.handler, syntax);
  if (!handlerNode || handlerNode.type !== "FunctionDeclaration") return null;
  if (syntax.importedWrapperCalls([handlerNode], wrapper, context).length !== 1) return null;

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
    if (syntax.importedWrapperCalls([loaderNode], spec.read, context).length !== 1) return null;
    if (!compact(pageSource).includes(compact(spec.read.pin))) return null;
  }

  for (const [filePath, pin] of spec.serverPins) {
    if (!compact(readRepoFile(filePath)).includes(compact(pin))) return null;
  }

  return {
    kind: "temporary_contract_advance_page_action",
    verified: true,
    capabilityWitness: true,
    capabilitySources: new Set([readIdentity]),
    capabilitySourceFile: spec.capabilitySourceFile ?? spec.page
  };
}
