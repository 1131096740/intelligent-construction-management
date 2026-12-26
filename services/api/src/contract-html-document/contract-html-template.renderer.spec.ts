import { defaultNotionBillDocument, normalizeNotionBill, normalizeSimpleForm } from "./contract-simple-workbench.types";
import { Prisma } from "@prisma/client";
import {
  contractHtmlSourceFormSha256, renderContractHtmlTemplate, type ContractHtmlForm
} from "./contract-html-template.renderer";

function formFixture(): ContractHtmlForm {
  return {
    contract: {
      name: "", code: null, temporaryCode: "草稿-001", companyEntityName: "甲建设公司",
      counterparty: "乙供应公司", contractTypeKey: "material_purchase"
    },
    version: {
      changeType: "original", changeReason: null,
      draftData: { fieldValues: { signingDate: "2026-12-05", deliveryLocation: "东门 <现场>" }, specialNotes: "经双方书面确认" },
      clauseSnapshot: [{ title: "包装", content: { text: "采用可回收包装" } }],
      amountCents: 123456n, amountYuan: null, amountLimitType: "capped",
      invoiceType: "vat_special", defaultTaxRatePercent: new Prisma.Decimal(13), taxMode: "single_rate"
    },
    projectName: "施工项目",
    parties: [{ roleKey: "party_b", snapshot: { name: "乙供应公司", authorizedAgentName: "张甲", openingBank: "结算银行", bankAccount: "1234" } }],
    bills: [{
      name: "主清单", pricingMode: "tax_inclusive",
      rows: [{ itemName: "钢筋", specification: "规格一", unit: "吨", quantity: new Prisma.Decimal(2),
        unitPrice: new Prisma.Decimal("617.28"), taxInclusiveAmountCents: 123456n, taxInclusiveAmountYuan: null }]
    }],
    paymentText: "验收后按期支付。",
    paymentStages: [{ name: "验收款", triggerEvent: "验收完成", dueDays: 30, ratioBps: 5000, fixedAmountCents: null,
      requiresInvoice: true, originalText: "" }]
  };
}

describe("合同正文模板", () => {
  it.each([
    ["material_purchase", "材料采购合同", "随货检验资料"],
    ["equipment_rental", "机械设备租赁合同", "进场和退场"],
    ["labor_subcontract", "劳务分包合同", "工资支付义务"],
    ["professional_subcontract", "专业分包合同", "专业分包资质"],
    ["other", "其他合同", "按约定核验"],
    ["general_direct_payment", "其他合同", "按约定核验"]
  ])("按 %s 生成对应的签章合同", (type, title, clause) => {
    const form = formFixture();
    form.contract.contractTypeKey = type;
    const rendered = renderContractHtmlTemplate(form);
    expect(rendered.title).toBe(title);
    expect(rendered.html).toContain(clause);
    expect(rendered.html).toContain("甲方盖章");
    expect(rendered.html).toContain("乙方盖章");
    expect(rendered.html).toContain("2026-12-05");
  });

  it("使用保存的当事人、清单、付款与自定义条款", () => {
    const html = renderContractHtmlTemplate(formFixture()).html;
    for (const text of [
      "草稿-001", "施工项目", "东门 &lt;现场&gt;", "张甲", "结算银行", "1234", "增值税专用发票",
      "13%", "钢筋", "1,234.56元", "壹仟贰佰叁拾肆元伍角陆分", "验收完成后30日内支付", "50%",
      "采用可回收包装", "经双方书面确认"
    ]) expect(html).toContain(text);
    // 普通清单（bill-table）序号/单位居中，数量/单价/含税金额右对齐 num-col
    expect(html).toContain('<td class="center-col"><p class="center-col">1</p></td>');
    expect(html).toContain('<td class="center-col"><p class="center-col">吨</p></td>');
    expect(html).toContain('<td class="num-col"><p class="num-col">2</p></td><td class="num-col"><p class="num-col">617.28</p></td><td class="num-col"><p class="num-col">1,234.56</p></td>');
  });

  it("忽略无关资料与空白变动，识别实际关键信息调整并允许更换模板", () => {
    const form = formFixture();
    const original = renderContractHtmlTemplate(form);
    const originalDraft = form.version.draftData as object;
    form.version.draftData = { ...originalDraft, richBodyDocument: { revision: 3 } };
    form.projectName = " 施工项目 ";
    expect(contractHtmlSourceFormSha256(form)).toBe(original.sourceFormSha256);
    expect(renderContractHtmlTemplate(form, "labor_subcontract").sourceFormSha256).toBe(original.sourceFormSha256);
    form.version.amountLimitType = "unlimited";
    const uncapped = renderContractHtmlTemplate(form);
    expect(uncapped.sourceFormSha256).not.toBe(original.sourceFormSha256);
    expect(uncapped.html).toContain("无固定总价（按实结算）。");
    expect(uncapped.html).not.toContain("小写");
  });

  it("仅保留有值的甲乙方资料，并在价款内一次展示税务信息", () => {
    const form = formFixture();
    const bill = normalizeNotionBill({ rows: [
      { id: "steel", cells: { name: "钢筋", quantity: 100, taxRate: 13, unitPriceInclTax: 113 } }
    ] });
    form.simple = {
      form: normalizeSimpleForm({
        contractName: "材料合同", partyA: { name: " 甲建设公司 ", contactName: "王工", bankName: "待填写" },
        partyB: { name: "乙供应公司", contactName: "  " }, amountYuan: 11300, taxRatePercent: "13", invoiceType: "增值税专用发票"
      }),
      notionBill: bill
    };
    const { html } = renderContractHtmlTemplate(form);
    const parties = html.split('class="info-table"')[1].split("</table>")[0];
    expect(parties).toContain("<td><p>联系人</p></td><td><p>王工</p></td><td><p>—</p></td>");
    expect(parties).not.toMatch(/待填写|开户行|联系电话|发票类型|适用税率/);
    expect(html.match(/发票类型/gu)).toHaveLength(1);
    expect(html.match(/适用税率/gu)).toHaveLength(1);
    expect(html).toContain("合同总金额（含税）：人民币（小写）¥11,300.00元，（大写）人民币壹万壹仟叁佰元整");
    expect(html).toContain("不含税金额：¥10,000.00元");
    expect(html).toContain("税金：¥1,300.00元");
    expect(html).toContain('<td class="center-col"><p class="center-col">13%</p></td>');
    expect(html).toContain('<td class="num-col"><p class="num-col"><strong>10,000.00</strong></p></td><td class="num-col"><p class="num-col"><strong>1,300.00</strong></p></td><td class="num-col"><p class="num-col"><strong>11,300.00</strong></p></td>');
    expect(html).toContain("不含税<br>单价（元）");
    expect(html).toContain("含税<br>单价（元）");
    expect(html).toContain("不含税<br>合价（元）");
    expect(html).toContain("税金<br>（元）");
    expect(html).toContain("含税<br>合价（元）");
    expect(html).not.toContain("(元)");
    expect(html).toContain("<strong>甲方盖章</strong></p><p>甲建设公司</p>");
  });

  it("双方都无资料时省略整节，在签字区留出空白", () => {
    const form = formFixture();
    form.simple = {
      form: normalizeSimpleForm({ partyA: { name: "待填写" }, partyB: { name: "  " } }),
      notionBill: defaultNotionBillDocument()
    };
    const { html } = renderContractHtmlTemplate(form);
    expect(html).not.toMatch(/第一条\s+合同双方|一、合同双方|info-table/);
    expect(html).toContain("<strong>甲方盖章</strong></p><p>_______________</p>");
    expect(html).toContain("<strong>乙方盖章</strong></p><p>_______________</p>");
  });

  it("保留四位小数的合同价款，与金额大写一致", () => {
    const form = formFixture();
    form.version.amountYuan = new Prisma.Decimal("1234.5678");
    expect(renderContractHtmlTemplate(form).html).toContain("¥1,234.5678元，（大写）人民币壹仟贰佰叁拾肆元伍角陆分柒厘捌毫");
  });

  it("无清单且无票或 0% 税率时正文仍展示不含税金额、税金与税率", () => {
    const form = formFixture();
    form.simple = {
      form: normalizeSimpleForm({
        contractName: "无票合同", partyA: { name: "甲公司" }, partyB: { name: "乙公司" },
        amountYuan: 1000, taxRatePercent: "0", invoiceType: "无票"
      }),
      notionBill: defaultNotionBillDocument()
    };
    const { html } = renderContractHtmlTemplate(form);
    expect(html).toContain("不含税金额：¥1,000.00元");
    expect(html).toContain("税金：¥0.00元");
    expect(html).toContain("发票类型：无票");
    expect(html).toContain("适用税率：0%");
  });

  it("四位小数大写正确补「零」，负数不变号，且简易金额计算无浮点漂移", () => {
    const formZeroLi = formFixture();
    formZeroLi.version.amountYuan = new Prisma.Decimal("100.0050");
    expect(renderContractHtmlTemplate(formZeroLi).html).toContain("¥100.005元，（大写）人民币壹佰元零伍厘");

    const formZeroHao = formFixture();
    formZeroHao.version.amountYuan = new Prisma.Decimal("100.0005");
    expect(renderContractHtmlTemplate(formZeroHao).html).toContain("¥100.0005元，（大写）人民币壹佰元零伍毫");

    const formJiaoZeroHao = formFixture();
    formJiaoZeroHao.version.amountYuan = new Prisma.Decimal("100.5005");
    expect(renderContractHtmlTemplate(formJiaoZeroHao).html).toContain("¥100.5005元，（大写）人民币壹佰元伍角零伍毫");

    const formNegative = formFixture();
    formNegative.version.amountYuan = new Prisma.Decimal("-100.5000");
    const negHtml = renderContractHtmlTemplate(formNegative).html;
    expect(negHtml).toContain("¥-100.50元");
    expect(negHtml).not.toContain("-99.50");
    expect(negHtml).toContain("负人民币壹佰元伍角");

    const formFloat = formFixture();
    formFloat.simple = {
      form: normalizeSimpleForm({
        contractName: "精度测试", partyA: { name: "甲" }, partyB: { name: "乙" },
        amountYuan: 1.005, taxRatePercent: "0", invoiceType: "无票"
      }),
      notionBill: defaultNotionBillDocument()
    };
    expect(renderContractHtmlTemplate(formFloat).html).toContain("¥1.01元");
  });
});
