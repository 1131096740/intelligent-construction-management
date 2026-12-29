import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import {
  BUSINESS_GLOSSARY,
  getBusinessGlossaryEntry,
  listBusinessGlossaryTerms
} from "../lib/business-glossary";
import JgBusinessHelp from "./JgBusinessHelp.vue";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const TPopupStub = defineComponent({
  name: "TPopup",
  setup(_, { slots }) {
    return () => h("span", { class: "t-popup-stub" }, [slots.default?.(), slots.content?.()]);
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  props: { ariaLabel: { type: String, default: "" } },
  setup(props, { slots }) {
    return () =>
      h("span", { class: "t-button-stub", "data-aria-label": props.ariaLabel }, slots.default?.());
  }
});

describe("business-glossary and JgBusinessHelp (#675 M3)", () => {
  it("contains 20+ plain-Chinese construction-finance glossary terms and resolves aliases", () => {
    const terms = listBusinessGlossaryTerms();
    expect(terms.length).toBeGreaterThanOrEqual(20);

    const requiredTerms = [
      "含税合同额",
      "结算审定价",
      "应付未付",
      "已批待付",
      "实付净额",
      "归档生效",
      "清分授权",
      "经营净现金流",
      "暂估/待票"
    ] as const;

    for (const term of requiredTerms) {
      const entry = getBusinessGlossaryEntry(term);
      expect(entry, `Missing glossary term: ${term}`).not.toBeNull();
      expect(entry!.description.length).toBeGreaterThan(10);
      expect(entry!.description).not.toMatch(/Forbidden|snapshot|workflow|API|limit|offset/i);
    }

    expect(getBusinessGlossaryEntry("双签归档生效")?.key).toBe("归档生效");
    expect(getBusinessGlossaryEntry("清分")?.key).toBe("清分授权");
    expect(getBusinessGlossaryEntry("不存在的术语")).toBeNull();
    expect(Object.keys(BUSINESS_GLOSSARY).length).toBeGreaterThanOrEqual(20);
  });

  it("renders accessible TDesign popup help icon for glossary terms and omits when empty", async () => {
    const app = createSSRApp(JgBusinessHelp, { term: "经营净现金流" });
    app.component("t-popup", TPopupStub);
    app.component("t-button", TButtonStub);
    const html = await renderToString(app);
    expect(html).toContain("经营净现金流");
    expect(html).toContain("实际到账收款");
    expect(html).toContain('data-aria-label="经营净现金流业务释义"');

    const emptyApp = createSSRApp(JgBusinessHelp, { term: "未知词汇" });
    emptyApp.component("t-popup", TPopupStub);
    emptyApp.component("t-button", TButtonStub);
    const emptyHtml = await renderToString(emptyApp);
    expect(emptyHtml).not.toContain("t-popup-stub");
  });

  it("is mounted on ProjectOperatingOverviewPage accounting tables and shared BusinessStatusSummary cards", () => {
    const overview = fs.readFileSync(
      path.join(srcRoot, "pages/projects/ProjectOperatingOverviewPage.vue"),
      "utf8"
    );
    expect(overview).toContain("<JgAccountingTable");
    expect(overview).toContain('help-term="经营净现金流"');
    expect(overview).toContain('help-term="含税合同额"');

    const accountingTable = fs.readFileSync(
      path.join(srcRoot, "components/JgAccountingTable.vue"),
      "utf8"
    );
    expect(accountingTable).toContain("<JgBusinessHelp");

    const summary = fs.readFileSync(path.join(srcRoot, "components/BusinessStatusSummary.vue"), "utf8");
    expect(summary).toContain("<JgBusinessHelp");

    const helpSource = fs.readFileSync(path.join(srcRoot, "components/JgBusinessHelp.vue"), "utf8");
    expect(helpSource).toContain("@media (pointer: coarse)");
    expect(helpSource).toContain("min-width: 44px");
    expect(helpSource).toContain("height: 44px");
    expect(helpSource).toContain("min-width: 36px");
    expect(helpSource).toContain("overflow: visible");

    const balancesSource = fs.readFileSync(path.join(srcRoot, "components/ContractFinancialBalances.vue"), "utf8");
    expect(balancesSource).toContain("grid-template-columns: repeat(3, minmax(0, 1fr))");
    expect(balancesSource).toContain("white-space: nowrap");
  });
});
