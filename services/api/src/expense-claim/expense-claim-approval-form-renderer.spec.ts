import { PDFDocument } from "pdf-lib";
import { closeApprovalPdfBrowser } from "../approval/approval-pdf-html-renderer";
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import { renderExpenseClaimApprovalForm, type ExpenseClaimApprovalFormInput } from "./expense-claim-approval-form-renderer";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

function extractText(buffer: Buffer): string {
  return pdfPublicTextItems(buffer)
    .map((item) => item.text)
    .join("\n")
    .replace(/戶/gu, "户");
}

function compactText(text: string): string {
  return text.replace(/\s+/gu, "");
}

function baseApprovals(): ExpenseClaimApprovalFormInput["approvals"] {
  return [
    {
      name: "项目经理甲",
      position: "项目经理",
      comment: "同意",
      signedAt: new Date("2026-12-15T02:00:00.000Z"),
      signature: PNG_1X1
    }
  ];
}

describe("expense claim approval form renderer", () => {
  afterAll(async () => {
    await closeApprovalPdfBrowser();
  });
  it("keeps a 15-line A5 landscape reimbursement strictly within 1 page via category summary fallback A", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "reimbursement",
      code: "BX-20260723-001",
      companyName: "四川建工智管建筑工程有限公司",
      projectName: "科技园项目",
      applicantName: "申请人甲",
      handlerName: "经办人乙",
      submittedAt: new Date("2026-07-23T00:00:00.000Z"),
      reason: "现场交通及材料搬运",
      requestedAmountCents: 123456n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 123456n,
      paymentMethod: "bank_transfer",
      payeeName: "申请人甲",
      payeeBankName: "中国工商银行成都支行",
      payeeBankAccount: "6222024402001234567",
      loanExpectedClearanceAt: null,
      lines: Array.from({ length: 15 }, (_, index) => ({
        sortOrder: index + 1,
        expenseCategory: "交通",
        occurredOn: new Date("2026-07-22T00:00:00.000Z"),
        purpose: `现场往返 ${index + 1}`,
        receiptCount: 1,
        amountCents: 41152n
      })),
      approvals: [{
        name: "项目经理甲",
        position: "项目经理",
        comment: "同意",
        signedAt: new Date("2026-07-23T00:00:00.000Z"),
        signature: PNG_1X1
      }]
    });

    const document = await PDFDocument.load(buffer);
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(document.getPageCount()).toBe(1);
    for (const page of document.getPages()) {
      expect(page.getWidth()).toBeCloseTo(595.28, 0);
      expect(page.getHeight()).toBeCloseTo(419.53, 0);
    }
  });

  it("renders a project incidental expense original without reimbursement lines", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "incidental_expense",
      incidentalExpenseCategory: "temporary_machinery_shift",
      code: "LXFY-20260728-001",
      companyName: "四川建工智管建筑工程有限公司",
      projectName: "科技园项目",
      applicantName: "申请人甲",
      handlerName: "经办人乙",
      submittedAt: new Date("2026-07-28T00:00:00.000Z"),
      reason: "临时机械台班",
      requestedAmountCents: 500_000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 500_000n,
      paymentMethod: "银行转账",
      payeeName: "机械服务商",
      loanExpectedClearanceAt: null,
      lines: [],
      approvals: [{ name: "综合主管甲", position: "综合部主管", comment: "同意", signedAt: new Date("2026-07-28T01:00:00Z"), signature: PNG_1X1 }]
    });

    const document = await PDFDocument.load(buffer);
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(document.getPageCount()).toBe(1);
    expect(document.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
    expect(document.getPage(0).getHeight()).toBeCloseTo(419.53, 1);
  });

  it("case 1 (BX-20261215-006): proxy reimbursement with payeeAccountName + bank info renders exact applicant, proxy handler, payee, and bank fields on 1 A5 page", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "reimbursement",
      code: "BX-20261215-006",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "项目部差旅交通及住宿费报销",
      requestedAmountCents: 185000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 185000n,
      paymentMethod: "bank_transfer",
      payeeName: null,
      payeeAccountName: "丁文锦",
      payeeBankName: "中国工商银行昆明西山支行",
      payeeBankAccount: "6222022502001234567",
      loanExpectedClearanceAt: null,
      lines: [
        {
          sortOrder: 1,
          expenseCategory: "差旅费",
          occurredOn: new Date("2026-12-14T00:00:00.000Z"),
          purpose: "往返高铁及住宿",
          receiptCount: 3,
          amountCents: 185000n
        }
      ],
      approvals: baseApprovals()
    });

    const document = await PDFDocument.load(buffer);
    expect(document.getPageCount()).toBe(1);
    const text = extractText(buffer);
    const compact = compactText(text);
    expect(compact).toContain("费用报销单");
    expect(compact).toContain("经办人：路雪娟（代办）");
    expect(compact).toContain("报销人");
    expect(compact).toContain("丁文锦");
    expect(compact).not.toContain("丁文锦（经办：路雪娟）");
    expect(compact).toContain("丁文锦（银行转账）");
    expect(compact).toContain("开户银行");
    expect(compact).toContain("中国工商银行昆明西山支行");
    expect(compact).toContain("收款账号");
    expect(compact).toContain("6222022502001234567");
  });

  it("case 2: proxy reimbursement for external no-account applicant (cash) falls back payee to applicantName and omits bank fields", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "reimbursement",
      code: "BX-20261215-007",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "周师傅",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "现场零星工具垫付报销",
      requestedAmountCents: 32000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 32000n,
      paymentMethod: "cash",
      payeeName: null,
      payeeAccountName: null,
      payeeBankName: "不应显示的银行",
      payeeBankAccount: "6222000000000000",
      loanExpectedClearanceAt: null,
      lines: [
        {
          sortOrder: 1,
          expenseCategory: "现场费用",
          occurredOn: new Date("2026-12-14T00:00:00.000Z"),
          purpose: "五金工具",
          receiptCount: 1,
          amountCents: 32000n
        }
      ],
      approvals: baseApprovals()
    });

    const document = await PDFDocument.load(buffer);
    expect(document.getPageCount()).toBe(1);
    const compact = compactText(extractText(buffer));
    expect(compact).toContain("经办人：路雪娟（代办）");
    expect(compact).toContain("报销人");
    expect(compact).toContain("周师傅");
    expect(compact).toContain("周师傅（现金）");
    expect(compact).not.toContain("开户银行");
    expect(compact).not.toContain("收款账号");
  });

  it("case 3: proxy reimbursement with third-party payeeName prioritizes payeeName over payeeAccountName and prints bank details", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "reimbursement",
      code: "BX-20261215-008",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "委托维修垫付报销",
      requestedAmountCents: 98000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 98000n,
      paymentMethod: "bank_transfer",
      payeeName: "云南雄程商贸（有限公司）",
      payeeAccountName: "李户名",
      payeeBankName: "建设银行昆明分行",
      payeeBankAccount: "53050190503600001234",
      loanExpectedClearanceAt: null,
      lines: [
        {
          sortOrder: 1,
          expenseCategory: "现场费用",
          occurredOn: new Date("2026-12-14T00:00:00.000Z"),
          purpose: "设备维修费",
          receiptCount: 1,
          amountCents: 98000n
        }
      ],
      approvals: baseApprovals()
    });

    const document = await PDFDocument.load(buffer);
    expect(document.getPageCount()).toBe(1);
    const compact = compactText(extractText(buffer));
    expect(compact).toContain("经办人：路雪娟（代办）");
    expect(compact).toContain("报销人");
    expect(compact).toContain("丁文锦");
    expect(compact).toContain("云南雄程商贸（有限公司）（银行转账）");
    expect(compact).toContain("建设银行昆明分行");
    expect(compact).toContain("53050190503600001234");
  });

  it("case 4: self-submitted reimbursement with third-party payeeAccountName omits proxy tag and resolves payee from payeeAccountName", async () => {
    const buffer = await renderExpenseClaimApprovalForm({
      claimType: "reimbursement",
      code: "BX-20261215-009",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "丁文锦",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "办公用品采购报销",
      requestedAmountCents: 45000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 45000n,
      paymentMethod: "bank_transfer",
      payeeName: null,
      payeeAccountName: "张会计",
      payeeBankName: "招商银行昆明支行",
      payeeBankAccount: "6225880012345678",
      loanExpectedClearanceAt: null,
      lines: [
        {
          sortOrder: 1,
          expenseCategory: "办公费",
          occurredOn: new Date("2026-12-14T00:00:00.000Z"),
          purpose: "打印纸及耗材",
          receiptCount: 2,
          amountCents: 45000n
        }
      ],
      approvals: baseApprovals()
    });

    const document = await PDFDocument.load(buffer);
    expect(document.getPageCount()).toBe(1);
    const compact = compactText(extractText(buffer));
    expect(compact).toContain("经办人：丁文锦");
    expect(compact).not.toContain("（代办）");
    expect(compact).toContain("报销人");
    expect(compact).toContain("张会计（银行转账）");
    expect(compact).toContain("招商银行昆明支行");
    expect(compact).toContain("6225880012345678");
  });

  it("case 5: proxy loan (public_cash and company bank_transfer) uses 借款人 label and shows bank details only for bank transfer", async () => {
    const cashLoanBuffer = await renderExpenseClaimApprovalForm({
      claimType: "loan",
      loanFundingChannel: "public_cash",
      code: "JK-20261215-001",
      companyName: "",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "项目现场备用金暂支",
      requestedAmountCents: 200000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 0n,
      paymentMethod: "cash",
      payeeName: null,
      payeeAccountName: null,
      loanExpectedClearanceAt: new Date("2027-01-15T00:00:00.000Z"),
      lines: [],
      approvals: baseApprovals()
    });
    expect((await PDFDocument.load(cashLoanBuffer)).getPageCount()).toBe(1);
    const cashText = compactText(extractText(cashLoanBuffer));
    expect(cashText).toContain("借款申请单");
    expect(cashText).toContain("经办人：路雪娟（代办）");
    expect(cashText).toContain("借款人");
    expect(cashText).toContain("丁文锦（现金）");
    expect(cashText).toContain("公共现金（综合部主管）");
    expect(cashText).not.toContain("开户银行");

    const companyLoanBuffer = await renderExpenseClaimApprovalForm({
      claimType: "loan",
      loanFundingChannel: "company",
      code: "JK-20261215-002",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "项目差旅备用金暂支",
      requestedAmountCents: 500000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 0n,
      paymentMethod: "bank_transfer",
      payeeName: null,
      payeeAccountName: "丁文锦",
      payeeBankName: "中国农业银行昆明支行",
      payeeBankAccount: "6228480011223344",
      loanExpectedClearanceAt: new Date("2027-01-20T00:00:00.000Z"),
      lines: [],
      approvals: baseApprovals()
    });
    expect((await PDFDocument.load(companyLoanBuffer)).getPageCount()).toBe(1);
    const companyText = compactText(extractText(companyLoanBuffer));
    expect(companyText).toContain("借款申请单");
    expect(companyText).toContain("经办人：路雪娟（代办）");
    expect(companyText).toContain("借款人");
    expect(companyText).toContain("丁文锦（银行转账）");
    expect(companyText).toContain("中国农业银行昆明支行");
    expect(companyText).toContain("6228480011223344");
  });

  it("case 6: proxy incidental expense and general procurement payment use 申请人 label with proxy handler and bank details", async () => {
    const incidentalBuffer = await renderExpenseClaimApprovalForm({
      claimType: "incidental_expense",
      incidentalExpenseCategory: "temporary_machinery_shift",
      code: "LXFY-20261215-001",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "吊车临时台班费支付",
      requestedAmountCents: 350000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 350000n,
      paymentMethod: "bank_transfer",
      payeeName: "顺达机械租赁部",
      payeeBankName: "交通银行昆明分行",
      payeeBankAccount: "6222600099887766",
      loanExpectedClearanceAt: null,
      lines: [],
      approvals: baseApprovals()
    });
    expect((await PDFDocument.load(incidentalBuffer)).getPageCount()).toBe(1);
    const incidentalText = compactText(extractText(incidentalBuffer));
    expect(incidentalText).toContain("零星费用支付申请单");
    expect(incidentalText).toContain("经办人：路雪娟（代办）");
    expect(incidentalText).toContain("申请人");
    expect(incidentalText).toContain("顺达机械租赁部（银行转账）");
    expect(incidentalText).toContain("交通银行昆明分行");
    expect(incidentalText).toContain("6222600099887766");

    const generalProcBuffer = await renderExpenseClaimApprovalForm({
      claimType: "incidental_expense",
      generalProcurementId: "gp-1",
      generalProcurementCode: "CG-20261215-001",
      code: "CGFK-20261215-001",
      companyName: "云南建工智管工程有限公司",
      projectName: "昆明西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      submittedAt: new Date("2026-12-15T01:00:00.000Z"),
      reason: "项目部办公耗材采购付款",
      requestedAmountCents: 120000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 120000n,
      paymentMethod: "bank_transfer",
      payeeName: null,
      payeeAccountName: "昆明博远办公商行",
      payeeBankName: "兴业银行昆明分行",
      payeeBankAccount: "6229090011223344",
      loanExpectedClearanceAt: null,
      lines: [],
      approvals: baseApprovals()
    });
    expect((await PDFDocument.load(generalProcBuffer)).getPageCount()).toBe(1);
    const generalText = compactText(extractText(generalProcBuffer));
    expect(generalText).toContain("综合采购付款申请单");
    expect(generalText).toContain("经办人：路雪娟（代办）");
    expect(generalText).toContain("申请人");
    expect(generalText).toContain("昆明博远办公商行（银行转账）");
    expect(generalText).toContain("兴业银行昆明分行");
    expect(generalText).toContain("6229090011223344");
  });
});
