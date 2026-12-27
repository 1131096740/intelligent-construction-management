// Explicit AST witnesses for Wave 3/4 row-capability-gated actions on list/panel
// endpoints whose GET payload exposes per-row capability booleans rather than a
// top-level page boolean:
//   - ProjectPublicCashCostAttributionPanel.vue (`GET /projects/:param/cost-attributions`)
//   - FundMovementPage.vue (`GET /fund-movements`)
//   - PaymentExecutionCorrectionRefundPanel.vue (`GET /payment-financial/payments/:param/corrections`)

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WEB = "apps/web-admin/src";

const COST_ATTR_PANEL = `${WEB}/pages/projects/components/ProjectPublicCashCostAttributionPanel.vue`;
const COST_ATTR_API = `${WEB}/api/cost-attribution.api.ts`;
const COST_ATTR_CONTROLLER =
  "services/api/src/operating-ledger/operating-cost-attribution.controller.ts";

const FUND_MOVEMENT_PAGE = `${WEB}/pages/fund-movements/FundMovementPage.vue`;
const FUND_MOVEMENT_API = `${WEB}/api/fund-movement.api.ts`;
const FUND_MOVEMENT_CONTROLLER =
  "services/api/src/fund-movement/fund-movement.controller.ts";

const PAYMENT_CORRECTION_PANEL = `${WEB}/pages/payments/components/PaymentExecutionCorrectionRefundPanel.vue`;
const PAYMENT_FINANCIAL_API = `${WEB}/api/payment-financial.api.ts`;
const PAYMENT_FINANCIAL_CONTROLLER =
  "services/api/src/payment/payment-financial.controller.ts";

const COST_ATTR_READ = {
  apiFile: COST_ATTR_API,
  name: "fetchCostAttributions",
  routeKey: "GET /projects/:param/cost-attributions"
};

const FUND_MOVEMENT_READ = {
  apiFile: FUND_MOVEMENT_API,
  name: "fetchFundMovements",
  routeKey: "GET /fund-movements"
};

const PAYMENT_CORRECTIONS_READ = {
  apiFile: PAYMENT_FINANCIAL_API,
  name: "fetchPaymentCorrections",
  routeKey: "GET /payment-financial/payments/:param/corrections"
};

const ACTIONS = {
  "cost-attribution.withdraw": {
    page: COST_ATTR_PANEL,
    route: "/项目经营",
    handler: "withdrawCostAttributionWithCapability",
    capability: { kind: "server_boolean", source: "target.canWithdraw" },
    guardPin: "const operationAllowed = Boolean(target?.canWithdraw);",
    read: COST_ATTR_READ,
    wrappers: [{ apiFile: COST_ATTR_API, name: "withdrawCostAttribution" }],
    serverPins: [[COST_ATTR_CONTROLLER, '@Post(":id/withdraw")']]
  },
  "cost-attribution.draft.update": {
    page: COST_ATTR_PANEL,
    route: "/项目经营",
    handler: "updateCostAttributionDraftWithCapability",
    capability: { kind: "server_boolean", source: "target.canEditDraft" },
    guardPin: "const operationAllowed = Boolean(target?.canEditDraft);",
    read: COST_ATTR_READ,
    wrappers: [{ apiFile: COST_ATTR_API, name: "updateCostAttributionDraft" }],
    serverPins: [[COST_ATTR_CONTROLLER, '@Patch(":id/draft")']]
  },
  "cost-attribution.draft.resubmit": {
    page: COST_ATTR_PANEL,
    route: "/项目经营",
    handler: "resubmitCostAttributionWithCapability",
    capability: { kind: "server_boolean", source: "target.canResubmit" },
    guardPin: "const operationAllowed = Boolean(target?.canResubmit);",
    read: COST_ATTR_READ,
    wrappers: [{ apiFile: COST_ATTR_API, name: "resubmitCostAttribution" }],
    serverPins: [[COST_ATTR_CONTROLLER, '@Post(":id/resubmit")']]
  },
  "cost-attribution.draft.abandon": {
    page: COST_ATTR_PANEL,
    route: "/项目经营",
    handler: "abandonCostAttributionWithCapability",
    capability: { kind: "server_boolean", source: "target.canAbandon" },
    guardPin: "const operationAllowed = Boolean(target?.canAbandon);",
    read: COST_ATTR_READ,
    wrappers: [{ apiFile: COST_ATTR_API, name: "abandonCostAttribution" }],
    serverPins: [[COST_ATTR_CONTROLLER, '@Post(":id/abandon")']]
  },
  "fund-movement.withdraw": {
    page: FUND_MOVEMENT_PAGE,
    route: "/资金移动工作台",
    handler: "withdrawFundMovementWithCapability",
    capability: { kind: "server_boolean", source: "target.canWithdraw" },
    guardPin: "const operationAllowed = Boolean(target?.canWithdraw);",
    read: FUND_MOVEMENT_READ,
    wrappers: [{ apiFile: FUND_MOVEMENT_API, name: "withdrawFundMovement" }],
    serverPins: [[FUND_MOVEMENT_CONTROLLER, '@Post(":movementId/withdraw")']]
  },
  "fund-movement.abandon": {
    page: FUND_MOVEMENT_PAGE,
    route: "/资金移动工作台",
    handler: "abandonFundMovementWithCapability",
    capability: { kind: "server_boolean", source: "target.canAbandon" },
    guardPin: "const operationAllowed = Boolean(target?.canAbandon);",
    read: FUND_MOVEMENT_READ,
    wrappers: [{ apiFile: FUND_MOVEMENT_API, name: "abandonFundMovement" }],
    serverPins: [[FUND_MOVEMENT_CONTROLLER, '@Post(":movementId/abandon")']]
  },
  "payment-financial.correction.withdraw": {
    page: PAYMENT_CORRECTION_PANEL,
    route: "/付款管理/:paymentId",
    handler: "withdrawPaymentCorrectionWithCapability",
    capability: { kind: "server_boolean", source: "correctionCapability.canWithdraw" },
    guardPin: "const operationAllowed = Boolean(correctionCapability?.canWithdraw);",
    read: PAYMENT_CORRECTIONS_READ,
    wrappers: [{ apiFile: PAYMENT_FINANCIAL_API, name: "withdrawPaymentCorrection" }],
    serverPins: [[PAYMENT_FINANCIAL_CONTROLLER, '@Post("corrections/:correctionId/withdraw")']]
  },
  "payment-financial.correction.draft.update": {
    page: PAYMENT_CORRECTION_PANEL,
    route: "/付款管理/:paymentId",
    handler: "updatePaymentCorrectionDraftWithCapability",
    capability: { kind: "server_boolean", source: "correctionCapability.canEditDraft" },
    guardPin: "const operationAllowed = Boolean(correctionCapability?.canEditDraft);",
    read: PAYMENT_CORRECTIONS_READ,
    wrappers: [{ apiFile: PAYMENT_FINANCIAL_API, name: "updatePaymentCorrectionDraft" }],
    serverPins: [[PAYMENT_FINANCIAL_CONTROLLER, '@Patch("corrections/:correctionId/draft")']]
  },
  "payment-financial.correction.draft.resubmit": {
    page: PAYMENT_CORRECTION_PANEL,
    route: "/付款管理/:paymentId",
    handler: "resubmitPaymentCorrectionWithCapability",
    capability: { kind: "server_boolean", source: "correctionCapability.canResubmit" },
    guardPin: "const operationAllowed = Boolean(correctionCapability?.canResubmit);",
    read: PAYMENT_CORRECTIONS_READ,
    wrappers: [{ apiFile: PAYMENT_FINANCIAL_API, name: "resubmitPaymentCorrection" }],
    serverPins: [[PAYMENT_FINANCIAL_CONTROLLER, '@Post("corrections/:correctionId/resubmit")']]
  },
  "payment-financial.correction.draft.abandon": {
    page: PAYMENT_CORRECTION_PANEL,
    route: "/付款管理/:paymentId",
    handler: "abandonPaymentCorrectionWithCapability",
    capability: { kind: "server_boolean", source: "correctionCapability.canAbandon" },
    guardPin: "const operationAllowed = Boolean(correctionCapability?.canAbandon);",
    read: PAYMENT_CORRECTIONS_READ,
    wrappers: [{ apiFile: PAYMENT_FINANCIAL_API, name: "abandonPaymentCorrection" }],
    serverPins: [[PAYMENT_FINANCIAL_CONTROLLER, '@Post("corrections/:correctionId/abandon")']]
  }
};

export const WAVE3_ROW_CAPABILITY_ACTION_IDS = new Set(Object.keys(ACTIONS));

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

export function proveWave3RowCapabilityAction({ action, wrapper, context, syntax }) {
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
    action.capability.source !== spec.capability.source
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
  if (syntax.importedWrapperCalls([handlerNode], wrapper, context).length !== 1) return null;
  if (syntax.importedWrapperCalls([handlerNode], spec.read, context).length !== 1) return null;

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

  for (const [filePath, pin] of spec.serverPins) {
    if (!compact(readRepoFile(filePath)).includes(compact(pin))) return null;
  }

  return {
    kind: "wave3_row_capability_action",
    verified: true,
    capabilityWitness: true,
    capabilitySources: new Set([readIdentity]),
    capabilitySourceFile: spec.page
  };
}
