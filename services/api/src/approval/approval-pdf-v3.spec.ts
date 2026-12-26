import { PDFDocument } from "pdf-lib";
import { renderExpenseClaimApprovalForm } from "../expense-claim/expense-claim-approval-form-renderer";
import { sharedChromiumPool, type SharedChromiumContext } from "../pdf/shared-chromium.service";
import { renderSpotProcurementApprovalForm } from "../spot-procurement/spot-procurement-form-renderer";
import {
  buildApprovalA4FooterTemplate,
  buildApprovalFormV3Html,
  closeApprovalPdfBrowser,
  renderApprovalFormV3Pdf
} from "./approval-pdf-html-renderer";
import { detectUnexpectedEnglishTokens } from "./approval-pdf-labels";
import { pdfPublicTextItems } from "./approval-pdf-text.test-support";
import { buildV3DocumentFromRenderInput } from "./approval-pdf-v3-mapper";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

function extractText(buffer: Buffer): string {
  return pdfPublicTextItems(buffer)
    .map((item) => item.text)
    .join(" ")
    .replace(/戶/gu, "户");
}

function compactText(text: string): string {
  return text.replace(/\s+/gu, "");
}

describe("Approval PDF V3.1 formal凭证版式、A4/A5纸张约束与零英文泄露防线", () => {
  afterAll(async () => {
    await closeApprovalPdfBrowser();
  });

  it("renders A4 contract approval with explicit Party A & Party B, 签名 column, and zero leaked English", async () => {
    const buffer = await renderApprovalFormV3Pdf(
      buildV3DocumentFromRenderInput({
        businessType: "contract_version",
        title: "合同审批单",
        companyName: "四川××建设工程有限公司",
        businessCode: "HT-2026-0094",
        applicantName: "赵磊",
        summary: [
          { label: "合同名称", value: "锦江新城二期商品混凝土采购合同" },
          { label: "甲方", value: "四川××建设工程有限公司" },
          { label: "乙方", value: "成都兴源新型建材有限公司" },
          { label: "所属项目", value: "锦江新城二期主体施工总承包项目" },
          { label: "合同类型", value: "material_purchase" },
          { label: "合同金额", value: "1,860,000.00 元" },
          { label: "版本号", value: "第 1 版" },
          { label: "特别约定及补充条款", value: "按月对账，次月15日前付80%" },
          { label: "资质与参考附件", value: "共 2 份：比价单、营业执照" }
        ],
        nodes: [],
        logs: [
          {
            approvedRoleKey: "material_director",
            name: "杨东旭",
            position: "material_director",
            signedAt: "2026-12-06 10:12",
            comment: "同意签约",
            relationship: "",
            signature: PNG_1X1
          }
        ]
      })
    );

    const pdf = await PDFDocument.load(buffer);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
    expect(pdf.getPage(0).getHeight()).toBeCloseTo(841.89, 0);

    const text = extractText(buffer);
    expect(text).toContain("合同审批单");
    expect(text).toContain("甲方");
    expect(text).toContain("乙方");
    expect(text).toContain("四川××建设工程有限公司");
    expect(text).toContain("成都兴源新型建材有限公司");
    expect(text).toContain("材料采购");
    expect(text).toContain("物资部主管");
    expect(text).toContain("签名");
    expect(text).not.toContain("电子签名");
    expect(detectUnexpectedEnglishTokens(text)).toEqual([]);
  });

  it("renders A4 project payment approval with explicit 付款方 & 收款方, cumulative summary, and zero leaked English", async () => {
    const buffer = await renderApprovalFormV3Pdf(
      buildV3DocumentFromRenderInput({
        businessType: "payment_request",
        title: "项目付款审批表",
        companyName: "四川××建设工程有限公司",
        businessCode: "FK-2026-0418",
        applicantName: "赵磊",
        summary: [
          { label: "项目名称", value: "锦江新城二期项目" },
          { label: "申请日期", value: "2026-12-06" },
          { label: "付款主体", value: "四川××建设工程有限公司" },
          { label: "收款方名称", value: "四川宏达建材供应链有限公司" },
          { label: "合同名称", value: "钢材集中采购合同" },
          { label: "合同编号", value: "HT-2026-0082" },
          { label: "付款方式", value: "bank_transfer" },
          { label: "付款类型", value: "settlement" },
          { label: "合同金额", value: "2,450,000.00 元" },
          { label: "累计生效结算金额", value: "1,620,000.00 元" },
          { label: "累计已付款", value: "809,500.00 元" },
          { label: "本次付款金额", value: "486,500.00 元" },
          { label: "付款事由", value: "第3期钢材结算进度款" }
        ],
        nodes: [],
        logs: [
          {
            approvedRoleKey: "material_director",
            name: "杨东旭",
            position: "物资部主管",
            signedAt: "2026-12-06 09:42",
            comment: "同意付款",
            relationship: "受项目经理委托代批",
            signature: PNG_1X1
          }
        ]
      })
    );

    const pdf = await PDFDocument.load(buffer);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
    expect(pdf.getPage(0).getHeight()).toBeCloseTo(841.89, 0);

    const text = extractText(buffer);
    expect(text).toContain("付款方");
    expect(text).toContain("收款方");
    expect(text).toContain("银行转账");
    expect(text).toContain("结算付款");
    expect(text).toContain("受项目经理委托代批");
    expect(detectUnexpectedEnglishTokens(text)).toEqual([]);
  });

  it("enforces strict 1-page A5 landscape on 16-item expense claim (fallback A), translates paymentMethod, and shows 付款方/收款方", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "reimbursement",
      code: "BX-2026-0832",
      companyName: "四川××建设工程有限公司",
      projectName: "锦江新城二期项目",
      applicantName: "孙浩",
      handlerName: "孙浩",
      submittedAt: new Date("2026-12-06T00:00:00Z"),
      reason: "驻场验货差旅费与现场办公耗材报销",
      requestedAmountCents: 682000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 682000n,
      paymentMethod: "bank_transfer",
      payeeName: "孙浩",
      loanExpectedClearanceAt: null,
      lines: Array.from({ length: 16 }, (_, idx) => ({
        sortOrder: idx + 1,
        expenseCategory: idx % 3 === 0 ? "差旅住宿费" : idx % 3 === 1 ? "交通加油费" : "现场办公费",
        occurredOn: new Date("2026-12-03T00:00:00Z"),
        purpose: `驻场差旅及办公支出明细 ${idx + 1}`,
        quantity: "1",
        receiptCount: 1,
        amountCents: 42625n
      })),
      approvals: [
        { name: "李敏", position: "comprehensive_director", comment: "同意", signedAt: new Date("2026-12-06T10:05:00Z"), signature: PNG_1X1 },
        { name: "王强", position: "project_manager", comment: "同意", signedAt: new Date("2026-12-06T11:20:00Z"), signature: PNG_1X1 },
        { name: "周明", position: "finance_director", comment: "票据核验无误", signedAt: new Date("2026-12-06T15:10:00Z"), signature: PNG_1X1 },
        { name: "总经办", position: "chairman", comment: "同意报销", signedAt: new Date("2026-12-07T09:05:00Z"), signature: PNG_1X1 }
      ]
    });

    const pdf = await PDFDocument.load(buffer);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
    expect(pdf.getPage(0).getHeight()).toBeCloseTo(419.53, 0);

    const text = extractText(buffer);
    expect(text).toContain("付款方");
    expect(text).toContain("收款方");
    expect(text).toContain("银行转账");
    expect(text).toContain("共 16 条明细");
    expect(text).not.toContain("bank_transfer");
    expect(detectUnexpectedEnglishTokens(text)).toEqual([]);
  });

  it("enforces strict 1-page A5 landscape on spot procurement application (12 items) and spot payment with 付款方/收款方", async () => {
    const appBuffer = await renderSpotProcurementApprovalForm({
      kind: "application",
      projectName: "锦江新城二期项目",
      procurementCode: "LXCG-2026-0211",
      applicationDepartment: "工程部",
      applicationName: "周洋",
      purchaserDepartment: "物资部",
      purchaserName: "周洋",
      requestedArrivalAt: new Date("2026-12-08T00:00:00Z"),
      reason: "3#楼二次结构辅材急用",
      lines: Array.from({ length: 12 }, (_, idx) => ({
        materialName: `膨胀螺栓型号${idx + 1}`,
        specification: "M12×100",
        unit: "套",
        quantity: "100",
        note: "急用"
      })),
      approvals: [
        { name: "杨东旭", position: "material_director", signedAt: "2026-12-06 09:00", comment: "同意", relationship: "", signature: PNG_1X1 },
        { name: "王强", position: "project_manager", signedAt: "2026-12-06 09:30", comment: "同意", relationship: "", signature: PNG_1X1 }
      ],
      signatures: {
        materialDirector: { name: "杨东旭", signedAt: new Date(), signature: PNG_1X1 },
        projectManager: { name: "王强", signedAt: new Date(), signature: PNG_1X1 }
      }
    });

    const appPdf = await PDFDocument.load(appBuffer);
    expect(appPdf.getPageCount()).toBe(1);
    expect(appPdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
    expect(appPdf.getPage(0).getHeight()).toBeCloseTo(419.53, 0);
    const appText = extractText(appBuffer);
    expect(appText).toContain("其余 8 项材料");
    expect(detectUnexpectedEnglishTokens(appText)).toEqual([]);

    const payBuffer = await renderSpotProcurementApprovalForm({
      kind: "payment",
      projectName: "锦江新城二期项目",
      procurementCode: "LXCG-2026-0211",
      paymentCode: "LXFK-2026-0197",
      submittedAt: new Date("2026-12-06T00:00:00Z"),
      payerCompanyName: "四川××建设工程有限公司",
      payeeName: "高新区鑫源五金建材经营部",
      reason: "二次结构辅材货到付款",
      amountCents: 845000n,
      supplierBalanceAmountCents: 45000n,
      companyPaymentAmountCents: 800000n,
      paymentTypeLabel: "公司直付",
      paymentMethodLabel: "网银转账",
      primaryPaymentChannel: "农行成都高新支行",
      handlerName: "周洋",
      approvals: [
        { name: "杨东旭", position: "material_director", signedAt: "2026-12-06 14:02", comment: "同意", relationship: "", signature: PNG_1X1 },
        { name: "王强", position: "project_manager", signedAt: "2026-12-06 14:48", comment: "同意", relationship: "", signature: PNG_1X1 },
        { name: "周明", position: "finance_director", signedAt: "2026-12-06 16:30", comment: "同意", relationship: "", signature: PNG_1X1 },
        { name: "总经办", position: "chairman", signedAt: "2026-12-07 09:22", comment: "同意", relationship: "", signature: PNG_1X1 }
      ],
      signatures: {
        comprehensiveDirector: { name: "杨东旭", signedAt: new Date(), signature: PNG_1X1 },
        projectManager: { name: "王强", signedAt: new Date(), signature: PNG_1X1 },
        financeDirector: { name: "周明", signedAt: new Date(), signature: PNG_1X1 },
        finalApprover: { name: "总经办", signedAt: new Date(), signature: PNG_1X1 }
      }
    });

    const payPdf = await PDFDocument.load(payBuffer);
    expect(payPdf.getPageCount()).toBe(1);
    expect(payPdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
    expect(payPdf.getPage(0).getHeight()).toBeCloseTo(419.53, 0);
    const payText = extractText(payBuffer);
    expect(payText).toContain("付款方");
    expect(payText).toContain("收款方");
    expect(payText).toContain("高新区鑫源五金建材经营部");
    expect(payText).toContain("余额抵扣");
    expect(detectUnexpectedEnglishTokens(payText)).toEqual([]);
  });

  it("labels generic A5 submitter as 经办人 for outbound_loan/contract_seal/company_transfer/temporary_contract_advance and renders dual parties + bank details for temporary_contract_advance", async () => {
    for (const businessType of ["outbound_loan", "contract_seal", "company_transfer"] as const) {
      const doc = buildV3DocumentFromRenderInput({
        businessType,
        title: "通用审批单",
        companyName: "四川建工有限公司",
        businessCode: `CODE-${businessType}`,
        applicantName: "经办人周",
        summary: [{ label: "借款人", value: "外部合作方甲" }],
        nodes: [],
        logs: []
      });
      expect(doc.metaItems).toEqual([{ label: "经办人", value: "经办人周" }]);
    }

    const advanceDoc = buildV3DocumentFromRenderInput({
      businessType: "temporary_contract_advance",
      title: "待补合同暂付款审批单",
      companyName: "四川建工有限公司",
      businessCode: "ZFK-2026-009",
      applicantName: "经办人林",
      summary: [
        { label: "所属项目", value: "锦江二期项目" },
        { label: "付款方", value: "四川建工有限公司" },
        { label: "收款方", value: "成都砼业有限公司" },
        { label: "开户银行", value: "招商银行成都分行" },
        { label: "收款账号", value: "6225880100001234" },
        { label: "申请金额", value: "120,000.00 元" }
      ],
      nodes: [],
      logs: [
        {
          approvedRoleKey: "chairman",
          name: "总经办",
          position: "董事长",
          signedAt: "2026-12-15 10:00",
          comment: "同意",
          relationship: "",
          signature: PNG_1X1
        }
      ]
    });

    expect(advanceDoc.metaItems).toEqual([{ label: "经办人", value: "经办人林" }]);
    expect(advanceDoc.primaryParties).toEqual({
      leftLabel: "付款方",
      leftValue: "四川建工有限公司",
      rightLabel: "收款方",
      rightValue: "成都砼业有限公司"
    });

    const buffer = await renderApprovalFormV3Pdf(advanceDoc);
    const pdf = await PDFDocument.load(buffer);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
    expect(pdf.getPage(0).getHeight()).toBeCloseTo(419.53, 0);

    const compact = compactText(extractText(buffer));
    expect(compact).toContain("经办人：经办人林");
    expect(compact).toContain("付款方四川建工有限公司");
    expect(compact).toContain("收款方成都砼业有限公司");
    expect(compact).toContain("招商银行成都分行");
    expect(compact).toContain("6225880100001234");
  });

  it("does not fabricate 银行转账 in payment_request V3 mapping when 付款方式 is —", () => {
    const doc = buildV3DocumentFromRenderInput({
      businessType: "payment_request",
      title: "项目付款审批表",
      companyName: "四川建工有限公司",
      businessCode: "FK-2026-999",
      applicantName: "经办人甲",
      summary: [
        { label: "付款主体", value: "四川建工有限公司" },
        { label: "收款方名称", value: "宏达建材" },
        { label: "付款方式", value: "—" },
        { label: "计划付款日期", value: "2026-12-30" },
        { label: "本次付款金额", value: "50,000.00 元" }
      ],
      nodes: [],
      logs: []
    });

    expect(doc.infoFields.find((f) => f.label === "付款方式")).toBeUndefined();
    expect(doc.infoFields.find((f) => f.label === "计划付款日期")).toEqual({
      label: "计划付款日期",
      value: "2026-12-30"
    });
  });

  it("prioritizes Songti/Serif CJK fonts ahead of Noto Sans SC in .doc-title across A4 and A5 approval forms", () => {
    for (const paper of ["A4_PORTRAIT", "A5_LANDSCAPE"] as const) {
      const html = buildApprovalFormV3Html({
        paper,
        title: "合同审批单",
        code: "HT-2026-FONT-01",
        infoFields: [{ label: "合同名称", value: "字体优先级测试" }],
        approvals: []
      });
      const match = html.match(/\.doc-title\s*\{[^}]*font-family:\s*([^;]+);/u);
      expect(match).not.toBeNull();
      const fontList = match![1].split(",").map((item) => item.trim().replace(/^["']|["']$/gu, ""));
      const notoSerifIdx = fontList.indexOf("Noto Serif CJK SC");
      const sourceHanSerifIdx = fontList.indexOf("Source Han Serif SC");
      const songtiIdx = fontList.indexOf("Songti SC");
      const simSunIdx = fontList.indexOf("SimSun");
      const notoSansCjkIdx = fontList.indexOf("Noto Sans CJK SC");
      const sourceHanSansIdx = fontList.indexOf("Source Han Sans SC");
      const notoSansIdx = fontList.indexOf("Noto Sans SC");

      expect(fontList[0]).toBe("Liberation Serif");
      expect(songtiIdx).toBeGreaterThan(-1);
      expect(notoSerifIdx).toBeGreaterThan(-1);
      expect(sourceHanSerifIdx).toBeGreaterThan(-1);
      expect(simSunIdx).toBeGreaterThan(-1);
      expect(notoSansCjkIdx).toBeGreaterThan(-1);
      expect(sourceHanSansIdx).toBeGreaterThan(-1);
      expect(notoSansIdx).toBeGreaterThan(-1);
      expect(songtiIdx).toBeLessThan(notoSansCjkIdx);
      expect(notoSerifIdx).toBeLessThan(notoSansCjkIdx);
      expect(sourceHanSerifIdx).toBeLessThan(notoSansCjkIdx);
      expect(simSunIdx).toBeLessThan(notoSansCjkIdx);
      expect(songtiIdx).toBeLessThan(notoSansIdx);
      expect(notoSerifIdx).toBeLessThan(notoSansIdx);
      expect(sourceHanSerifIdx).toBeLessThan(notoSansIdx);
      expect(simSunIdx).toBeLessThan(notoSansIdx);
      expect(notoSansCjkIdx).toBeLessThan(notoSansIdx);
      expect(sourceHanSansIdx).toBeLessThan(notoSansIdx);
      expect(fontList[fontList.length - 1]).toBe("serif");

      const bodyMatch = html.match(/body\s*\{[^}]*font-family:\s*([^;]+);/u);
      expect(bodyMatch).not.toBeNull();
      const bodyFonts = bodyMatch![1].split(",").map((item) => item.trim().replace(/^["']|["']$/gu, ""));
      expect(bodyFonts.indexOf("Noto Sans CJK SC")).toBeGreaterThan(-1);
      expect(bodyFonts.indexOf("Source Han Sans SC")).toBeGreaterThan(-1);
      expect(bodyFonts.indexOf("Noto Sans CJK SC")).toBeLessThan(bodyFonts.indexOf("Noto Sans SC"));
      expect(bodyFonts.indexOf("Source Han Sans SC")).toBeLessThan(bodyFonts.indexOf("Noto Sans SC"));
    }
  });

  it("uses separate-border cell frames, tabular-nums on .cell-money, line-break: strict, Latin-first font stack, and 14mm A4 bottom margin", () => {
    const a4Html = buildApprovalFormV3Html({
      paper: "A4_PORTRAIT",
      title: "合同审批单",
      code: "HT-2026-CSS-01",
      infoFields: [{ label: "合同金额", value: "1,000,000.00 元", emphasis: "money" }],
      approvals: []
    });
    expect(a4Html).toContain("margin: 12mm 13mm 14mm 13mm;");
    expect(a4Html).toContain("border-collapse: separate;");
    expect(a4Html).not.toContain("border-collapse: collapse;");
    expect(a4Html).toContain("line-break: strict;");
    expect(a4Html).toContain('"JG PDF Inter"');
    expect(a4Html).toMatch(/\.cell-money\s*\{[^}]*font-variant-numeric:\s*tabular-nums lining-nums;/u);
    expect(a4Html).toMatch(/\.cell-money\s*\{[^}]*font-feature-settings:\s*"tnum" 1,\s*"lnum" 1;/u);

    const a5Html = buildApprovalFormV3Html({
      paper: "A5_LANDSCAPE",
      title: "费用报销审批单",
      code: "BX-2026-CSS-01",
      infoFields: [{ label: "申请金额", value: "1,200.00 元", emphasis: "money" }],
      approvals: []
    });
    expect(a5Html).toContain("margin: 6mm 9mm;");
    expect(a5Html).toContain("border-collapse: separate;");
    expect(a5Html).not.toContain("border-collapse: collapse;");

    const footerTpl = buildApprovalA4FooterTemplate();
    expect(footerTpl).toContain("font-size:7.5pt");
    expect(footerTpl).toContain("Noto Sans CJK SC");
    expect(footerTpl).toContain("Noto Sans SC");
    expect(footerTpl.indexOf("Noto Sans CJK SC")).toBeLessThan(footerTpl.indexOf("Noto Sans SC"));
    expect(footerTpl).toContain("pageNumber");
    expect(footerTpl).toContain("totalPages");
  });

  it("enables displayHeaderFooter pagination on A4 multi-page Project Fund Plan (zero balances, watermark intact) and strictly disables footer on A5", async () => {
    const fundPlanDoc = buildV3DocumentFromRenderInput({
      businessType: "project_fund_plan",
      title: "项目资金计划审批单",
      companyName: "",
      businessCode: "ZJJH-20261226-009",
      applicantName: "李经办",
      summary: [],
      nodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }],
      logs: [
        {
          approvedRoleKey: "chairman",
          name: "王董事长",
          position: "董事长",
          signedAt: "2026-12-26 11:00",
          comment: "同意按计划执行",
          relationship: "",
          signature: PNG_1X1
        }
      ],
      projectFundPlan: {
        projectName: "锦江新城二期项目",
        planTitle: "锦江新城二期 第52周资金计划",
        periodLabel: "按周",
        periodRange: "2026-12-21 ~ 2026-12-27",
        remark: "岁末材料与劳务结算款",
        hideAffiliateSection: false,
        accountSubtotals: [
          { accountName: "建工一公司", itemCount: 22, plannedAmountText: "2,200,000.00 元" }
        ],
        ourCompanyTotalText: "2,200,000.00 元",
        ourCompanyTotalCents: 220_000_000n,
        ourCompanyItems: Array.from({ length: 22 }, (_, idx) => ({
          lineNo: idx + 1,
          contractName: `主体施工分包及大宗材料供应合同第 ${idx + 1} 标段`,
          payeeName: `成都示范建材供应链有限公司第 ${idx + 1} 分部`,
          sourceTypeLabel: "已签结算付款",
          plannedPayerAccountName: "建工一公司",
          requestedAmountText: "100,000.00 元",
          paymentMatterOrRemark: `第 ${idx + 1} 期进度款与主体钢材混凝土结算款项`
        })),
        affiliateTotalText: "300,000.00 元",
        affiliateTotalCents: 30_000_000n,
        affiliateItems: Array.from({ length: 6 }, (_, idx) => ({
          lineNo: 23 + idx,
          contractName: `表外周转材料租赁合同 ${idx + 1}`,
          payeeName: `宏达设备租赁公司 ${idx + 1}`,
          sourceTypeLabel: "施工企业直接付款",
          plannedPayerAccountName: null,
          requestedAmountText: "50,000.00 元",
          paymentMatterOrRemark: "月度租赁费用"
        }))
      }
    });
    fundPlanDoc.watermarkLines = ["内部受控审批单", "ZJJH-20261226-009"];

    const a4Buf = await renderApprovalFormV3Pdf(fundPlanDoc);
    const a4Pdf = await PDFDocument.load(a4Buf);
    const totalPages = a4Pdf.getPageCount();
    expect(totalPages).toBeGreaterThanOrEqual(2);
    for (const page of a4Pdf.getPages()) {
      expect(page.getWidth()).toBeCloseTo(595.28, 0);
      expect(page.getHeight()).toBeCloseTo(841.89, 0);
    }

    const items = pdfPublicTextItems(a4Buf);
    for (let p = 1; p <= totalPages; p += 1) {
      const pageCompact = items
        .filter((i) => i.page === p)
        .map((i) => i.text)
        .join("")
        .replace(/\s+/gu, "");
      expect(pageCompact).toContain(`第${p}页/共${totalPages}页`);
    }

    const fullText = extractText(a4Buf);
    expect(fullText).toContain("签名");
    expect(fullText).not.toContain("电子签名");
    expect(fullText).not.toContain("当前可用余额");
    expect(fullText).not.toContain("综合净剩余");
    expect(fullText).not.toContain("施工企业留存资金");
    expect(fullText).toContain("内部受控审批单");
    expect(fullText).toContain("2,200,000.00 元");
    expect(detectUnexpectedEnglishTokens(fullText)).toEqual([]);

    // Verify displayHeaderFooter toggle via spy for A4 vs A5
    const basePdf = await PDFDocument.create();
    basePdf.addPage([595.28, 419.53]);
    const baseBytes = Buffer.from(await basePdf.save());
    const pdfMock = jest.fn().mockResolvedValue(baseBytes);
    const withContextSpy = jest
      .spyOn(sharedChromiumPool, "withContext")
      .mockImplementation(async (run) =>
        run({
          newPage: jest.fn().mockResolvedValue({
            route: jest.fn().mockResolvedValue(undefined),
            setContent: jest.fn().mockResolvedValue(undefined),
            pdf: pdfMock,
            close: jest.fn().mockResolvedValue(undefined)
          })
        } as unknown as SharedChromiumContext)
      );
    try {
      await renderApprovalFormV3Pdf({
        paper: "A5_LANDSCAPE",
        title: "用章审批单",
        code: "YZ-2026-001",
        infoFields: [{ label: "用章事由", value: "合同盖章" }],
        approvals: []
      });
      expect(pdfMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ displayHeaderFooter: false })
      );

      await renderApprovalFormV3Pdf({
        paper: "A4_PORTRAIT",
        title: "合同审批单",
        code: "HT-2026-001",
        infoFields: [{ label: "合同名称", value: "测试合同" }],
        approvals: []
      });
      expect(pdfMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          displayHeaderFooter: true,
          margin: { top: "12mm", right: "13mm", bottom: "14mm", left: "13mm" }
        })
      );
    } finally {
      withContextSpy.mockRestore();
    }
  });

  it("applies bounded PDF_CHROMIUM_RENDER_TIMEOUT_MS to setContent and preserves 30s default when unset or invalid", async () => {
    const basePdf = await PDFDocument.create();
    basePdf.addPage([595.28, 841.89]);
    const baseBytes = Buffer.from(await basePdf.save());

    const setContent = jest.fn().mockResolvedValue(undefined);
    const withContextSpy = jest
      .spyOn(sharedChromiumPool, "withContext")
      .mockImplementation(async (run) =>
        run({
          newPage: jest.fn().mockResolvedValue({
            route: jest.fn().mockResolvedValue(undefined),
            setContent,
            pdf: jest.fn().mockResolvedValue(baseBytes),
            close: jest.fn().mockResolvedValue(undefined)
          })
        } as unknown as SharedChromiumContext)
      );

    const doc = buildV3DocumentFromRenderInput({
      businessType: "payment_request",
      title: "项目付款审批表",
      companyName: "四川建工有限公司",
      businessCode: "FK-2026-TIMEOUT",
      applicantName: "经办人甲",
      summary: [{ label: "本次付款金额", value: "10,000.00 元" }],
      nodes: [],
      logs: []
    });

    const previous = process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS;
    try {
      delete process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS;
      await renderApprovalFormV3Pdf(doc);
      expect(setContent).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ waitUntil: "load", timeout: 30_000 })
      );

      process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS = "60000";
      await renderApprovalFormV3Pdf(doc);
      expect(setContent).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ waitUntil: "load", timeout: 60_000 })
      );

      process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS = "999999";
      await renderApprovalFormV3Pdf(doc);
      expect(setContent).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ waitUntil: "load", timeout: 120_000 })
      );

      process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS = "invalid";
      await renderApprovalFormV3Pdf(doc);
      expect(setContent).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ waitUntil: "load", timeout: 30_000 })
      );
    } finally {
      withContextSpy.mockRestore();
      if (previous === undefined) {
        delete process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS;
      } else {
        process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS = previous;
      }
    }
  });
});
