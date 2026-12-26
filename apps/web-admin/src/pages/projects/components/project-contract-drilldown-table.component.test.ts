import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ProjectContractDrilldownRowReadModel } from "../../../api/core-flow-read.api";
import ProjectContractDrilldownTable from "./ProjectContractDrilldownTable.vue";

function makeRow(
  overrides: Partial<ProjectContractDrilldownRowReadModel>
): ProjectContractDrilldownRowReadModel {
  return {
    contractKey: "c-1",
    contractCode: "HT-2026-001",
    contractName: "钢筋采购合同",
    contractKindLabel: "表内合同",
    contractRelationship: "inside",
    isInternalUpward: false,
    counterpartyName: "华南钢材有限公司",
    settledCents: "10000000",
    paidCents: "4000000",
    unpaidCents: "6000000",
    approvalPendingRequestCents: "0",
    approvedPendingPaymentCents: "0",
    detailPath: "/合同管理/c-1",
    ...overrides
  };
}

async function renderDrilldown(props: {
  rows: ProjectContractDrilldownRowReadModel[];
  projectId: string;
  ourCompanyName?: string;
  isSelfOperated?: boolean;
}) {
  const tableStub = defineComponent({
    name: "TTable",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => {
        const rows = Array.isArray(attrs.data)
          ? (attrs.data as Record<string, unknown>[])
          : [];
        const columns = Array.isArray(attrs.columns)
          ? (attrs.columns as Array<{ colKey: string }>)
          : [];
        return h(
          "div",
          { "data-stub": "TTable" },
          rows.map((row, idx) =>
            h(
              "div",
              { key: String(row.contractKey ?? idx), "data-contract-key": String(row.contractKey ?? idx) },
              columns.map((col) =>
                h("div", { "data-col": col.colKey }, slots[col.colKey]?.({ row }) ?? "")
              )
            )
          )
        );
      };
    }
  });

  const app = createSSRApp({
    render: () => h(ProjectContractDrilldownTable, props)
  });
  app.component("TTable", tableStub);
  app.component(
    "TTag",
    defineComponent({
      name: "TTag",
      setup(_p, { slots }) {
        return () => h("span", slots.default?.());
      }
    })
  );
  app.component(
    "TLink",
    defineComponent({
      name: "TLink",
      setup(_p, { attrs, slots }) {
        return () => h("a", attrs, slots.default?.());
      }
    })
  );
  return renderToString(app);
}

describe("ProjectContractDrilldownTable bilateral party display", () => {
  it("aligns with backend contract semantics (partyA=signingParty||ourCompanyName, partyB=counterpartyName) across inside, outside, and upward contracts", async () => {
    const html = await renderDrilldown({
      projectId: "proj-1",
      ourCompanyName: "云南建工总承包有限公司",
      rows: [
        makeRow({
          contractKey: "down-fallback",
          contractCode: "HT-DOWN-01",
          contractName: "钢筋采购合同",
          contractRelationship: "inside",
          signingParty: null,
          counterpartyName: "华南钢材有限公司"
        }),
        makeRow({
          contractKey: "down-explicit",
          contractCode: "HT-DOWN-02",
          contractName: "劳务分包合同",
          contractRelationship: "outside",
          contractKindLabel: "表外合同",
          signingParty: "合作施工企业甲",
          counterpartyName: "云南劳务分包队"
        }),
        makeRow({
          contractKey: "upward-1",
          contractCode: "HT-UP-01",
          contractName: "对上总承包分包协议",
          contractRelationship: "upward",
          contractKindLabel: "对上合同",
          isInternalUpward: true,
          signingParty: "合作施工企业甲",
          counterpartyName: "云南建工总承包有限公司"
        })
      ]
    });

    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(html).toContain('data-testid="jg-party-pair"');
    // Downstream falling back to ourCompanyName
    expect(plainText).toContain("甲方 云南建工总承包有限公司 乙方 华南钢材有限公司");
    // Downstream preferring explicit row.signingParty
    expect(plainText).toContain("甲方 合作施工企业甲 乙方 云南劳务分包队");
    // Upward preserves backend Party A (construction enterprise) -> Party B (our company)
    expect(plainText).toContain("甲方 合作施工企业甲 乙方 云南建工总承包有限公司");
  });
});
