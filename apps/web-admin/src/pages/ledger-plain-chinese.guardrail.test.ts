import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pagesRoot = path.dirname(fileURLToPath(import.meta.url));

/** Bucket 1 core ledger page directories (available for Wave 3 site-wide expansion) */
export const BUCKET_1_PAGE_DIRS = [
  "home",
  "approval-center",
  "contracts",
  "settlements",
  "payments",
  "expense-claims",
  "spot-procurement",
  "general-procurement",
  "temporary-contract-advances",
  "loan-ledger"
] as const;

/** Bucket 2 other ledger & workspace page directories */
export const BUCKET_2_PAGE_DIRS = [
  "funds",
  "fund-flow",
  "fund-movements",
  "fund-executions",
  "clearing",
  "projects",
  "project-fund-disputes",
  "necessary-expense-reserves",
  "archives",
  "delegations",
  "search",
  "business-parties",
  "company-entities",
  "organization",
  "contract-templates",
  "settlement-templates",
  "audit",
  "settings",
  "corrections",
  "finance-reports",
  "login"
  // "payment-plans" pending merge of b2-tags-amounts-dates replacing 17「并联审批」occurrences (#93)
] as const;

export interface GuardrailRule {
  id: string;
  description: string;
  pattern: RegExp;
  fileExtensions?: readonly string[];
}

export const FORBIDDEN_AFFIX_RULES: readonly GuardrailRule[] = [
  {
    id: "header-affixed-top-sticky",
    description: "Use JgLedgerTable scroll-mode=\"viewport\" instead of :header-affixed-top sticky clone",
    pattern: /:header-affixed-top\s*=\s*"(?:LEDGER_STICKY_HEADER_AFFIX|resolveStickyHeaderAffix\()/u,
    fileExtensions: [".vue"]
  },
  {
    id: "horizontal-scroll-affixed-bottom",
    description: "Remove redundant horizontal-scroll-affixed-bottom props on tables",
    pattern: /:?horizontal-scroll-affixed-bottom(?:\s*=\s*"true")?(?=[\s/>])/u,
    fileExtensions: [".vue"]
  }
];

export const FORBIDDEN_JARGON_RULES: readonly GuardrailRule[] = [
  {
    id: "jargon-current-node",
    description: "Replace 当前节点 with 当前待办人 / 当前审批环节",
    pattern: /当前节点/u
  },
  {
    id: "jargon-parallel-approval",
    description: "Replace 并联审批 with 多人审批",
    pattern: /并联审批/u
  },
  {
    id: "jargon-parallel-done",
    description: "Replace 并联完成 with 多人审批（已批 X/Y）",
    pattern: /并联完成/u
  },
  {
    id: "jargon-parallel-finance-leader",
    description: "Replace 待财务主管与领导并联审批 with plain Chinese status",
    pattern: /待财务主管与领导并联审批/u
  },
  {
    id: "jargon-template-facts",
    description: "Replace 检查事实 / 样张事实 with 检查结果 / 样张预览",
    pattern: /检查事实|样张事实/u
  },
  {
    id: "jargon-snapshots",
    description: "Replace 档案快照 / 人员快照 / 经营快照 / 来源快照 with plain Chinese",
    pattern: /档案快照|人员快照|经营快照|来源快照/u
  }
];

export interface GuardrailViolation {
  file: string;
  line: number;
  ruleId: string;
  match: string;
}

function collectSourceFiles(dirPath: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".spec.ts")) continue;
    if (entry.name.endsWith(".vue") || entry.name.endsWith(".ts")) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

export function scanPageDirectoriesForViolations(
  directories: readonly string[],
  rules: readonly GuardrailRule[]
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];
  for (const dir of directories) {
    const absDir = path.join(pagesRoot, dir);
    for (const filePath of collectSourceFiles(absDir)) {
      const ext = path.extname(filePath);
      const applicableRules = rules.filter(
        (rule) => !rule.fileExtensions || rule.fileExtensions.includes(ext)
      );
      if (applicableRules.length === 0) continue;

      const content = readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/u);
      const relFile = path.relative(pagesRoot, filePath).replaceAll("\\", "/");
      for (let index = 0; index < lines.length; index += 1) {
        const lineText = lines[index] ?? "";
        for (const rule of applicableRules) {
          const matched = rule.pattern.exec(lineText);
          if (matched) {
            violations.push({
              file: relFile,
              line: index + 1,
              ruleId: rule.id,
              match: matched[0]
            });
          }
        }
      }
    }
  }
  return violations;
}

export const ALL_PAGE_DIRS = [
  ...BUCKET_1_PAGE_DIRS,
  ...BUCKET_2_PAGE_DIRS
] as const;

describe("ledger plain-Chinese and unified scroll guardrails (site-wide)", () => {
  it("forbids cloned affix header and bottom-affixed scrollbar props across all page directories", () => {
    const violations = scanPageDirectoriesForViolations(ALL_PAGE_DIRS, FORBIDDEN_AFFIX_RULES);
    expect(violations).toEqual([]);
  });

  it("forbids technical/system jargon across all page directories", () => {
    const violations = scanPageDirectoriesForViolations(ALL_PAGE_DIRS, FORBIDDEN_JARGON_RULES);
    expect(violations).toEqual([]);
  });

  it("enables unified viewport scrolling on standalone full-page ledgers across Bucket 1 and Bucket 2", () => {
    const viewportLedgers = [
      // Bucket 1 standalone full-page ledgers
      "approval-center/ApprovalCenterPage.vue",
      "approval-center/ApprovalDocumentsPage.vue",
      "contracts/ContractListPage.vue",
      "contracts/ContractTakeoverPage.vue",
      "contracts/components/FullContractLedgerPanel.vue",
      "contracts/components/ContractWorkbenchClassificationHub.vue",
      "settlements/SettlementListPage.vue",
      "settlements/components/FullSettlementLedgerPanel.vue",
      "payments/PaymentListPage.vue",
      "expense-claims/ExpenseClaimWorkbenchPage.vue",
      "spot-procurement/SpotProcurementWorkbenchPage.vue",
      "spot-procurement/components/SpotProcurementPaymentTabPanel.vue",
      "general-procurement/GeneralProcurementWorkbenchPage.vue",
      "temporary-contract-advances/TemporaryContractAdvanceListPage.vue",
      "loan-ledger/LoanLedgerPage.vue",
      // Bucket 2 standalone full-page ledgers
      "funds/FundsWorkbenchPage.vue",
      "funds/FundAdvanceReceiptsPanel.vue",
      "funds/FundProjectCashReturns.vue",
      "funds/NonOperatingIncomesPanel.vue",
      "funds/components/FundAccountLedgerPanel.vue",
      "fund-flow/FundFlowPage.vue",
      "fund-movements/FundMovementPage.vue",
      "fund-executions/FundExecutionWorkbenchPage.vue",
      "clearing/ClearingWorkbenchPage.vue",
      "clearing/GlobalInvoiceWorkbenchPage.vue",
      "projects/ProjectRosterPage.vue",
      "projects/HistoryExpensePage.vue",
      "projects/ProjectOperatingTakeoverPage.vue",
      "project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue",
      "necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue",
      "archives/ArchiveListPage.vue",
      "delegations/DelegationListPage.vue",
      "search/GlobalSearchPage.vue",
      "business-parties/BusinessPartyListPage.vue",
      "company-entities/CompanyEntityListPage.vue",
      "organization/OrganizationManagementPage.vue",
      "contract-templates/ContractNumberRuleReadonlyPage.vue",
      "contract-templates/ContractScenarioReadonlyPage.vue",
      "contract-templates/StandardClauseReadonlyPage.vue",
      "settlement-templates/SettlementTemplateListPage.vue",
      "audit/AuditLogPage.vue"
    ];

    for (const relPath of viewportLedgers) {
      const source = readFileSync(path.join(pagesRoot, relPath), "utf8");
      expect(source, `${relPath} should enable scroll-mode="viewport"`).toContain('scroll-mode="viewport"');
    }
  });
});
