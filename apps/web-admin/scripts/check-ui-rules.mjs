#!/usr/bin/env node
/**
 * 建工智管前端 UI / 设计系统与业务语言硬门禁（零容忍红线 + 存量只减不增棘轮）。
 *
 * 用法：
 *   node scripts/check-ui-rules.mjs                  # 运行自检并校验全部零容忍项与存量棘轮
 *   node scripts/check-ui-rules.mjs --self-test      # 仅运行规则内置自检
 *   node scripts/check-ui-rules.mjs --strict-baseline # 同时要求基线无已消除的可收紧条目
 *   node scripts/check-ui-rules.mjs --update-baseline # 单向刷新基线（仅允许持平或下降，禁止放宽）
 *   node scripts/check-ui-rules.mjs --json           # 输出 JSON 结构化报告
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_SOURCE_DIR = path.join(ROOT, "src");
const DEFAULT_BASELINE_PATH = path.join(ROOT, "scripts/ui-rules-baseline.json");
const DESIGN_TOKENS_FILE = "src/app/design-tokens.css";

const OFFICIAL_MEDIA_BREAKPOINTS = new Set([767, 768, 1023, 1024, 1280, 1281]);

const LEGACY_TOKEN_ALIASES = [
  "--jg-bg-page",
  "--jg-bg-panel",
  "--jg-bg-muted",
  "--jg-bg-brand-soft",
  "--jg-bg-success-soft",
  "--jg-bg-warning-soft",
  "--jg-bg-danger-soft",
  "--jg-text-strong",
  "--jg-text-main",
  "--jg-text-subtle",
  "--jg-text-muted",
  "--jg-border",
  "--jg-brand",
  "--jg-success",
  "--jg-warning",
  "--jg-danger",
  "--jg-info",
  "--jg-font-page-title",
  "--jg-font-section-title",
  "--jg-font-subtitle",
  "--jg-font-stat",
  "--jg-font-body",
  "--jg-font-meta",
  "--jg-font-mini",
  "--jg-radius-sm",
  "--jg-radius-md",
  "--jg-radius-lg"
];
const LEGACY_TOKEN_ALIAS_RE = new RegExp(`var\\(\\s*(${LEGACY_TOKEN_ALIASES.join("|")})(?=\\s*[,)])`, "g");

const DEPRECATED_COMPONENTS = [
  "ActualPurchaseBatchPanel",
  "BusinessDetailHeader",
  "BusinessHelp",
  "BusinessPageHeader",
  "BusinessStatusText",
  "BusinessTableToolbar",
  "EmptyBusinessState",
  "JgActionBar",
  "JgApprovalTimeline",
  "MoneyInput",
  "YuanMoneyInput"
];

const RESPONSIVE_SKELETON_RE =
  /jg-responsive-(?:ledger|workspace|flow|review|detail)|<JgWorkbenchShell\b|<JgActionPageShell\b|<JgApprovalDetailShell\b|<JgFullscreenActionPage\b|<AuthPageShell\b/;

const STATIC_REFRESH_BUTTON_RE =
  /^刷新(?:数据|余额|台账|列表|进度|状态|明细|记录|分类数据|项目|共享待办|视图|看板)?$/;

const nativeControlPatterns = [
  { pattern: /<button\b/i, message: "使用 t-button，不要手写 button" },
  { pattern: /<input\b/i, message: "使用 TDesign 输入组件；原生文件输入必须加 ui-rules-ignore" },
  { pattern: /<select\b/i, message: "使用 t-select，不要手写 select" },
  { pattern: /<textarea\b/i, message: "使用 t-textarea，不要手写 textarea" },
  { pattern: /<table\b/i, message: "使用 t-table，不要手写 table" },
  { pattern: /<dialog\b/i, message: "使用 t-dialog，不要手写 dialog" }
];

const staticInlineStylePatterns = [
  { pattern: /\bstyle="[^"]*color\s*:/i, message: "禁止高风险内联颜色样式" },
  { pattern: /\bstyle="[^"]*background/i, message: "禁止高风险内联背景样式" },
  { pattern: /\bstyle="[^"]*font-size\s*:/i, message: "禁止高风险内联字号样式" },
  { pattern: /\bstyle="[^"]*border-radius\s*:/i, message: "禁止高风险内联圆角样式" },
  { pattern: /\bstyle="[^"]*box-shadow\s*:/i, message: "禁止高风险内联阴影样式" }
];

const DYNAMIC_VISUAL_STYLE_PROP_RE =
  /\b(?:color|background|backgroundColor|background-color|fontSize|font-size|borderRadius|border-radius|boxShadow|box-shadow)\b/;

const nativeConfirmationPatterns = [
  { pattern: /\bwindow\s*\.\s*confirm\s*\(/, message: "使用 SensitiveActionDialog，不要使用原生 confirm" },
  { pattern: /\bwindow\s*\.\s*prompt\s*\(/, message: "使用 TDesign 对话框，不要使用原生 prompt" }
];

const businessLanguageAllowlistedFiles = new Set(["src/api/error-message.ts"]);

const businessLanguagePatterns = [
  { pattern: /\bForbidden\b/, message: "用户可见文案不得出现 Forbidden，请改成中文业务原因和下一步" },
  {
    pattern: /Invalid status transition/i,
    message: "用户可见文案不得出现 Invalid status transition，请说明当前单据为什么不能办理"
  },
  {
    pattern: /contractVersionId required/i,
    message: "用户可见文案不得出现 contractVersionId required，请改为合同版本等中文业务名称"
  },
  {
    pattern: /Missing required project role/i,
    message: "用户可见文案不得出现 Missing required project role，请说明缺少哪个项目岗位权限"
  },
  {
    pattern: /Failed to fetch/i,
    message: "用户可见文案不得出现 Failed to fetch，请改为网络连接失败和下一步建议"
  },
  { pattern: /\bsnapshot\b/i, message: "用户可见文案不得出现 snapshot，请改为审批稿" },
  { pattern: /\bworkflow\b/i, message: "用户可见文案不得出现 workflow，请改为审批进度" },
  { pattern: /\bforceSave\b/i, message: "用户可见文案不得出现 forceSave，请改为保存当前正文" },
  { pattern: /\bbillItem\b/i, message: "用户可见文案不得出现 billItem，请改为合同清单项" },
  { pattern: /草稿 DRAFT/, message: "用户可见制品不得出现英文草稿标记" },
  { pattern: /文件 revision/i, message: "用户可见制品不得出现英文版本字段" },
  { pattern: /后台金额\(分\)/, message: "用户可见制品不得暴露后台金额分值" },
  { pattern: /__系统清单项标识/, message: "用户可见制品不得包含隐藏系统标识列" }
];

const p0BusinessLanguageFiles = new Set([
  "src/pages/home/HomePage.vue",
  "src/pages/payments/PaymentListPage.vue",
  "src/pages/payments/payment-list.config.ts",
  "src/pages/payments/PaymentWorkbenchPage.vue",
  "src/pages/payments/PaymentDetailPage.vue",
  "src/pages/settlements/SettlementListPage.vue",
  "src/pages/settlements/settlement-list.config.ts",
  "src/pages/settlements/SettlementDetailPage.vue",
  "src/pages/settlements/settlement-detail.config.ts",
  "src/pages/contracts/ContractListPage.vue",
  "src/pages/contracts/contract-list.config.ts",
  "src/pages/contracts/ContractDetailPage.vue",
  "src/pages/contracts/contract-detail.config.ts",
  "src/pages/spot-procurement/SpotProcurementWorkbenchPage.vue",
  "src/pages/spot-procurement/SpotProcurementDetailPage.vue",
  "src/pages/spot-procurement/SpotProcurementPaymentDetailPage.vue",
  "src/pages/spot-procurement/components/ProcurementLineEditor.vue",
  "src/pages/spot-procurement/components/ProcurementStatusSummary.vue",
  "src/pages/spot-procurement/components/PaymentCompositionCard.vue",
  "src/components/PaymentConfirmationSummary.vue"
]);

const p0BusinessLanguagePatterns = [
  { pattern: /读取付款预览/, message: "P0 用户文案应使用校验可付款额度" },
  { pattern: /当前系统未提供/, message: "P0 缺失值应使用中性占位并集中说明" },
  { pattern: /(?:后端|前端|读模型|API\s*约束)/i, message: "P0 用户文案不得暴露实现术语" },
  { pattern: /\b(?:limit|offset|total)\b/i, message: "P0 用户文案不得暴露分页参数" }
];

// Explicit scroll-owner governance for pages with strict typed layout checks.
// In addition, EVERY src/pages/**/*Page.vue is now governed site-wide by
// pagesMissingResponsiveSkeleton ratchet (new pages without a skeleton fail immediately).
const responsiveGovernedFiles = new Map([
  ["src/pages/contract-templates/LayoutTemplateEditorPage.vue", "workspace"],
  ["src/pages/contracts/ContractTakeoverPage.vue", "workspace"],
  ["src/pages/contracts/ContractWorkbenchPage.vue", "workspace"],
  ["src/pages/approval-center/ApprovalCenterPage.vue", "ledger"],
  ["src/pages/archives/ArchiveListPage.vue", "ledger"],
  ["src/pages/audit/AuditLogPage.vue", "ledger"],
  ["src/pages/business-parties/BusinessPartyEditorPage.vue", "flow"],
  ["src/pages/business-parties/BusinessPartyListPage.vue", "ledger"],
  ["src/pages/company-entities/CompanyEntityListPage.vue", "ledger"],
  ["src/pages/delegations/DelegationListPage.vue", "ledger"],
  ["src/pages/organization/OrganizationManagementPage.vue", "workspace"],
  ["src/pages/projects/ProjectExpenseApprovalDetailPage.vue", "detail"],
  ["src/pages/projects/ProjectOperatingOverviewPage.vue", "detail"],
  ["src/pages/projects/ProjectRosterPage.vue", "ledger"],
  ["src/pages/search/GlobalSearchPage.vue", "ledger"],
  ["src/pages/settlement-templates/SettlementTemplateEditorPage.vue", "workspace"],
  ["src/pages/settlement-templates/SettlementTemplateListPage.vue", "ledger"],
  ["src/pages/payments/PaymentListPage.vue", "ledger"],
  ["src/pages/spot-procurement/SpotProcurementWorkbenchPage.vue", "ledger"],
  ["src/pages/general-procurement/GeneralProcurementWorkbenchPage.vue", "ledger"],
  ["src/pages/expense-claims/ExpenseClaimWorkbenchPage.vue", "ledger"],
  ["src/pages/settings/SettingsPage.vue", "flow"]
]);

const responsiveRootClassByType = {
  ledger: "jg-responsive-ledger",
  workspace: "jg-responsive-workspace",
  flow: "jg-responsive-flow",
  review: "jg-responsive-review",
  detail: "jg-responsive-detail"
};

function relativePath(filePath, rootDir = ROOT) {
  return path.relative(rootDir, filePath).split(path.sep).join("/");
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

function maskHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, " "));
}

function extractTemplateBlockWithOffset(source) {
  const match = source.match(/<template[^>]*>([\s\S]*)<\/template>/i);
  if (!match || typeof match.index !== "number") {
    return { content: "", offset: 0 };
  }
  const openTagEnd = match[0].indexOf(">");
  return {
    content: match[1],
    offset: match.index + openTagEnd + 1
  };
}

function extractTemplateBlock(source) {
  return extractTemplateBlockWithOffset(source).content;
}

function lineNumberAt(source, offset) {
  let line = 1;
  const end = Math.max(0, Math.min(offset, source.length));
  for (let i = 0; i < end; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

const MAX_BUSINESS_OVERLAY_Z_INDEX = 2600;

const highZIndexOverlayAllowlistedFiles = new Set([
  // 锁屏遮罩层允许高于屏幕水印层（2600），防止无人值守时业务弹窗或水印误压锁屏。
  "src/components/JgIdleLockDialog.vue"
]);

const hardcodedFontFamilyAllowlistedFiles = new Set([
  "src/app/design-tokens.css",
  "src/app/fonts.css",
  "src/pages/contracts/workbench/ContractWordEditor.vue",
  "src/pages/contracts/components/ContractCounterpartyStatementDialog.vue",
  "src/components/JgSignaturePanel.vue",
  "src/styles/print.css"
]);

const unsafeCurrencyConcatAllowlistedFiles = new Set([
  "src/lib/money.ts",
  "src/components/jg-amount.config.ts"
]);

const hardcodedFontWeightAllowlistedFiles = new Set([
  "src/app/design-tokens.css",
  "src/app/fonts.css",
  "src/pages/contracts/workbench/ContractWordEditor.vue"
]);

const hardcodedLineHeightAllowlistedFiles = new Set([
  "src/app/design-tokens.css",
  "src/pages/contracts/workbench/ContractWordEditor.vue",
  "src/styles/print.css"
]);

const hardcodedLetterSpacingAllowlistedFiles = new Set([
  "src/app/design-tokens.css",
  "src/pages/contracts/components/ContractCounterpartyStatementDialog.vue",
  "src/components/JgSignaturePanel.vue",
  "src/styles/print.css"
]);

function stripNonTemplateComments(source) {
  return source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

export function findExternalFontUrlViolations(filePath, source, rootDir = ROOT) {
  const relative = relativePath(filePath, rootDir);
  const isHtml = relative.endsWith(".html");
  const isVue = relative.endsWith(".vue");
  const isCss = relative.endsWith(".css");
  if (!isHtml && !isVue && !isCss) return [];

  const cleanHtml = isHtml
    ? stripHtmlComments(source)
    : isVue
      ? stripHtmlComments(extractTemplateBlock(source))
      : "";
  const cleanStyle = isHtml
    ? stripCssComments(
        [...cleanHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n")
      )
    : stripCssComments(extractStyleBlocks(relative, source));

  const violations = [];
  const addOnce = (message) => {
    if (!violations.some((v) => v.message === message)) {
      violations.push({ file: relative, message });
    }
  };

  const combined = `${cleanHtml}\n${cleanStyle}`;
  if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(combined)) {
    addOnce("禁止引用 Google Fonts 外部字体 URL（生产 Nginx 强制 font-src 'self' data:）");
  }

  if (/@import\s+(?:url\(\s*)?["']?\s*(?:https?:)?\/\//i.test(cleanStyle)) {
    addOnce("禁止通过 @import 引入外部 http(s) 样式或字体资源");
  }

  for (const faceMatch of cleanStyle.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(faceMatch[1])) {
      addOnce("禁止 @font-face 引用外部 http(s) 字体 URL，请使用本地自托管资源");
      break;
    }
  }

  if (/url\(\s*["']?\s*(?:https?:)?\/\/[^)"']+\.(?:woff2?|ttf|otf|eot)(?:[?#][^)"']*)?["']?\s*\)/i.test(cleanStyle)) {
    addOnce("禁止在样式中引用外部 http(s) 字体文件 URL");
  }

  if (cleanHtml) {
    for (const linkMatch of cleanHtml.matchAll(/<link\b[^>]*>/gi)) {
      const tag = linkMatch[0];
      const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
      if (!/^(?:https?:)?\/\//i.test(href)) continue;
      const isFontLink =
        /\bas\s*=\s*(?:"font"|'font')/i.test(tag) ||
        /(?:fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|fonts\.bunny\.net)/i.test(href) ||
        /\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/i.test(href);
      if (isFontLink) {
        addOnce(`禁止通过 <link> 引入外部字体 URL（检测到 ${href}）`);
      }
    }
  }

  return violations;
}

function hasExplicitValidAttach(tag) {
  const match = tag.match(/\s(:|v-bind:)?attach\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (!match) return false;
  const isDynamic = Boolean(match[1]);
  const rawValue = (match[2] ?? match[3] ?? "").trim();
  if (!rawValue) return false;
  if (isDynamic) {
    return !/^(?:false|null|undefined|""|''|``|0)$/i.test(rawValue);
  }
  return !/^(?:false|null|undefined)$/i.test(rawValue);
}

function extractStyleBlocks(relative, source) {
  if (relative.endsWith(".css")) return source;
  return [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");
}

function extractScriptBlocks(relative, source) {
  if (!relative.endsWith(".vue")) return source;
  return [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join("\n");
}

function hasNearbyIgnoreDirective(source, matchIndex, directive, radius = 2) {
  const lines = source.split(/\r?\n/);
  let cursor = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const nextCursor = cursor + lines[index].length + 1;
    if (matchIndex < nextCursor) {
      const start = Math.max(0, index - radius);
      const end = Math.min(lines.length - 1, index + radius);
      for (let lineIndex = start; lineIndex <= end; lineIndex += 1) {
        if (lines[lineIndex].includes(directive)) {
          return true;
        }
      }
      return false;
    }
    cursor = nextCursor;
  }

  return false;
}

function hasDisallowedNativeInput(source) {
  const inputPattern = /<input\b[^>]*>/gi;
  let match;

  while ((match = inputPattern.exec(source)) !== null) {
    const inputTag = match[0];
    const isFileInput = /type\s*=\s*["']file["']/i.test(inputTag);
    if (isFileInput && hasNearbyIgnoreDirective(source, match.index, "ui-rules-ignore: native-file-input", 1)) {
      continue;
    }
    return true;
  }

  return false;
}

export function findResponsiveRuleViolations(relative, source, type = responsiveGovernedFiles.get(relative)) {
  if (!type) return [];

  const violations = [];
  const rootClass = responsiveRootClassByType[type];
  const style = stripCssComments(extractStyleBlocks(relative, source));

  if (!rootClass || !source.includes(rootClass)) {
    violations.push({ file: relative, message: `响应式页面必须接入 ${rootClass ?? "已登记的页面类型"}` });
  }
  if (type === "ledger" && /<t-table\b/i.test(source) && !source.includes("jg-table-region")) {
    violations.push({ file: relative, message: "台账页必须由 jg-table-region 承担表格横向滚动" });
  }
  if (
    type === "workspace" &&
    !source.includes("jg-workspace-scroll") &&
    !source.includes('data-jg-scroll-owner="child"')
  ) {
    violations.push({
      file: relative,
      message: "专业工作区必须声明本级 jg-workspace-scroll 或显式委托给子工作区"
    });
  }
  if (/\b100vw\b/.test(source)) {
    violations.push({ file: relative, message: "后台响应式页面禁止使用 100vw 撑宽内容区" });
  }
  if (/overflow-x\s*:\s*(?:auto|scroll)/i.test(style)) {
    violations.push({ file: relative, message: "页面不得自行声明横向滚动，请使用共享表格或工作区滚动类" });
  }
  if (/min-width\s*:\s*(?:[89]\d{2}|[1-9]\d{3,})px/i.test(style)) {
    violations.push({ file: relative, message: "大型最小宽度必须来自响应式 Design Token 或共享类" });
  }

  return violations;
}

export function findUiRuleViolations(filePath, source, rootDir = ROOT) {
  const relative = relativePath(filePath, rootDir);
  const externalFontViolations = findExternalFontUrlViolations(filePath, source, rootDir);
  const responsiveViolations = findResponsiveRuleViolations(relative, source);
  if (relative === DESIGN_TOKENS_FILE) return [...externalFontViolations, ...responsiveViolations];

  const violations = [...externalFontViolations];
  const isVue = relative.endsWith(".vue");
  const { content: rawTemplate, offset: templateOffset } = isVue
    ? extractTemplateBlockWithOffset(source)
    : { content: "", offset: 0 };
  const cleanTemplate = stripHtmlComments(rawTemplate);
  const maskedTemplate = maskHtmlComments(rawTemplate);
  const cleanStyle = stripCssComments(extractStyleBlocks(relative, source));

  // 1. 原生表单/表格/对话框控件零容忍（保留 ui-rules-ignore: native-file-input 豁免）
  if (hasDisallowedNativeInput(source)) {
    violations.push({ file: relative, message: nativeControlPatterns[1].message });
  }
  const controlCheckTarget = isVue ? cleanTemplate : source;
  for (const rule of [nativeControlPatterns[0], ...nativeControlPatterns.slice(2)]) {
    if (rule.pattern.test(controlCheckTarget)) {
      violations.push({ file: relative, message: rule.message });
    }
  }

  // 2. 硬编码颜色零容忍（hex / rgb / rgba）
  const colorTarget = isVue ? `${cleanTemplate}\n${cleanStyle}` : cleanStyle;
  if (/#[0-9a-fA-F]{3,8}\b/.test(colorTarget) || /\brgba?\s*\(/i.test(colorTarget)) {
    violations.push({ file: relative, message: "颜色必须来自设计 token" });
  }

  // 3. 卡片 hover-shadow / shadow 零容忍 + <t-form @submit.prevent> 零容忍
  if (isVue) {
    const tCardTags = cleanTemplate.matchAll(/<t-card\b[^>]*>/gi);
    for (const match of tCardTags) {
      if (/(?:\s|:)hover-shadow(?:\s*=|\s|\/?>)|(?:\s|:)shadow(?:\s*=|\s|\/?>)/i.test(match[0])) {
        violations.push({
          file: relative,
          message: "卡片禁止使用 hover-shadow 或 shadow 投影属性，请保持平整 1px 边框"
        });
        break;
      }
    }
    const tFormTags = cleanTemplate.matchAll(/<t-form\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi);
    for (const match of tFormTags) {
      if (/\s(?:@|v-on:)submit\.prevent(?:\s*=|\s|\/?>)/i.test(match[0])) {
        violations.push({
          file: relative,
          message: "禁止在 <t-form> 上使用 @submit.prevent（会导致按钮失效或回车崩溃），请改用 @submit=\"handler\""
        });
        break;
      }
    }
    const tTagTags = cleanTemplate.matchAll(/<t-tag\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi);
    for (const match of tTagTags) {
      const tag = match[0];
      const staticTheme = tag.match(/\stheme\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const staticThemeVal = (staticTheme?.[1] ?? staticTheme?.[2] ?? "").toLowerCase();
      const hasBoundTheme = /\s(?::|v-bind:)theme\s*=/i.test(tag);
      const staticVariant = tag.match(/\svariant\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const staticVariantVal = (staticVariant?.[1] ?? staticVariant?.[2] ?? "").toLowerCase();
      const hasBoundVariant = /\s(?::|v-bind:)variant\s*=/i.test(tag);
      const isSemanticStaticTheme = ["primary", "success", "warning", "danger"].includes(staticThemeVal);
      const isSolidDarkVariant = staticVariantVal === "dark";
      const isMissingVariantOnSemanticTheme =
        (isSemanticStaticTheme || hasBoundTheme) && !staticVariant && !hasBoundVariant;
      if (isSolidDarkVariant || isMissingVariantOnSemanticTheme) {
        violations.push({
          file: relative,
          message:
            '禁止业务页面裸用实心深色 <t-tag theme="primary|success|warning|danger">，请显式设置 variant="light" / "light-outline" / "outline" 或改用 <JgStatusTag>'
        });
        break;
      }
    }
  }

  // 4. 硬编码 box-shadow 零容忍（允许 none/inherit/initial/unset 与 var(--jg-shadow-*)）
  for (const match of cleanStyle.matchAll(/\bbox-shadow\s*:\s*([^;}\n]+)/gi)) {
    const value = match[1].trim().replace(/\s*!important\s*$/i, "");
    const isKeyword = /^(?:none|inherit|initial|unset)$/i.test(value);
    const isShadowToken = /^var\(\s*--jg-shadow-[a-z0-9-]+(?:\s*,[^)]+)?\)$/i.test(value);
    if (!isKeyword && !isShadowToken) {
      violations.push({ file: relative, message: "阴影必须来自设计 token" });
      break;
    }
  }

  // 5. <11px 字号零容忍
  for (const match of cleanStyle.matchAll(/\bfont-size\s*:\s*(\d+(?:\.\d+)?)px\b/gi)) {
    if (Number(match[1]) < 11) {
      violations.push({
        file: relative,
        message: `禁止小于 11px 的字号（检测到 ${match[0]}），最小字号请使用 var(--jg-font-size-mini)`
      });
      break;
    }
  }

  // 6. >4px 圆角零容忍（合法圆点/头像/胶囊 50% / >=900px 如 999px/9999px 与 Token 精准豁免）
  for (const match of cleanStyle.matchAll(/\bborder-radius\s*:\s*([^;}\n]+)/gi)) {
    const pxValues = [...match[1].matchAll(/(\d+(?:\.\d+)?)px\b/gi)].map((m) => Number(m[1]));
    if (pxValues.some((n) => n > 4 && n < 900)) {
      violations.push({
        file: relative,
        message: `禁止大于 4px 的软塌圆角（检测到 ${match[0]}），请使用 var(--jg-radius-*)（圆点/胶囊允许 50% 或 999px）`
      });
      break;
    }
  }

  // 7. .filter-field--keyword 设 flex: 1 但缺 max-width 零容忍
  for (const match of cleanStyle.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
    const selector = match[1];
    const body = match[2];
    if (
      /\.filter-field--keyword\b/.test(selector) &&
      /\bflex\s*:\s*1\b/i.test(body) &&
      !/\bmax-width\s*:/i.test(body)
    ) {
      violations.push({
        file: relative,
        message: ".filter-field--keyword 禁止在不设 max-width 的情况下使用 flex: 1，请使用 var(--jg-layout-filter-keyword-width) 约束宽度"
      });
      break;
    }
  }

  // 8. 静态 style="..." 与动态 :style="..." 视觉内联零容忍（豁免纯动态布局/宽度/进度/变换/CSS 变量）
  if (isVue) {
    for (const rule of staticInlineStylePatterns) {
      if (rule.pattern.test(cleanTemplate)) {
        violations.push({ file: relative, message: rule.message });
      }
    }
    const dynStyleMatches = [
      ...cleanTemplate.matchAll(/(?::|v-bind:)style\s*=\s*"([^"]*)"/gi),
      ...cleanTemplate.matchAll(/(?::|v-bind:)style\s*=\s*'([^']*)'/gi)
    ];
    for (const match of dynStyleMatches) {
      if (DYNAMIC_VISUAL_STYLE_PROP_RE.test(match[1])) {
        violations.push({
          file: relative,
          message: "禁止在 :style 中内联颜色/背景/字号/圆角/阴影等视觉属性，仅允许动态布局/宽度/进度/transform/CSS变量"
        });
        break;
      }
    }
  }

  // 9. 静态「刷新」按钮零容忍（豁免 async-status-poll 显式注解与错误页重载/外部异步状态回查）
  if (isVue && rawTemplate) {
    const templateOffset = source.indexOf(rawTemplate);
    const btnPattern = /<t-button\b[^>]*>([\s\S]*?)<\/t-button>/gi;
    let btnMatch;
    while ((btnMatch = btnPattern.exec(rawTemplate)) !== null) {
      const strippedText = stripHtmlComments(btnMatch[1])
        .replace(/\{\{[\s\S]*?\}\}/g, "")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!STATIC_REFRESH_BUTTON_RE.test(strippedText)) continue;
      const absolutePos = templateOffset >= 0 ? templateOffset + btnMatch.index : btnMatch.index;
      if (hasNearbyIgnoreDirective(source, absolutePos, "ui-rules-ignore: async-status-poll", 2)) {
        continue;
      }
      violations.push({
        file: relative,
        message: `禁止静态「${strippedText}」按钮，页面应自动同步最新数据而非要求用户手动刷新`
      });
      break;
    }
  }

  // 10. 全站禁止自定义渐变、未授权动画与脱离动效 Token 的 transition
  if (/(?:linear|radial)-gradient\s*\(/i.test(cleanStyle)) {
    violations.push({
      file: relative,
      message: "禁止自定义渐变，请使用设计系统纯色或 --jg-shadow-scroll-* Token"
    });
  }
  for (const match of cleanStyle.matchAll(/\banimation\s*:\s*([^;}\n]+)/gi)) {
    if (!/^(?:none|inherit|initial|unset)$/i.test(match[1].trim())) {
      violations.push({ file: relative, message: "禁止自定义 CSS animation 动画" });
      break;
    }
  }
  for (const match of cleanStyle.matchAll(/\btransition\s*:\s*([^;}\n]+)/gi)) {
    const val = match[1].trim();
    const isKeyword = /^(?:none|inherit|initial|unset)$/i.test(val);
    const usesApprovedToken = /var\(\s*--jg-(?:duration|transition)-(?:fast|base|slow)\s*\)/.test(val);
    if (!isKeyword && !usesApprovedToken) {
      violations.push({
        file: relative,
        message: "transition 必须使用 --jg-duration-fast/base/slow 或 --jg-transition-fast/base/slow 动效 Token"
      });
      break;
    }
  }

  // 11. 规则 A（零容忍）：全部 <t-dialog> 与 <t-drawer> 必须显式设置 attach="body"（或非空 :attach），防止移动端 iOS 滚动容器裁切与顶/底栏遮挡
  if (isVue && maskedTemplate) {
    const overlayTagRe = /<(t-dialog|t-drawer)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
    for (const match of maskedTemplate.matchAll(overlayTagRe)) {
      if (!hasExplicitValidAttach(match[0])) {
        const tagName = match[1].toLowerCase();
        const line = lineNumberAt(source, templateOffset + (match.index ?? 0));
        violations.push({
          file: relative,
          message: `第 ${line} 行 <${tagName}> 必须显式设置 attach="body"（防止移动端被滚动容器裁切或被顶/底栏遮挡）`
        });
      }
    }
  }

  // 12. 规则 B（零容忍）：禁止在 CSS/Vue 样式中误写 TDesign 不存在的死选择器 .t-dialog--full-screen
  const deadFullscreenMatches = [...cleanStyle.matchAll(/\.t-dialog--full-screen(?![a-zA-Z0-9_-])/g)];
  if (deadFullscreenMatches.length > 0) {
    violations.push({
      file: relative,
      message: `禁止使用不存在的 TDesign 死选择器 .t-dialog--full-screen（检测到 ${deadFullscreenMatches.length} 处），请改用 .t-dialog__fullscreen / .t-dialog__position_fullscreen`
    });
  }

  // 13. 规则 C（零容忍）：禁止在模板中将 :z-index 写死大于 2600 越过水印与锁屏层（仅白名单锁屏组件例外）
  if (isVue && maskedTemplate && !highZIndexOverlayAllowlistedFiles.has(relative)) {
    const openTagRe = /<[a-zA-Z][\w:-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/g;
    for (const tagMatch of maskedTemplate.matchAll(openTagRe)) {
      const zRe = /\s(?::|v-bind:)?z-?[iI]ndex\s*=\s*(?:"\s*(\d+)\s*"|'\s*(\d+)\s*')/g;
      for (const zMatch of tagMatch[0].matchAll(zRe)) {
        const zValue = Number(zMatch[1] ?? zMatch[2]);
        if (zValue > MAX_BUSINESS_OVERLAY_Z_INDEX) {
          const line = lineNumberAt(source, templateOffset + (tagMatch.index ?? 0) + (zMatch.index ?? 0));
          violations.push({
            file: relative,
            message: `第 ${line} 行禁止将 :z-index 写死大于 ${MAX_BUSINESS_OVERLAY_Z_INDEX}（检测到 ${zValue}），会越过水印（2600）与锁屏层（2700）；业务确认框请使用 <= 2600（推荐 2560）`
          });
        }
      }
    }
  }

  // 14. 排版零容忍：禁止白名单外页面/组件硬编码 font-family（必须走 --jg-font-family-sans / mono）
  if (!hardcodedFontFamilyAllowlistedFiles.has(relative)) {
    for (const match of cleanStyle.matchAll(/(?<![-\w])font-family\s*:\s*([^;}\n]+)/gi)) {
      const val = match[1].trim().replace(/\s*!important\s*$/i, "");
      const isKeyword = /^(?:inherit|initial|unset|revert)$/i.test(val);
      const isToken = /^var\(\s*--jg-font-family-[a-z0-9-]+(?:\s*,[^)]+)?\)$/i.test(val);
      if (!isKeyword && !isToken) {
        violations.push({
          file: relative,
          message: `禁止硬编码 font-family（检测到 ${match[0].trim()}），请使用 var(--jg-font-family-sans) 或 var(--jg-font-family-mono)`
        });
        break;
      }
    }
  }

  // 15. 排版零容忍：禁止高危断行 word-break: break-all（防金额/单号/文件名腰斩）
  const breakAllMatches = [...cleanStyle.matchAll(/(?<![-\w])word-break\s*:\s*break-all\b/gi)];
  if (breakAllMatches.length > 0) {
    violations.push({
      file: relative,
      message: `禁止高危断行 word-break: break-all（检测到 ${breakAllMatches.length} 处，防金额/单号腰斩，请改用 overflow-wrap: break-word / anywhere 或单行省略）`
    });
  }

  return [...violations, ...responsiveViolations];
}

export function findNativeConfirmationViolations(filePath, source, rootDir = ROOT) {
  const relative = relativePath(filePath, rootDir);
  return nativeConfirmationPatterns.flatMap((rule) =>
    rule.pattern.test(source) ? [{ file: relative, message: rule.message }] : []
  );
}

function visibleTemplateText(source) {
  const match = source.match(/<template[^>]*>([\s\S]*?)<\/template>/i);
  if (!match) return "";

  return match[1]
    .replace(/{{[\s\S]*?}}/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
}

function selectedTemplateAttributes(source) {
  const match = source.match(/<template[^>]*>([\s\S]*?)<\/template>/i);
  if (!match) return [];

  const values = [];
  const attrPattern =
    /\b(?:aria-label|content|description|label|message|placeholder|title)\s*=\s*"([^"]*)"/gi;
  let attr;
  while ((attr = attrPattern.exec(match[1])) !== null) {
    values.push(attr[1]);
  }
  return values;
}

function scriptUserFacingStrings(relative, source) {
  if (!/(\.config\.ts|\.vue)$/.test(relative)) return [];

  const script = relative.endsWith(".vue")
    ? source.match(/<script[^>]*>([\s\S]*?)<\/script>/i)?.[1] ?? ""
    : source;
  const values = [];
  const stringPattern = /(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  let stringLiteral;

  while ((stringLiteral = stringPattern.exec(script)) !== null) {
    values.push(stringLiteral[2]);
  }

  return values;
}

export function findBusinessLanguageViolations(filePath, source, rootDir = ROOT) {
  const relative = relativePath(filePath, rootDir);
  if (businessLanguageAllowlistedFiles.has(relative) || /\.test\.ts$/.test(relative)) return [];

  const candidates = relative.endsWith(".vue")
    ? [visibleTemplateText(source), ...selectedTemplateAttributes(source), ...scriptUserFacingStrings(relative, source)]
    : scriptUserFacingStrings(relative, source);

  const patterns = p0BusinessLanguageFiles.has(relative)
    ? [...businessLanguagePatterns, ...p0BusinessLanguagePatterns]
    : businessLanguagePatterns;

  return candidates.flatMap((candidate) =>
    patterns.flatMap((rule) =>
      rule.pattern.test(candidate) ? [{ file: relative, message: rule.message }] : []
    )
  );
}

const gridOverflowGovernedSelectors = new Map([
  ["src/pages/settings/SettingsPage.vue", [".settings-pane"]],
  [
    "src/pages/projects/ProjectOperatingOverviewPage.vue",
    [".project-operating-page", ".receipt-panel", ".executive-panel", ".project-entry-panel"]
  ],
  [
    "src/pages/projects/components/AffiliateBusinessLedgerPanel.vue",
    [".affiliate-ledger", ".affiliate-ledger__form"]
  ],
  ["src/pages/contract-templates/LayoutTemplateEditorPage.vue", [".layout-editor"]],
  ["src/pages/contracts/ContractTakeoverPage.vue", [".takeover-page"]]
]);

export function findGridOverflowRuleViolations(
  filePath,
  source,
  selectors = gridOverflowGovernedSelectors.get(relativePath(filePath))
) {
  const relative = relativePath(filePath);
  if (!selectors?.length) return [];

  const style = stripCssComments(extractStyleBlocks(relative, source));
  const violations = [];
  const blockPattern = /([^{}@]+)\{([^{}]+)\}/g;
  const selectorBodies = new Map();
  let match;

  while ((match = blockPattern.exec(style)) !== null) {
    const rawSelectors = match[1]
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const body = match[2];
    for (const selector of rawSelectors) {
      selectorBodies.set(selector, `${selectorBodies.get(selector) ?? ""}\n${body}`);
    }
  }

  for (const selector of selectors) {
    const body = selectorBodies.get(selector) ?? "";
    if (!/display\s*:\s*grid\b/i.test(body)) continue;
    if (!/grid-template-columns\s*:[^;]*minmax\(\s*0\s*,/i.test(body)) {
      violations.push({
        file: relative,
        message: `宽表/多段 Grid 容器 ${selector} 必须显式声明 grid-template-columns: minmax(0, 1fr) 防止横向撑爆`
      });
    }
  }

  return violations;
}

const businessDrawerAllowlistedFiles = new Set([
  "src/app/AdminLayout.vue",
  // main.ts registers TDesign Drawer solely for AdminLayout.vue's mobile navigation-drawer.
  "src/main.ts"
]);

export function findBusinessDrawerViolations(filePath, source, rootDir = ROOT) {
  const relative = relativePath(filePath, rootDir);
  if (
    businessDrawerAllowlistedFiles.has(relative) ||
    /\.test\.[cm]?[jt]s$/.test(relative)
  ) {
    return [];
  }

  const violations = [];
  const template = stripHtmlComments(extractTemplateBlock(source));
  if (/<t-drawer\b/i.test(template) || /<Drawer\b/.test(template)) {
    violations.push({
      file: relative,
      message: "业务页面与组件禁止使用 <t-drawer>/<Drawer>，请使用统一居中弹窗 JgModalDialog 或独立全屏页 JgFullscreenActionPage（仅 AdminLayout.vue 移动端导航抽屉例外）"
    });
  }
  if (/import\s*\{[^}]*\bDrawer\b[^}]*\}\s*from\s*["']tdesign-vue-next["']/s.test(source)) {
    violations.push({
      file: relative,
      message: "业务代码禁止直接导入 tdesign-vue-next 的 Drawer 组件，请使用统一居中弹窗 JgModalDialog 或独立全屏页 JgFullscreenActionPage（仅 AdminLayout.vue 移动端导航抽屉例外）"
    });
  }
  return violations;
}

const runtimeInjectedDesignTokens = new Set([
  "--jg-visible-top",
  "--jg-visible-height"
]);

export function collectDefinedDesignTokensFromSources(sources) {
  const tokens = new Set(runtimeInjectedDesignTokens);
  const definitionPattern = /(--jg-[a-z0-9-]+)\s*:/g;

  for (const source of sources) {
    let match;
    while ((match = definitionPattern.exec(source)) !== null) {
      tokens.add(match[1]);
    }
  }

  return tokens;
}

export function findUndefinedDesignTokenViolations(filePath, source, definedTokens, rootDir = ROOT) {
  const relative = relativePath(filePath, rootDir);
  if (/\.test\.[cm]?[jt]s$/.test(relative)) return [];

  const seen = new Set();
  const violations = [];
  const referencePattern = /var\(\s*(--jg-[a-z0-9-]+)(?=\s*[,)])/g;
  let match;

  while ((match = referencePattern.exec(source)) !== null) {
    const token = match[1];
    if (!definedTokens.has(token) && !seen.has(token)) {
      seen.add(token);
      violations.push({
        file: relative,
        message: `引用了未定义的设计 Token: ${token}`
      });
    }
  }

  return violations;
}

export function findStaleRegistryEntryViolations(
  rootDir = ROOT,
  registries = [
    ["p0BusinessLanguageFiles", p0BusinessLanguageFiles],
    ["businessLanguageAllowlistedFiles", businessLanguageAllowlistedFiles],
    ["responsiveGovernedFiles", responsiveGovernedFiles.keys()],
    ["gridOverflowGovernedSelectors", gridOverflowGovernedSelectors.keys()],
    ["businessDrawerAllowlistedFiles", businessDrawerAllowlistedFiles],
    ["highZIndexOverlayAllowlistedFiles", highZIndexOverlayAllowlistedFiles],
    ["hardcodedFontFamilyAllowlistedFiles", hardcodedFontFamilyAllowlistedFiles],
    ["unsafeCurrencyConcatAllowlistedFiles", unsafeCurrencyConcatAllowlistedFiles],
    ["hardcodedFontWeightAllowlistedFiles", hardcodedFontWeightAllowlistedFiles],
    ["hardcodedLineHeightAllowlistedFiles", hardcodedLineHeightAllowlistedFiles],
    ["hardcodedLetterSpacingAllowlistedFiles", hardcodedLetterSpacingAllowlistedFiles]
  ]
) {
  const violations = [];
  for (const [registryName, entries] of registries) {
    for (const entry of entries) {
      if (!fs.existsSync(path.join(rootDir, entry))) {
        violations.push({
          file: "scripts/check-ui-rules.mjs",
          message: `${registryName} 包含已删除或不存在的文件，请及时清理：${entry}`
        });
      }
    }
  }
  return violations;
}

function listSourceFiles(dir, pattern = /\.(vue|css)$/) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) return listSourceFiles(fullPath, pattern);
      return pattern.test(entry.name) ? [fullPath] : [];
    })
    .sort();
}

function sortObjectKeys(obj) {
  const out = {};
  for (const key of Object.keys(obj).sort()) {
    out[key] = obj[key];
  }
  return out;
}

function extractVisibleTemplateText(source) {
  const cleanTemplate = stripHtmlComments(extractTemplateBlock(source));
  if (!cleanTemplate) return "";
  return cleanTemplate
    .replace(/\{\{[\s\S]*?\}\}/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, " ");
}

const RAW_T_TAG_RE = /<t-tag(?=\s|\/?>)/gi;
const T_BUTTON_OPEN_TAG_RE = /<t-button(?=\s|\/?>)(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const WARNING_BUTTON_THEME_RE =
  /\s(?:(?::|v-bind:)?theme)\s*=\s*(?:"(?:'warning'|warning)"|'(?:"warning"|warning)')/i;
const PAGE_BRAND_COLOR_RE = /var\(\s*--jg-color-brand(?=[-\s,)])/gi;
const PSEUDO_ICON_OR_ABBREV_RE = /[◐✔✗↗◉]|[¥￥]\d+(?:\.\d+)?k\b|逾\d+d\b/gi;

/**
 * 扫描单个文件的存量棘轮指标。
 */
export function scanFileRatchetMetrics(relative, source) {
  const isStyleFile = /\.(vue|css)$/.test(relative);
  const isScriptOrTemplateFile = /\.(vue|ts)$/.test(relative);
  const isTestFile = /\.(?:test|spec)\.[cm]?[jt]s$/.test(relative);
  const isTokens = relative === DESIGN_TOKENS_FILE;
  const isPageVue = /^src\/pages\/.*Page\.vue$/.test(relative);
  const isPagesVue = /^src\/pages\/.*\.vue$/.test(relative);
  const cleanStyle = isStyleFile && !isTokens ? stripCssComments(extractStyleBlocks(relative, source)) : "";
  const cleanTemplate = isPagesVue ? stripHtmlComments(extractTemplateBlock(source)) : "";
  const script = relative.endsWith(".vue") ? extractScriptBlocks(relative, source) : "";

  let hardcodedFontSize = 0;
  let hardcodedSpacing = 0;
  let legacyTokenAlias = 0;
  let directTdVar = 0;
  let nonstandardBreakpoints = 0;
  let unsafeCurrencyConcat = 0;
  let hardcodedFontWeight = 0;
  let hardcodedLineHeight = 0;
  let deprecatedWordBreak = 0;
  let hardcodedLetterSpacing = 0;
  let pageScopedStyleLines = 0;
  let rawTagInPages = 0;
  let warningButtonInPages = 0;
  let brandColorInPages = 0;
  let pseudoIconOrAbbrev = 0;

  if (isStyleFile && !isTokens) {
    for (const match of cleanStyle.matchAll(/\bfont-size\s*:\s*(\d+(?:\.\d+)?)px\b/gi)) {
      if (Number(match[1]) >= 11) hardcodedFontSize += 1;
    }

    for (const _ of cleanStyle.matchAll(
      /\b(?:padding|margin|row-gap|column-gap|gap)(?:-(?:top|right|bottom|left|inline|block))?\s*:\s*[^;}\n]*?[1-9]\d*px\b/gi
    )) {
      hardcodedSpacing += 1;
    }

    for (const _ of cleanStyle.matchAll(LEGACY_TOKEN_ALIAS_RE)) {
      legacyTokenAlias += 1;
    }

    for (const _ of cleanStyle.matchAll(/var\(\s*--td-[a-z0-9-]+/gi)) {
      directTdVar += 1;
    }

    for (const match of cleanStyle.matchAll(/@media[^{]*\((?:max|min)-width\s*:\s*(\d+)px\)/gi)) {
      if (!OFFICIAL_MEDIA_BREAKPOINTS.has(Number(match[1]))) {
        nonstandardBreakpoints += 1;
      }
    }

    for (const _ of cleanStyle.matchAll(/(?<![-\w])word-break\s*:\s*break-word\b/gi)) {
      deprecatedWordBreak += 1;
    }

    if (!hardcodedFontWeightAllowlistedFiles.has(relative)) {
      for (const _ of cleanStyle.matchAll(/(?<![-\w])font-weight\s*:\s*(?:[1-9]\d{2}|bold|bolder|lighter)\b/gi)) {
        hardcodedFontWeight += 1;
      }
    }

    if (!hardcodedLineHeightAllowlistedFiles.has(relative)) {
      for (const match of cleanStyle.matchAll(/(?<![-\w])line-height\s*:\s*([^;}\n]+)/gi)) {
        const val = match[1].trim().replace(/\s*!important\s*$/i, "");
        if (/^(?:normal|inherit|initial|unset|revert|0|0px)$/i.test(val)) continue;
        if (/^var\(\s*--jg-line-height-[a-z0-9-]+(?:\s*,[^)]+)?\)$/i.test(val)) continue;
        hardcodedLineHeight += 1;
      }
    }

    if (!hardcodedLetterSpacingAllowlistedFiles.has(relative)) {
      for (const match of cleanStyle.matchAll(/(?<![-\w])letter-spacing\s*:\s*([^;}\n]+)/gi)) {
        const val = match[1].trim().replace(/\s*!important\s*$/i, "");
        if (/^(?:normal|inherit|initial|unset|revert|0|0px|0em)$/i.test(val)) continue;
        if (/^var\(\s*--jg-letter-spacing-[a-z0-9-]+(?:\s*,[^)]+)?\)$/i.test(val)) continue;
        hardcodedLetterSpacing += 1;
      }
    }
  }

  if (isScriptOrTemplateFile && !isTestFile && !unsafeCurrencyConcatAllowlistedFiles.has(relative)) {
    const cleanSource = stripNonTemplateComments(source);
    for (const _ of cleanSource.matchAll(/[¥￥]\s*\$\{/g)) {
      unsafeCurrencyConcat += 1;
    }
  }

  const deprecatedImports = [];
  if (script) {
    for (const componentName of DEPRECATED_COMPONENTS) {
      const importRe = new RegExp(`import\\s+[^;\\n]*\\b${componentName}\\b`);
      if (importRe.test(script)) {
        deprecatedImports.push(componentName);
      }
    }
    deprecatedImports.sort();
  }

  if (isPageVue && cleanStyle) {
    pageScopedStyleLines = cleanStyle
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0).length;
  }

  if (isPagesVue) {
    if (cleanTemplate) {
      for (const _ of cleanTemplate.matchAll(RAW_T_TAG_RE)) {
        rawTagInPages += 1;
      }
      for (const match of cleanTemplate.matchAll(T_BUTTON_OPEN_TAG_RE)) {
        if (WARNING_BUTTON_THEME_RE.test(match[0])) {
          warningButtonInPages += 1;
        }
      }
      const visibleText = extractVisibleTemplateText(source);
      for (const _ of visibleText.matchAll(PSEUDO_ICON_OR_ABBREV_RE)) {
        pseudoIconOrAbbrev += 1;
      }
    }
    if (cleanStyle) {
      for (const _ of cleanStyle.matchAll(PAGE_BRAND_COLOR_RE)) {
        brandColorInPages += 1;
      }
    }
  }

  const missingResponsiveSkeleton = isPageVue && !RESPONSIVE_SKELETON_RE.test(source);

  return {
    hardcodedFontSize,
    hardcodedSpacing,
    legacyTokenAlias,
    directTdVar,
    nonstandardBreakpoints,
    unsafeCurrencyConcat,
    hardcodedFontWeight,
    hardcodedLineHeight,
    deprecatedWordBreak,
    hardcodedLetterSpacing,
    pageScopedStyleLines,
    rawTagInPages,
    warningButtonInPages,
    brandColorInPages,
    pseudoIconOrAbbrev,
    deprecatedImports,
    missingResponsiveSkeleton
  };
}

/**
 * 扫描整个源码目录，汇总全部存量棘轮指标。
 */
export function scanUiRatchetMetrics(sourceDir = DEFAULT_SOURCE_DIR, rootDir = ROOT) {
  const styleFiles = listSourceFiles(sourceDir, /\.(vue|css)$/);
  const allFiles = listSourceFiles(sourceDir, /\.(vue|css|ts)$/);
  const hardcodedFontSize = {};
  const hardcodedSpacing = {};
  const legacyTokenAlias = {};
  const directTdVar = {};
  const nonstandardBreakpoints = {};
  const unsafeCurrencyConcat = {};
  const hardcodedFontWeight = {};
  const hardcodedLineHeight = {};
  const deprecatedWordBreak = {};
  const hardcodedLetterSpacing = {};
  const pageScopedStyleLines = {};
  const rawTagInPages = {};
  const warningButtonInPages = {};
  const brandColorInPages = {};
  const pseudoIconOrAbbrev = {};
  const deprecatedComponentImports = {};
  const pagesMissingResponsiveSkeleton = [];

  for (const filePath of allFiles) {
    const relative = relativePath(filePath, rootDir);
    const source = fs.readFileSync(filePath, "utf8");
    const m = scanFileRatchetMetrics(relative, source);
    if (m.hardcodedFontSize > 0) hardcodedFontSize[relative] = m.hardcodedFontSize;
    if (m.hardcodedSpacing > 0) hardcodedSpacing[relative] = m.hardcodedSpacing;
    if (m.legacyTokenAlias > 0) legacyTokenAlias[relative] = m.legacyTokenAlias;
    if (m.directTdVar > 0) directTdVar[relative] = m.directTdVar;
    if (m.nonstandardBreakpoints > 0) nonstandardBreakpoints[relative] = m.nonstandardBreakpoints;
    if (m.unsafeCurrencyConcat > 0) unsafeCurrencyConcat[relative] = m.unsafeCurrencyConcat;
    if (m.hardcodedFontWeight > 0) hardcodedFontWeight[relative] = m.hardcodedFontWeight;
    if (m.hardcodedLineHeight > 0) hardcodedLineHeight[relative] = m.hardcodedLineHeight;
    if (m.deprecatedWordBreak > 0) deprecatedWordBreak[relative] = m.deprecatedWordBreak;
    if (m.hardcodedLetterSpacing > 0) hardcodedLetterSpacing[relative] = m.hardcodedLetterSpacing;
    if (m.pageScopedStyleLines > 0) pageScopedStyleLines[relative] = m.pageScopedStyleLines;
    if (m.rawTagInPages > 0) rawTagInPages[relative] = m.rawTagInPages;
    if (m.warningButtonInPages > 0) warningButtonInPages[relative] = m.warningButtonInPages;
    if (m.brandColorInPages > 0) brandColorInPages[relative] = m.brandColorInPages;
    if (m.pseudoIconOrAbbrev > 0) pseudoIconOrAbbrev[relative] = m.pseudoIconOrAbbrev;
    if (m.deprecatedImports.length > 0) deprecatedComponentImports[relative] = m.deprecatedImports;
    if (m.missingResponsiveSkeleton) pagesMissingResponsiveSkeleton.push(relative);
  }

  return {
    scannedFiles: styleFiles.length,
    observed: {
      hardcodedFontSize: sortObjectKeys(hardcodedFontSize),
      hardcodedSpacing: sortObjectKeys(hardcodedSpacing),
      legacyTokenAlias: sortObjectKeys(legacyTokenAlias),
      directTdVar: sortObjectKeys(directTdVar),
      nonstandardBreakpoints: sortObjectKeys(nonstandardBreakpoints),
      unsafeCurrencyConcat: sortObjectKeys(unsafeCurrencyConcat),
      hardcodedFontWeight: sortObjectKeys(hardcodedFontWeight),
      hardcodedLineHeight: sortObjectKeys(hardcodedLineHeight),
      deprecatedWordBreak: sortObjectKeys(deprecatedWordBreak),
      hardcodedLetterSpacing: sortObjectKeys(hardcodedLetterSpacing),
      pageScopedStyleLines: sortObjectKeys(pageScopedStyleLines),
      rawTagInPages: sortObjectKeys(rawTagInPages),
      warningButtonInPages: sortObjectKeys(warningButtonInPages),
      brandColorInPages: sortObjectKeys(brandColorInPages),
      pseudoIconOrAbbrev: sortObjectKeys(pseudoIconOrAbbrev),
      deprecatedComponentImports: sortObjectKeys(deprecatedComponentImports),
      pagesMissingResponsiveSkeleton: pagesMissingResponsiveSkeleton.sort()
    }
  };
}

export function buildUiBaselineDocument(observed) {
  const sumMap = (m) => Object.values(m ?? {}).reduce((acc, n) => acc + n, 0);
  const sumArrMap = (m) => Object.values(m ?? {}).reduce((acc, arr) => acc + arr.length, 0);

  return {
    schemaVersion: 1,
    description:
      "建工智管 UI/设计系统存量棘轮基线：只许减、不许增。任何未登记违例或计数超限立即阻断 CI；清理存量后运行 node scripts/check-ui-rules.mjs --update-baseline 收紧基线。",
    summary: {
      hardcodedFontSize: sumMap(observed.hardcodedFontSize),
      hardcodedSpacing: sumMap(observed.hardcodedSpacing),
      legacyTokenAlias: sumMap(observed.legacyTokenAlias),
      directTdVar: sumMap(observed.directTdVar),
      nonstandardBreakpoints: sumMap(observed.nonstandardBreakpoints),
      unsafeCurrencyConcat: sumMap(observed.unsafeCurrencyConcat),
      hardcodedFontWeight: sumMap(observed.hardcodedFontWeight),
      hardcodedLineHeight: sumMap(observed.hardcodedLineHeight),
      deprecatedWordBreak: sumMap(observed.deprecatedWordBreak),
      hardcodedLetterSpacing: sumMap(observed.hardcodedLetterSpacing),
      deprecatedComponentImports: sumArrMap(observed.deprecatedComponentImports),
      pagesMissingResponsiveSkeleton: (observed.pagesMissingResponsiveSkeleton ?? []).length,
      pageScopedStyleLines: sumMap(observed.pageScopedStyleLines),
      rawTagInPages: sumMap(observed.rawTagInPages),
      warningButtonInPages: sumMap(observed.warningButtonInPages),
      brandColorInPages: sumMap(observed.brandColorInPages),
      pseudoIconOrAbbrev: sumMap(observed.pseudoIconOrAbbrev)
    },
    ratchets: {
      hardcodedFontSize: observed.hardcodedFontSize ?? {},
      hardcodedSpacing: observed.hardcodedSpacing ?? {},
      legacyTokenAlias: observed.legacyTokenAlias ?? {},
      directTdVar: observed.directTdVar ?? {},
      nonstandardBreakpoints: observed.nonstandardBreakpoints ?? {},
      unsafeCurrencyConcat: observed.unsafeCurrencyConcat ?? {},
      hardcodedFontWeight: observed.hardcodedFontWeight ?? {},
      hardcodedLineHeight: observed.hardcodedLineHeight ?? {},
      deprecatedWordBreak: observed.deprecatedWordBreak ?? {},
      hardcodedLetterSpacing: observed.hardcodedLetterSpacing ?? {},
      deprecatedComponentImports: observed.deprecatedComponentImports ?? {},
      pagesMissingResponsiveSkeleton: observed.pagesMissingResponsiveSkeleton ?? [],
      pageScopedStyleLines: observed.pageScopedStyleLines ?? {},
      rawTagInPages: observed.rawTagInPages ?? {},
      warningButtonInPages: observed.warningButtonInPages ?? {},
      brandColorInPages: observed.brandColorInPages ?? {},
      pseudoIconOrAbbrev: observed.pseudoIconOrAbbrev ?? {}
    }
  };
}

const COUNT_RATCHET_META = [
  ["hardcodedFontSize", "硬编码字号（>=11px 请使用 --jg-font-size-* Token）"],
  ["hardcodedSpacing", "硬编码间距（padding/margin/gap 请使用 --jg-space-* Token）"],
  ["legacyTokenAlias", "旧版 Token 别名（请使用规范 --jg-color-*/--jg-font-size-*/--jg-radius-* Token）"],
  ["directTdVar", "直接引用 --td-* 底层变量（请通过 --jg-* 设计 Token 映射）"],
  ["nonstandardBreakpoints", "非标准 @media 断点（官方仅允许 767/768/1023/1024/1280/1281px）"],
  ["unsafeCurrencyConcat", "原始货币模板拼接 ¥${ / ￥${（防负号错位 ¥-12,500.00，请改用 formatCentsDisplay 或 <JgAmount>）"],
  ["hardcodedFontWeight", "硬编码数字字重（请使用 --jg-font-weight-regular/medium/semibold/bold）"],
  ["hardcodedLineHeight", "硬编码行高（请使用 --jg-line-height-none/tight/title/compact/body/relaxed）"],
  ["deprecatedWordBreak", "已废弃 word-break: break-word（请改用标准 overflow-wrap: break-word / anywhere）"],
  ["hardcodedLetterSpacing", "硬编码字距（请使用 --jg-letter-spacing-display/title/normal/label/code）"],
  ["pageScopedStyleLines", "页面私有 <style> 非空行数（请复用 Jg* 母组件与全局样式，不要逐页写私有皮肤）"],
  ["rawTagInPages", "页面模板裸用 <t-tag>（状态标签请统一收敛到 <JgStatusTag>）"],
  ["warningButtonInPages", "页面模板 <t-button theme=\"warning\">（退回/撤回操作请改用中性描边按钮，退役褐橙警告按钮）"],
  ["brandColorInPages", "页面 <style> 中使用 var(--jg-color-brand*)（守住蓝色预算制，防页面私自滥用品牌蓝）"],
  ["pseudoIconOrAbbrev", "页面模板禁用 Unicode 伪图标（◐/✔/✗/↗/◉）或英文金额/逾期缩写（¥12k/逾3d），请改用标准图标与中文财务表述"]
];

/**
 * 将观测到的存量棘轮数据与基线比对，输出阻断级 failures 与可收紧 shrinkable。
 */
export function evaluateUiBaseline(observed, baselineDoc) {
  const failures = [];
  const shrinkable = [];
  const ratchets = baselineDoc?.ratchets ?? {};

  // 1. 按文件计数类棘轮
  for (const [key, label] of COUNT_RATCHET_META) {
    const allowedMap = ratchets[key] ?? {};
    const actualMap = observed[key] ?? {};

    for (const [file, actualCount] of Object.entries(actualMap)) {
      const allowedCount = allowedMap[file] ?? 0;
      if (actualCount > allowedCount) {
        failures.push({
          file,
          rule: key,
          message: `[棘轮超限/${key}] ${label}：实际 ${actualCount} 处，超过基线允许值 ${allowedCount} 处`
        });
      }
    }

    for (const [file, allowedCount] of Object.entries(allowedMap)) {
      const actualCount = actualMap[file] ?? 0;
      if (actualCount < allowedCount) {
        shrinkable.push({
          file,
          rule: key,
          message: `[可收紧/${key}] ${file} 违例已下降（${allowedCount} -> ${actualCount}）`
        });
      }
    }
  }

  // 2. 废弃组件 import 棘轮（每个文件只允许基线内已有的废弃组件名，新增即红灯）
  const allowedDeprecated = ratchets.deprecatedComponentImports ?? {};
  const actualDeprecated = observed.deprecatedComponentImports ?? {};
  for (const [file, imports] of Object.entries(actualDeprecated)) {
    const allowedSet = new Set(allowedDeprecated[file] ?? []);
    const added = imports.filter((name) => !allowedSet.has(name));
    if (added.length > 0) {
      failures.push({
        file,
        rule: "deprecatedComponentImports",
        message: `[新增废弃组件/deprecatedComponentImports] 禁止新增废弃组件导入：${added.join(", ")}`
      });
    }
  }
  for (const [file, allowedList] of Object.entries(allowedDeprecated)) {
    const actualSet = new Set(actualDeprecated[file] ?? []);
    const removed = allowedList.filter((name) => !actualSet.has(name));
    if (removed.length > 0) {
      shrinkable.push({
        file,
        rule: "deprecatedComponentImports",
        message: `[可收紧/deprecatedComponentImports] ${file} 已移除废弃组件导入：${removed.join(", ")}`
      });
    }
  }

  // 3. 页面缺失 4 类响应式骨架棘轮（新页面零容忍）
  const allowedMissingPages = new Set(ratchets.pagesMissingResponsiveSkeleton ?? []);
  const actualMissingPages = new Set(observed.pagesMissingResponsiveSkeleton ?? []);
  for (const file of actualMissingPages) {
    if (!allowedMissingPages.has(file)) {
      failures.push({
        file,
        rule: "pagesMissingResponsiveSkeleton",
        message:
          "[新页脱离响应式骨架/pagesMissingResponsiveSkeleton] 页面必须接入 jg-responsive-(ledger|workspace|flow|review|detail) 或标准壳层（JgWorkbenchShell/JgActionPageShell/JgApprovalDetailShell/JgFullscreenActionPage）"
      });
    }
  }
  for (const file of allowedMissingPages) {
    if (!actualMissingPages.has(file)) {
      shrinkable.push({
        file,
        rule: "pagesMissingResponsiveSkeleton",
        message: `[可收紧/pagesMissingResponsiveSkeleton] ${file} 已接入标准响应式骨架`
      });
    }
  }

  return { failures, shrinkable };
}

function findStaleBaselineEntries(baselineDoc, rootDir = ROOT) {
  const violations = [];
  const ratchets = baselineDoc?.ratchets ?? {};
  const seen = new Set();

  const checkFile = (ruleKey, relFile) => {
    const key = `${ruleKey}:${relFile}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (!fs.existsSync(path.join(rootDir, relFile))) {
      violations.push({
        file: "scripts/ui-rules-baseline.json",
        message: `基线 ${ruleKey} 包含已删除或不存在的文件，请收紧基线：${relFile}`
      });
    }
  };

  for (const [key] of COUNT_RATCHET_META) {
    for (const relFile of Object.keys(ratchets[key] ?? {})) checkFile(key, relFile);
  }
  for (const relFile of Object.keys(ratchets.deprecatedComponentImports ?? {})) {
    checkFile("deprecatedComponentImports", relFile);
  }
  for (const relFile of ratchets.pagesMissingResponsiveSkeleton ?? []) {
    checkFile("pagesMissingResponsiveSkeleton", relFile);
  }

  return violations;
}

export function runSelfTest() {
  const badFile = path.join(ROOT, "src/pages/contracts/Bad.vue");
  const annotatedFile = path.join(ROOT, "src/pages/contracts/Annotated.vue");
  const okFile = path.join(ROOT, "src/app/design-tokens.css");
  const appFile = path.join(ROOT, "src/app/App.vue");

  const bad = findUiRuleViolations(
    badFile,
    "<template><button>保存</button></template><style>.x{color:#fff}</style>"
  );
  const annotated = findUiRuleViolations(
    annotatedFile,
    [
      "<template>",
      '  <input type="file"> <!-- ui-rules-ignore: native-file-input -->',
      '  <input type="text">',
      "  <button>保存</button>",
      "</template>",
      "<style>",
      "  .x { color: #fff; box-shadow: 0 8px 24px rgba(21, 25, 34, 0.14); }",
      "</style>"
    ].join("\n")
  );
  const ok = findUiRuleViolations(okFile, ":root { --jg-color-bg-panel: #ffffff; }");
  const appShadowTokenOk = findUiRuleViolations(
    appFile,
    "<template><div /></template><style>.sheet { box-shadow: var(--jg-shadow-paper); border-radius: 999px; }</style>"
  );

  // Zero-tolerance new rules self-test
  const zeroToleranceBad = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/ZeroToleranceBad.vue"),
    [
      "<template>",
      '  <t-card hover-shadow :style="{ color: activeColor }">',
      '    <t-form\n      label-align="top"\n      @submit.prevent="save"\n    />',
      '    <t-tag theme="danger" variant="dark">逾期</t-tag>',
      "    <t-button>刷新台账</t-button>",
      "  </t-card>",
      "</template>",
      "<style scoped>",
      "  .tiny { font-size: 10px; border-radius: 8px; box-shadow: 0 2px 6px rgba(0,0,0,0.1); }",
      "  .filter-field--keyword { flex: 1; }",
      "  .grad { background: linear-gradient(90deg, var(--jg-color-brand), var(--jg-color-bg-surface)); }",
      "  .anim { transition: all 0.2s ease; }",
      "</style>"
    ].join("\n")
  );
  const zeroToleranceOk = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/ZeroToleranceOk.vue"),
    [
      "<template>",
      '  <t-card :bordered="true" :style="{ width: `${pct}%`, transform: `scale(${z})` }">',
      '    <t-form label-align="top" @submit="save" />',
      '    <t-tag theme="success" variant="light">生效</t-tag>',
      '    <t-tag theme="warning" variant="light-outline">待复核</t-tag>',
      '    <t-tag theme="primary" variant="outline">草稿</t-tag>',
      '    <t-tag theme="default">普通</t-tag>',
      '    <form @submit.prevent="nativeSave" />',
      "    <!-- ui-rules-ignore: async-status-poll -->",
      "    <t-button>刷新进度</t-button>",
      "    <t-button>刷新短信状态</t-button>",
      "  </t-card>",
      "</template>",
      "<style scoped>",
      "  .dot { border-radius: 50%; }",
      "  .pill { border-radius: 999px; }",
      "  .panel { border-radius: 4px; box-shadow: none; font-size: 12px; transition: opacity var(--jg-duration-base) var(--jg-ease-standard); }",
      "  .row { transition: background-color var(--jg-transition-fast); }",
      "  .filter-field--keyword { flex: 1 1 280px; max-width: 320px; }",
      "</style>"
    ].join("\n")
  );

  // Ratchet evaluation self-test
  const sampleBaseline = buildUiBaselineDocument({
    hardcodedFontSize: { "src/a.vue": 2 },
    hardcodedSpacing: { "src/a.vue": 3 },
    legacyTokenAlias: {},
    directTdVar: {},
    nonstandardBreakpoints: {},
    deprecatedComponentImports: { "src/a.vue": ["BusinessPageHeader"] },
    pagesMissingResponsiveSkeleton: ["src/pages/legacy/OldPage.vue"]
  });
  const ratchetRegressed = evaluateUiBaseline(
    {
      hardcodedFontSize: { "src/a.vue": 3, "src/new.vue": 1 },
      hardcodedSpacing: { "src/a.vue": 2 },
      legacyTokenAlias: { "src/b.vue": 1 },
      directTdVar: {},
      nonstandardBreakpoints: { "src/c.vue": 1 },
      deprecatedComponentImports: { "src/a.vue": ["BusinessPageHeader", "MoneyInput"] },
      pagesMissingResponsiveSkeleton: ["src/pages/legacy/OldPage.vue", "src/pages/new/NewPage.vue"]
    },
    sampleBaseline
  );

  const languageBad = findBusinessLanguageViolations(
    path.join(ROOT, "src/pages/contracts/LanguageBad.vue"),
    [
      "<template>",
      '  <t-alert title="Failed to fetch" />',
      "  <span>snapshot</span>",
      "</template>"
    ].join("\n")
  );
  const languageInternal = findBusinessLanguageViolations(
    path.join(ROOT, "src/pages/contracts/LanguageInternal.vue"),
    [
      "<template>",
      "  {{ snapshot(row).name }}",
      '  <div class="snapshot-attachments">审批附件</div>',
      "</template>",
      '<script setup lang="ts">',
      "const workflowActions = [];",
      "</script>"
    ].join("\n")
  );
  const responsiveGood = findResponsiveRuleViolations(
    "src/pages/contracts/ResponsiveGood.vue",
    [
      '<template><main class="jg-responsive-ledger"><div class="jg-table-region" /></main></template>',
      "<style>.table { min-width: var(--jg-layout-ledger-table-min-width); }</style>"
    ].join("\n"),
    "ledger"
  );
  const responsiveBad = findResponsiveRuleViolations(
    "src/pages/contracts/ResponsiveBad.vue",
    [
      '<template><main class="bad-ledger"><t-table /></main></template>',
      "<style>.bad-ledger { width: 100vw; min-width: 1040px; overflow-x: auto; }</style>"
    ].join("\n"),
    "ledger"
  );
  const nativeConfirmationBad = findNativeConfirmationViolations(
    path.join(ROOT, "src/pages/contracts/NativeConfirmationBad.ts"),
    "window.confirm('确认删除'); window.prompt('请输入原因');"
  );
  const sampleDefinedTokens = collectDefinedDesignTokensFromSources([
    ":root { --jg-color-text-secondary: #4e5969; }"
  ]);
  const undefinedTokenBad = findUndefinedDesignTokenViolations(
    path.join(ROOT, "src/pages/contracts/UndefinedTokenBad.vue"),
    "<style>.x { color: var(--jg-text-secondary); top: var(--jg-visible-top, 0px); }</style>",
    sampleDefinedTokens
  );
  const undefinedTokenOk = findUndefinedDesignTokenViolations(
    path.join(ROOT, "src/pages/contracts/UndefinedTokenOk.vue"),
    "<style>.x { color: var(--jg-color-text-secondary); height: var(--jg-visible-height, 100dvh); }</style>",
    sampleDefinedTokens
  );
  const gridOverflowBad = findGridOverflowRuleViolations(
    path.join(ROOT, "src/pages/settings/SettingsPage.vue"),
    "<style>.settings-pane { display: grid; gap: 16px; }</style>"
  );
  const gridOverflowOk = findGridOverflowRuleViolations(
    path.join(ROOT, "src/pages/settings/SettingsPage.vue"),
    "<style>.settings-pane { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }</style>"
  );
  const businessDrawerBad = findBusinessDrawerViolations(
    path.join(ROOT, "src/pages/contracts/DrawerBad.vue"),
    '<template><t-drawer :visible="true" /></template>'
  );
  const businessNamedDrawerBad = findBusinessDrawerViolations(
    path.join(ROOT, "src/pages/contracts/NamedDrawerBad.vue"),
    '<script setup lang="ts">import { Drawer } from \'tdesign-vue-next\';</script><template><Drawer :visible="true" /></template>'
  );
  const navDrawerOk = findBusinessDrawerViolations(
    path.join(ROOT, "src/app/AdminLayout.vue"),
    '<template><t-drawer class="navigation-drawer" :visible="true" /></template>'
  );
  const slideDrawerBad = findBusinessDrawerViolations(
    path.join(ROOT, "src/components/JgSlideDrawer.vue"),
    '<script setup lang="ts">import { Drawer } from \'tdesign-vue-next\';</script><template><t-drawer :visible="true" /></template>'
  );
  const otherComponentDrawerBad = findBusinessDrawerViolations(
    path.join(ROOT, "src/components/OtherDrawer.vue"),
    '<template><t-drawer :visible="true" /></template>'
  );
  const staleRegistryBad = findStaleRegistryEntryViolations(ROOT, [
    ["p0BusinessLanguageFiles", new Set(["src/pages/does-not-exist/GhostPage.vue"])]
  ]);

  // Overlay attach="body", dead fullscreen selector, and z-index hierarchy self-test
  const overlayRulesBad = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/OverlayRulesBad.vue"),
    [
      "<template>",
      "  <t-dialog",
      '    :visible="open"',
      '    :header="count > 0 ? \'标题\' : \'空\'"',
      "  />",
      '  <t-dialog :visible="open" attach="" />',
      '  <t-dialog :visible="open" :attach="false" />',
      '  <t-drawer :visible="drawerOpen" />',
      '  <t-dialog :visible="confirmOpen" attach="body" :z-index="2800" />',
      "</template>",
      "<style scoped>",
      "  .t-dialog__ctx .t-dialog.t-dialog--full-screen { padding: 0; }",
      "</style>"
    ].join("\n")
  );
  const overlayRulesOk = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/OverlayRulesOk.vue"),
    [
      "<template>",
      '  <!-- <t-dialog :visible="commentedOut" :z-index="9999" /> -->',
      "  <t-dialog",
      '    :visible="open"',
      '    attach="body"',
      '    :z-index="2560"',
      "  />",
      "  <t-dialog",
      '    :visible="open2"',
      `    :attach="'body'"`,
      '    :z-index="2600"',
      "  />",
      '  <t-drawer :visible="drawerOpen" :attach="portalTarget" />',
      "</template>",
      "<style scoped>",
      "  /* .t-dialog--full-screen */",
      "  .t-dialog__ctx .t-dialog__fullscreen { padding: 0; }",
      "  .t-dialog__ctx .t-dialog__position_fullscreen { padding: 0; }",
      "</style>"
    ].join("\n")
  );
  const lockDialogAllowlistedOk = findUiRuleViolations(
    path.join(ROOT, "src/components/JgIdleLockDialog.vue"),
    '<template><t-dialog :visible="visible" attach="body" :z-index="2700" /></template>'
  );
  const deadCssSelectorBad = findUiRuleViolations(
    path.join(ROOT, "src/app/dead-fullscreen-sample.css"),
    ".t-dialog:not(.t-dialog--full-screen) { padding: var(--jg-space-md); }"
  );
  const externalFontHtmlBad = findExternalFontUrlViolations(
    path.join(ROOT, "index.html"),
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" />'
  );
  const externalFontCssBad = findUiRuleViolations(
    path.join(ROOT, "src/app/fonts.css"),
    '@font-face { font-family: "Bad"; src: url("https://cdn.example.com/inter.woff2") format("woff2"); }'
  );
  const hardcodedFontFamilyBad = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/FontFamilyBad.vue"),
    "<template><div /></template><style>.x { font-family: Arial, sans-serif; }</style>"
  );
  const wordBreakBreakAllBad = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/BreakAllBad.vue"),
    "<template><div /></template><style>.x { word-break: break-all; }</style>"
  );
  const wordBreakBreakAllOk = findUiRuleViolations(
    path.join(ROOT, "src/pages/contracts/BreakAllOk.vue"),
    "<template><div /></template><style>.x { --card-word-break: break-all; overflow-wrap: anywhere; }</style>"
  );
  const typographyRatchetMetrics = scanFileRatchetMetrics(
    "src/pages/contracts/TypographyRatchetSample.vue",
    [
      "<script setup lang=\"ts\">",
      "const msg = `¥${amount}`;",
      "</script>",
      "<style scoped>",
      "  .a { font-weight: 600; line-height: 1.5; letter-spacing: 0.05em; }",
      "  .b { word-break: break-word; }",
      "</style>"
    ].join("\n")
  );

  // Wave 1 「一纸一墨一印」5 项新棘轮正反自检
  const wave1BadPageMetrics = scanFileRatchetMetrics(
    "src/pages/sample/Wave1BadPage.vue",
    [
      "<template>",
      '  <main class="jg-responsive-ledger">',
      '    <!-- <t-tag theme="warning" variant="light">注释忽略</t-tag> -->',
      '    <!-- <t-button theme="warning">注释忽略</t-button> -->',
      "    <!-- ◐ ✔ ✗ ↗ ◉ ¥12k 逾3d 注释忽略 -->",
      '    <t-tag theme="success" variant="light">生效</t-tag>',
      "    <t-table>",
      '      <template #status><t-tag theme="default">草稿</t-tag></template>',
      "    </t-table>",
      '    <t-tag-input :value="tags" />',
      '    <t-button theme="warning" variant="outline">退回</t-button>',
      "    <t-button",
      '      v-if="count > 0"',
      '      theme="warning"',
      '      variant="text"',
      "    >撤回</t-button>",
      '    <t-button theme="default" variant="outline">取消</t-button>',
      "    <span>◐ 进行中 ✔ 通过 ✗ 驳回 ↗ 外链 ◉ 待办</span>",
      "    <span>¥12.5k / 逾3d</span>",
      "    <span>{{ status === '✔' ? '正常' : '正常' }}</span>",
      "  </main>",
      "</template>",
      "<style scoped>",
      "  /* 注释行不计入 pageScopedStyleLines 与 brandColorInPages: var(--jg-color-brand) */",
      "  .a {",
      "    color: var(--jg-color-brand);",
      "    border-color: var(--jg-color-brand-hover);",
      "    background: var(--jg-color-bg-brand-soft);",
      "  }",
      "</style>"
    ].join("\n")
  );
  const wave1CleanPageMetrics = scanFileRatchetMetrics(
    "src/pages/sample/Wave1CleanPage.vue",
    [
      "<template>",
      '  <main class="jg-responsive-ledger">',
      '    <JgStatusTag status="effective" />',
      '    <t-button theme="default" variant="outline">退回</t-button>',
      '    <t-button data-theme="warning" variant="outline">说明</t-button>',
      "    <span>逾期 3 天 / 12,500.00 元 / ¥12kg</span>",
      "  </main>",
      "</template>",
      "<style scoped>",
      "  /* 仅注释，不含任何实际样式行 */",
      "</style>"
    ].join("\n")
  );
  const wave1SubComponentMetrics = scanFileRatchetMetrics(
    "src/pages/sample/components/Wave1SubPanel.vue",
    [
      "<template>",
      '  <t-tag theme="default">子面板标签</t-tag>',
      '  <t-button theme="warning" variant="outline">撤回</t-button>',
      "  <span>¥8k</span>",
      "</template>",
      "<style scoped>",
      "  .x { color: var(--jg-color-brand); }",
      "</style>"
    ].join("\n")
  );
  const wave1SharedComponentMetrics = scanFileRatchetMetrics(
    "src/components/Wave1SharedWidget.vue",
    [
      "<template>",
      '  <t-tag theme="default">公共组件豁免</t-tag>',
      '  <t-button theme="warning" variant="outline">公共按钮</t-button>',
      "  <span>✔ ¥12k 逾3d</span>",
      "</template>",
      "<style scoped>",
      "  .x { color: var(--jg-color-brand); }",
      "</style>"
    ].join("\n")
  );
  const wave1Baseline = buildUiBaselineDocument({
    pageScopedStyleLines: { "src/pages/a/APage.vue": 10 },
    rawTagInPages: { "src/pages/a/APage.vue": 2 },
    warningButtonInPages: { "src/pages/a/APage.vue": 1 },
    brandColorInPages: { "src/pages/a/APage.vue": 2 },
    pseudoIconOrAbbrev: {}
  });
  const wave1Evaluation = evaluateUiBaseline(
    {
      pageScopedStyleLines: { "src/pages/a/APage.vue": 10, "src/pages/new/NewPage.vue": 1 },
      rawTagInPages: { "src/pages/a/APage.vue": 1 },
      warningButtonInPages: { "src/pages/a/APage.vue": 2 },
      brandColorInPages: { "src/pages/a/APage.vue": 3 },
      pseudoIconOrAbbrev: { "src/pages/a/APage.vue": 1 }
    },
    wave1Baseline
  );

  const checks = [
    bad.length >= 2,
    ok.length === 0,
    appShadowTokenOk.length === 0,
    annotated.some((v) => v.message === "使用 t-button，不要手写 button"),
    annotated.filter((v) => v.message === "使用 TDesign 输入组件；原生文件输入必须加 ui-rules-ignore").length === 1,
    annotated.some((v) => v.message === "颜色必须来自设计 token"),
    annotated.some((v) => v.message === "阴影必须来自设计 token"),
    zeroToleranceBad.some((v) => v.message.includes("hover-shadow")),
    zeroToleranceBad.some((v) => v.message.includes("@submit.prevent")),
    zeroToleranceBad.some((v) => v.message.includes("<t-tag")),
    zeroToleranceBad.some((v) => v.message.includes("小于 11px")),
    zeroToleranceBad.some((v) => v.message.includes("大于 4px")),
    zeroToleranceBad.some((v) => v.message.includes(".filter-field--keyword")),
    zeroToleranceBad.some((v) => v.message.includes(":style")),
    zeroToleranceBad.some((v) => v.message.includes("刷新台账")),
    zeroToleranceBad.some((v) => v.message.includes("渐变")),
    zeroToleranceBad.some((v) => v.message.includes("transition")),
    zeroToleranceOk.length === 0,
    ratchetRegressed.failures.length === 6,
    ratchetRegressed.shrinkable.length === 1,
    languageBad.some((v) => v.message.includes("Failed to fetch")),
    languageBad.some((v) => v.message.includes("snapshot")),
    languageInternal.length === 0,
    responsiveGood.length === 0,
    responsiveBad.length === 5,
    nativeConfirmationBad.some((v) => v.message.includes("原生 confirm")),
    nativeConfirmationBad.some((v) => v.message.includes("原生 prompt")),
    undefinedTokenBad.length === 1 && undefinedTokenBad[0].message.includes("--jg-text-secondary"),
    undefinedTokenOk.length === 0,
    gridOverflowBad.length === 1 && gridOverflowBad[0].message.includes(".settings-pane"),
    gridOverflowOk.length === 0,
    businessDrawerBad.length === 1,
    businessNamedDrawerBad.length === 2,
    navDrawerOk.length === 0,
    slideDrawerBad.length === 2,
    otherComponentDrawerBad.length === 1,
    staleRegistryBad.length === 1 && staleRegistryBad[0].message.includes("GhostPage.vue"),
    overlayRulesBad.filter((v) => v.message.includes('attach="body"')).length === 4,
    overlayRulesBad.some((v) => v.message.includes(".t-dialog--full-screen")),
    overlayRulesBad.some((v) => v.message.includes(":z-index") && v.message.includes("2800")),
    overlayRulesOk.length === 0,
    lockDialogAllowlistedOk.length === 0,
    deadCssSelectorBad.length === 1 && deadCssSelectorBad[0].message.includes(".t-dialog--full-screen"),
    externalFontHtmlBad.length >= 1,
    externalFontCssBad.length >= 1,
    hardcodedFontFamilyBad.length === 1 && hardcodedFontFamilyBad[0].message.includes("font-family"),
    wordBreakBreakAllBad.length === 1 && wordBreakBreakAllBad[0].message.includes("word-break: break-all"),
    wordBreakBreakAllOk.length === 0,
    typographyRatchetMetrics.unsafeCurrencyConcat === 1,
    typographyRatchetMetrics.hardcodedFontWeight === 1,
    typographyRatchetMetrics.hardcodedLineHeight === 1,
    typographyRatchetMetrics.deprecatedWordBreak === 1,
    typographyRatchetMetrics.hardcodedLetterSpacing === 1,
    // Wave 1 新棘轮正反自检断言
    wave1BadPageMetrics.pageScopedStyleLines === 5,
    wave1BadPageMetrics.rawTagInPages === 2,
    wave1BadPageMetrics.warningButtonInPages === 2,
    wave1BadPageMetrics.brandColorInPages === 2,
    wave1BadPageMetrics.pseudoIconOrAbbrev === 7,
    wave1CleanPageMetrics.pageScopedStyleLines === 0,
    wave1CleanPageMetrics.rawTagInPages === 0,
    wave1CleanPageMetrics.warningButtonInPages === 0,
    wave1CleanPageMetrics.brandColorInPages === 0,
    wave1CleanPageMetrics.pseudoIconOrAbbrev === 0,
    wave1SubComponentMetrics.pageScopedStyleLines === 0,
    wave1SubComponentMetrics.rawTagInPages === 1,
    wave1SubComponentMetrics.warningButtonInPages === 1,
    wave1SubComponentMetrics.brandColorInPages === 1,
    wave1SubComponentMetrics.pseudoIconOrAbbrev === 1,
    wave1SharedComponentMetrics.pageScopedStyleLines === 0,
    wave1SharedComponentMetrics.rawTagInPages === 0,
    wave1SharedComponentMetrics.warningButtonInPages === 0,
    wave1SharedComponentMetrics.brandColorInPages === 0,
    wave1SharedComponentMetrics.pseudoIconOrAbbrev === 0,
    wave1Baseline.summary.pageScopedStyleLines === 10,
    wave1Baseline.summary.rawTagInPages === 2,
    wave1Baseline.summary.warningButtonInPages === 1,
    wave1Baseline.summary.brandColorInPages === 2,
    wave1Baseline.summary.pseudoIconOrAbbrev === 0,
    wave1Evaluation.failures.length === 4,
    wave1Evaluation.failures.some((f) => f.rule === "pageScopedStyleLines" && f.file === "src/pages/new/NewPage.vue"),
    wave1Evaluation.failures.some((f) => f.rule === "warningButtonInPages"),
    wave1Evaluation.failures.some((f) => f.rule === "brandColorInPages"),
    wave1Evaluation.failures.some((f) => f.rule === "pseudoIconOrAbbrev"),
    wave1Evaluation.shrinkable.length === 1 && wave1Evaluation.shrinkable[0].rule === "rawTagInPages"
  ];

  if (checks.some((okCheck) => !okCheck)) {
    console.error("UI 和业务语言规则自检失败", {
      failedIndices: checks.map((c, i) => (c ? null : i)).filter((x) => x !== null)
    });
    process.exit(1);
  }

  console.log("UI 和业务语言规则自检通过");
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--self-test")) {
    runSelfTest();
    return;
  }

  const isJson = args.has("--json");
  if (!isJson) {
    runSelfTest();
  }

  const rootArgIndex = process.argv.indexOf("--root");
  const sourceDir = rootArgIndex >= 0 ? path.resolve(process.argv[rootArgIndex + 1]) : DEFAULT_SOURCE_DIR;
  const effectiveRootDir = rootArgIndex >= 0 ? path.dirname(sourceDir) : ROOT;
  const baselineArgIndex = process.argv.indexOf("--baseline");
  const baselinePath =
    baselineArgIndex >= 0 ? path.resolve(process.argv[baselineArgIndex + 1]) : DEFAULT_BASELINE_PATH;

  const ratchetScan = scanUiRatchetMetrics(sourceDir, effectiveRootDir);

  if (args.has("--update-baseline")) {
    const nextDoc = buildUiBaselineDocument(ratchetScan.observed);
    if (fs.existsSync(baselinePath) && !args.has("--force-baseline")) {
      const existingDoc = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
      const checkRelaxation = evaluateUiBaseline(ratchetScan.observed, existingDoc);
      if (checkRelaxation.failures.length > 0) {
        console.error("拒绝放宽 UI 棘轮基线（--update-baseline 仅允许持平或收紧，以下项超出原基线）：");
        for (const item of checkRelaxation.failures) {
          console.error(`  - ${item.file}: ${item.message}`);
        }
        process.exit(1);
      }
    }
    fs.writeFileSync(baselinePath, `${JSON.stringify(nextDoc, null, 2)}\n`, "utf8");
    console.log(
      `已更新 UI 棘轮基线 ${relativePath(baselinePath)}（扫描 ${ratchetScan.scannedFiles} 个样式/模板文件）`
    );
    return;
  }

  const styleAndTemplateFiles = listSourceFiles(sourceDir, /\.(vue|css)$/);
  const indexHtmlPath = path.join(effectiveRootDir, "index.html");
  const indexHtmlExternalFontViolations = fs.existsSync(indexHtmlPath)
    ? findExternalFontUrlViolations(indexHtmlPath, fs.readFileSync(indexHtmlPath, "utf8"), effectiveRootDir)
    : [];
  const definedTokens = collectDefinedDesignTokensFromSources(
    styleAndTemplateFiles.map((filePath) => fs.readFileSync(filePath, "utf8"))
  );
  const uiViolations = [
    ...indexHtmlExternalFontViolations,
    ...styleAndTemplateFiles.flatMap((filePath) =>
      findUiRuleViolations(filePath, fs.readFileSync(filePath, "utf8"), effectiveRootDir)
    )
  ];
  const gridOverflowViolations = styleAndTemplateFiles.flatMap((filePath) =>
    findGridOverflowRuleViolations(filePath, fs.readFileSync(filePath, "utf8"))
  );
  const undefinedTokenViolations = listSourceFiles(sourceDir, /\.(vue|css|ts)$/).flatMap((filePath) =>
    findUndefinedDesignTokenViolations(filePath, fs.readFileSync(filePath, "utf8"), definedTokens, effectiveRootDir)
  );
  const nativeConfirmationViolations = listSourceFiles(sourceDir, /\.(vue|ts)$/).flatMap((filePath) =>
    findNativeConfirmationViolations(filePath, fs.readFileSync(filePath, "utf8"), effectiveRootDir)
  );
  const businessLanguageViolations = listSourceFiles(sourceDir, /\.(vue|ts)$/).flatMap((filePath) =>
    findBusinessLanguageViolations(filePath, fs.readFileSync(filePath, "utf8"), effectiveRootDir)
  );
  const businessDrawerViolations = listSourceFiles(sourceDir, /\.(vue|ts)$/).flatMap((filePath) =>
    findBusinessDrawerViolations(filePath, fs.readFileSync(filePath, "utf8"), effectiveRootDir)
  );
  const staleRegistryViolations =
    sourceDir === DEFAULT_SOURCE_DIR ? findStaleRegistryEntryViolations(ROOT) : [];

  if (!fs.existsSync(baselinePath)) {
    console.error(`UI 棘轮基线文件不存在: ${baselinePath}`);
    process.exit(1);
  }
  const baselineDoc = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  if (baselineDoc.schemaVersion !== 1 || typeof baselineDoc.ratchets !== "object" || baselineDoc.ratchets === null) {
    console.error("UI 棘轮基线文件格式不正确");
    process.exit(1);
  }
  const staleBaselineViolations =
    sourceDir === DEFAULT_SOURCE_DIR ? findStaleBaselineEntries(baselineDoc, ROOT) : [];
  const ratchetEvaluation = evaluateUiBaseline(ratchetScan.observed, baselineDoc);

  const violations = [
    ...staleRegistryViolations,
    ...staleBaselineViolations,
    ...uiViolations,
    ...gridOverflowViolations,
    ...undefinedTokenViolations,
    ...nativeConfirmationViolations,
    ...businessLanguageViolations,
    ...businessDrawerViolations,
    ...ratchetEvaluation.failures
  ];

  const summary = buildUiBaselineDocument(ratchetScan.observed).summary;

  if (isJson) {
    console.log(
      JSON.stringify(
        {
          scannedFiles: ratchetScan.scannedFiles,
          violations,
          shrinkable: ratchetEvaluation.shrinkable,
          summary
        },
        null,
        2
      )
    );
  }

  if (violations.length > 0) {
    if (!isJson) {
      console.error(`UI 和业务语言规则检查失败（共 ${violations.length} 项违规）：`);
      violations.forEach((violation) => console.error(`  - ${violation.file}: ${violation.message}`));
    }
    process.exit(1);
  }

  if (args.has("--strict-baseline") && ratchetEvaluation.shrinkable.length > 0) {
    if (!isJson) {
      console.error(
        `UI 棘轮基线存在 ${ratchetEvaluation.shrinkable.length} 项已消除的历史记录，请运行 --update-baseline 收紧基线：`
      );
      ratchetEvaluation.shrinkable.forEach((item) => console.error(`  - ${item.message}`));
    }
    process.exit(1);
  }

  if (!isJson) {
    console.log(
      `UI 和业务语言规则检查通过（全站 100% 纳管，扫描 ${ratchetScan.scannedFiles} 个样式/模板文件，0 项零容忍违规，0 项棘轮超限）`
    );
    if (ratchetEvaluation.shrinkable.length > 0) {
      console.log(
        `提示：有 ${ratchetEvaluation.shrinkable.length} 项存量棘轮条目已下降，可运行 node scripts/check-ui-rules.mjs --update-baseline 收紧基线。`
      );
    }
    console.log(
      `全站 UI 统一度仪表：页面私有CSS=${summary.pageScopedStyleLines}行 | 裸t-tag=${summary.rawTagInPages} | 警告按钮=${summary.warningButtonInPages} | 页面品牌蓝=${summary.brandColorInPages} | 伪图标/缩写=${summary.pseudoIconOrAbbrev} | 原始货币拼接=${summary.unsafeCurrencyConcat} | 缺骨架页=${summary.pagesMissingResponsiveSkeleton}`
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
