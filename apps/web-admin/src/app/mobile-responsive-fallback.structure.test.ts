import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function source(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function collectFilesRecursively(dir: string, predicate: (filePath: string) => boolean): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(fullPath, predicate));
    } else if (predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function extractMobileMediaBlock(css: string): string {
  const blocks: string[] = [];
  const startPattern = /@media\s*\(max-width:\s*767px\)\s*\{/g;
  let match: RegExpExecArray | null;

  while ((match = startPattern.exec(css)) !== null) {
    let depth = 1;
    let cursor = match.index + match[0].length;
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === "{") depth += 1;
      else if (css[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    blocks.push(css.slice(match.index + match[0].length, cursor - 1));
  }

  return blocks.join("\n");
}

describe("mobile responsive fallback structure guards", () => {
  it("provides @media (max-width: 767px) fallbacks alongside @container rules in shared headers and shells", () => {
    const detailHeader = source("../components/JgDetailHeader.vue");
    const detailMobile = extractMobileMediaBlock(detailHeader);
    expect(detailHeader).toContain("@container jg-detail-header (max-width: 760px)");
    expect(detailMobile).toContain(".jg-detail-header__layout");
    expect(detailMobile).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(detailHeader).toContain("fit-content(");
    expect(detailHeader).toMatch(/\.jg-detail-header__main\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*overflow:\s*hidden;/s);
    const codeBlock = detailHeader.match(/\.jg-detail-header__code\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(codeBlock).not.toContain("display: inline-block");

    const pageHeader = source("../components/JgPageHeader.vue");
    const pageHeaderMobile = extractMobileMediaBlock(pageHeader);
    expect(pageHeader).toContain("@container jg-page-header (max-width: 720px)");
    expect(pageHeader).toMatch(/\.jg-page-header__layout\s*\{[^}]*flex-wrap:\s*wrap;/s);
    expect(pageHeaderMobile).toContain("flex-direction: column;");

    const workbenchShell = source("../components/JgWorkbenchShell.vue");
    const workbenchMobile = extractMobileMediaBlock(workbenchShell);
    expect(workbenchShell).toContain("container-name: jg-page jg-workbench-shell;");
    expect(workbenchShell).toContain("@container jg-workbench-shell (max-width: 620px)");
    expect(workbenchMobile).toContain(".jg-workbench-shell");
  });

  it("declares jg-page container and mobile fallbacks in approval-detail-layout.css and JgApprovalDetailShell.vue", () => {
    const approvalCss = source("./approval-detail-layout.css");
    const approvalShell = source("../components/JgApprovalDetailShell.vue");
    const approvalMobile = extractMobileMediaBlock(approvalCss);

    expect(approvalCss).toMatch(/\.jg-approval-detail-shell\s*\{[^}]*container-name:\s*jg-page;[^}]*container-type:\s*inline-size;/s);
    expect(approvalShell).toContain("container-name: jg-page;");
    expect(approvalShell).toContain("container-type: inline-size;");
    expect(approvalCss).toContain("@container jg-page (max-width: 640px)");
    expect(approvalMobile).toContain(".meta-grid");
    expect(approvalMobile).toContain(".content-panel");
    expect(approvalMobile).toContain(".action-title");
    expect(approvalMobile).toContain(".section-heading");
    expect(approvalMobile).toContain(".flow-row");
  });

  it("protects TDesign card/alert/filled-radio, panel/section headings, responsive grids, and mono codes on mobile", () => {
    const responsiveCss = source("./responsive-layout.css");
    const mobileBlock = extractMobileMediaBlock(responsiveCss);

    expect(mobileBlock).toContain(".t-card__header");
    expect(mobileBlock).toContain(".t-card__header-wrapper");
    expect(mobileBlock).toContain(".t-card__title");
    expect(mobileBlock).toContain(".t-card__actions");
    expect(mobileBlock).toContain(".t-alert__message");
    expect(mobileBlock).toContain(".t-alert__description");
    expect(mobileBlock).toContain(".jg-panel-header");
    expect(mobileBlock).toContain(".section-heading");
    expect(mobileBlock).toContain(".t-radio-group.t-radio-group--filled");
    expect(mobileBlock).toContain(".t-radio-group__bg-block");
    expect(mobileBlock).toContain(".jg-responsive-grid--four");
    expect(mobileBlock).toContain(".jg-responsive-grid--three");
    expect(mobileBlock).toContain(".jg-responsive-grid--two");
    expect(mobileBlock).toContain(".jg-responsive-split");
    expect(mobileBlock).toContain(".jg-copy-text__value.jg-mono-code");
  });

  it("ensures EVERY .vue file and app/*.css file with narrow @container rules has a paired @media (max-width: ...) fallback", () => {
    const srcDir = fileURLToPath(new URL("..", import.meta.url));
    const appDir = fileURLToPath(new URL(".", import.meta.url));
    const vueFiles = collectFilesRecursively(srcDir, (filePath) => filePath.endsWith(".vue"));
    const appCssFiles = readdirSync(appDir)
      .filter((name) => name.endsWith(".css"))
      .map((name) => join(appDir, name))
      .sort();
    const targetFiles = [...vueFiles, ...appCssFiles];

    const narrowContainerPattern = /@container[^{]*(?:\(\s*max-width\s*:|\(\s*width\s*<)/u;
    const mobileMediaPattern = /@media[^{]*\(\s*max-width\s*:/u;

    const filesWithNarrowContainer: string[] = [];
    const missingFallbacks: string[] = [];

    for (const filePath of targetFiles) {
      const content = readFileSync(filePath, "utf8");
      if (narrowContainerPattern.test(content)) {
        const rel = relative(srcDir, filePath).replaceAll("\\", "/");
        filesWithNarrowContainer.push(rel);
        if (!mobileMediaPattern.test(content)) {
          missingFallbacks.push(rel);
        }
      }
    }

    expect(filesWithNarrowContainer.length).toBeGreaterThanOrEqual(50);
    expect(missingFallbacks).toEqual([]);
  });

  it("guards shared cards, fieldsets, dialogs, and summary components against mobile flex/grid squeeze", () => {
    const approvalProgress = source("../components/ApprovalProgressPanel.vue");
    expect(extractMobileMediaBlock(approvalProgress)).toContain(".approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel)");

    const contractDiff = source("../components/JgContractDiffView.vue");
    expect(extractMobileMediaBlock(contractDiff)).toContain(".diff-row__columns");

    const statusSummary = source("../components/BusinessStatusSummary.vue");
    expect(extractMobileMediaBlock(statusSummary)).toContain(".business-status-summary--metrics");

    const filterBar = source("../components/JgFilterBar.vue");
    expect(extractMobileMediaBlock(filterBar)).toContain(".jg-filter-bar__row");

    const paymentSummary = source("../components/PaymentConfirmationSummary.vue");
    expect(extractMobileMediaBlock(paymentSummary)).toContain(".payment-confirmation-summary dl");

    const autoPool = source("../components/FundSourceAutoPoolFieldset.vue");
    expect(extractMobileMediaBlock(autoPool)).toContain(".jg-auto-pool-fieldset__summary");

    const sensitiveDialog = source("../components/SensitiveActionDialog.vue");
    expect(extractMobileMediaBlock(sensitiveDialog)).toContain(".sensitive-action-dialog__fact-row");

    const healthCard = source("../components/JgSystemHealthCard.vue");
    expect(healthCard).toContain("minmax(min(240px, 100%), 1fr)");

    const actionPanel = source("../components/BusinessActionPanel.vue");
    expect(actionPanel).toContain("minmax(min(220px, 100%), 1fr)");

    const mergedNotice = source("../components/MergedReimbursementNoticeCard.vue");
    expect(mergedNotice).toContain("minmax(min(180px, 100%), 1fr)");

    const draftAction = source("../components/BusinessDraftAction.vue");
    expect(draftAction).toContain("minmax(96px, auto) minmax(0, 1fr)");
    expect(extractMobileMediaBlock(draftAction)).toContain(".business-draft-action__subject div");
  });
});
