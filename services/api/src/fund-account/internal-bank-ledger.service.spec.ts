import "reflect-metadata";
import { ForbiddenException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import type { FundAccountLedgerEntry } from "./fund-account-history-details";
import { FUND_ACCOUNT_LEDGER_MONEY_FORMAT } from "./fund-account-ledger-excel";
import {
  buildInternalBankLedgerWorkbookBuffer,
  INTERNAL_BANK_PROJECTS_SHEET_NAME,
  INTERNAL_BANK_RECONCILIATION_SHEET_NAME
} from "./internal-bank-ledger-excel";
import { InternalBankLedgerController } from "./internal-bank-ledger.controller";
import {
  INTERNAL_BANK_LEDGER_READ_ROLE_KEYS,
  InternalBankLedgerService,
  projectInternalBankLedger,
  type InternalBankProjectionAccountInput,
  type InternalBankProjectionProjectInput
} from "./internal-bank-ledger.service";

function makeLedgerEntry(
  overrides: Partial<FundAccountLedgerEntry> & {
    id: string;
    scopeKey: string;
    accountName: string;
    businessKind: FundAccountLedgerEntry["businessKind"];
    sequenceOrder: number;
  }
): FundAccountLedgerEntry {
  return {
    entrySource: "registration",
    registrationId: `reg-${overrides.id}`,
    executionId: null,
    accountKind: overrides.scopeKey === "public_cash" ? "public_cash" : "company",
    kind: overrides.businessKind,
    businessKindLabel: overrides.businessKindLabel ?? overrides.businessKind,
    status: "confirmed",
    statusLabel: "已生效",
    affectsBalance: true,
    includedInOpening: false,
    direction: "inflow",
    changeYuan: "0.0000",
    originalAmountYuan: "0.0000",
    balanceAfterYuan: "0.0000",
    occurredDate: "2026-12-10",
    recordedAt: "2026-12-10T10:00:00.000Z",
    businessCode: null,
    projectId: null,
    projectName: null,
    summary: "业务摘要",
    payerName: "付款方",
    payeeName: "收款方",
    reason: "业务原因",
    evidenceReference: null,
    reconciliationNote: null,
    actorName: "财务人员",
    confirmedByName: "财务主管",
    confirmedAt: "2026-12-10T10:00:00.000Z",
    reviewNote: null,
    closeReason: null,
    closedByName: null,
    detailPath: null,
    detailActionLabel: null,
    sourceChanges: [],
    coveredPaymentCount: 0,
    approvalEvidence: [],
    canConfirm: false,
    canWithdraw: false,
    pendingConfiguration: false,
    ...overrides
  };
}

describe("InternalBankLedgerService projection & reconciliation", () => {
  const projectsABC: InternalBankProjectionProjectInput[] = [
    { id: "proj-a", code: "JGXM-A", name: "项目A", isActive: true, operatingMode: "self_operated_general_contractor" },
    { id: "proj-b", code: "JGXM-B", name: "项目B", isActive: true, operatingMode: "external_construction_enterprise" },
    { id: "proj-c", code: "JGXM-C", name: "项目C", isActive: true, operatingMode: "external_construction_enterprise" }
  ];

  it("reproduces the boss's A/B/C case and proves automatic offset with 0.00 reconciliation diff", () => {
    // Stage 1: A/B/C each receive 100万 (1,000,000) into the shared pool,
    // and pay 120万 / 60万 / 80万 respectively -> A = -20万, B = +40万, C = +20万, sum = +40万 === physical balance!
    const baseEntries: FundAccountLedgerEntry[] = [
      makeLedgerEntry({
        id: "open-co1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "opening",
        registrationId: "reg-open-1",
        direction: "baseline",
        changeYuan: null,
        occurredDate: "2026-12-01",
        sequenceOrder: 1
      }),
      makeLedgerEntry({
        id: "in-a-1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "owner_direct_receipt",
        businessKindLabel: "业主直接工程款到账",
        projectId: "proj-a",
        projectName: "项目A",
        direction: "inflow",
        changeYuan: "+1000000.0000",
        originalAmountYuan: "1000000.0000",
        occurredDate: "2026-12-02",
        sequenceOrder: 2,
        detailPath: "/项目经营?projectId=proj-a&tab=operations",
        detailActionLabel: "查看项目收支"
      }),
      makeLedgerEntry({
        id: "in-b-1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        projectId: "proj-b",
        projectName: "项目B",
        direction: "inflow",
        changeYuan: "+1000000.0000",
        originalAmountYuan: "1000000.0000",
        occurredDate: "2026-12-03",
        sequenceOrder: 3
      }),
      makeLedgerEntry({
        id: "in-c-1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        projectId: "proj-c",
        projectName: "项目C",
        direction: "inflow",
        changeYuan: "+1000000.0000",
        originalAmountYuan: "1000000.0000",
        occurredDate: "2026-12-04",
        sequenceOrder: 4
      }),
      makeLedgerEntry({
        id: "out-a-1",
        entrySource: "contract_payment",
        registrationId: null,
        executionId: "exec-a-1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "contract_payment",
        businessKindLabel: "合同付款",
        projectId: "proj-a",
        projectName: "项目A",
        direction: "outflow",
        changeYuan: "-1200000.0000",
        originalAmountYuan: "1200000.0000",
        occurredDate: "2026-12-05",
        sequenceOrder: 5,
        detailPath: "/付款管理/pay-a-1",
        detailActionLabel: "查看原单"
      }),
      makeLedgerEntry({
        id: "out-b-1",
        entrySource: "contract_payment",
        registrationId: null,
        executionId: "exec-b-1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "contract_payment",
        businessKindLabel: "合同付款",
        projectId: "proj-b",
        projectName: "项目B",
        direction: "outflow",
        changeYuan: "-600000.0000",
        originalAmountYuan: "600000.0000",
        occurredDate: "2026-12-06",
        sequenceOrder: 6
      }),
      makeLedgerEntry({
        id: "out-c-1",
        entrySource: "contract_payment",
        registrationId: null,
        executionId: "exec-c-1",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "contract_payment",
        businessKindLabel: "合同付款",
        projectId: "proj-c",
        projectName: "项目C",
        direction: "outflow",
        changeYuan: "-800000.0000",
        originalAmountYuan: "800000.0000",
        occurredDate: "2026-12-07",
        sequenceOrder: 7
      })
    ];

    const stage1 = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "云南署舜建设有限公司",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "400000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "0.0000",
              sources: []
            }
          ],
          ledgerEntries: baseEntries
        }
      ],
      projects: projectsABC
    });

    const a1 = stage1.allProjectsById.get("proj-a")!;
    const b1 = stage1.allProjectsById.get("proj-b")!;
    const c1 = stage1.allProjectsById.get("proj-c")!;

    expect(a1.inflowYuan).toBe("1000000.00");
    expect(a1.outflowYuan).toBe("1200000.00");
    expect(a1.netPositionYuan).toBe("-200000.00");
    expect(a1.netPositionStatus).toBe("deficit");
    expect(a1.netPositionStatusLabel).toBe("占用资金池（-）");

    expect(b1.netPositionYuan).toBe("400000.00");
    expect(b1.netPositionStatus).toBe("surplus");
    expect(b1.netPositionStatusLabel).toBe("存池结余（+）");

    expect(c1.netPositionYuan).toBe("200000.00");
    expect(c1.netPositionStatus).toBe("surplus");

    expect(stage1.response.physicalTotalBalanceYuan).toBe("400000.00");
    expect(stage1.response.poolComponents.projectsNetPositionTotalYuan).toBe("400000.00");
    expect(stage1.response.reconciliation.sumOfAllInternalPositionsYuan).toBe("400000.00");
    expect(stage1.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
    expect(stage1.response.reconciliation.isBalanced).toBe(true);
    expect(stage1.response.reconciliation.statusLabel).toBe("总分一致 · 账实严丝合缝");

    // Stage 2 (Auto-offset): Project A receives 20万 -> A automatically clears its -20万 occupation back to 0.00!
    // And Project B pays 50万 -> B flips from +40万 surplus to -10万 deficit!
    const stage2Entries: FundAccountLedgerEntry[] = [
      ...baseEntries,
      makeLedgerEntry({
        id: "in-a-2",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "owner_direct_receipt",
        businessKindLabel: "业主直接工程款到账",
        projectId: "proj-a",
        projectName: "项目A",
        direction: "inflow",
        changeYuan: "+200000.0000",
        originalAmountYuan: "200000.0000",
        occurredDate: "2026-12-08",
        sequenceOrder: 8
      }),
      makeLedgerEntry({
        id: "out-b-2",
        entrySource: "contract_payment",
        registrationId: null,
        executionId: "exec-b-2",
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        businessKind: "contract_payment",
        businessKindLabel: "合同付款",
        projectId: "proj-b",
        projectName: "项目B",
        direction: "outflow",
        changeYuan: "-500000.0000",
        originalAmountYuan: "500000.0000",
        occurredDate: "2026-12-09",
        sequenceOrder: 9
      })
    ];

    const stage2 = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "云南署舜建设有限公司",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "100000.0000", // 40万 + 20万 - 50万 = 10万
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "0.0000",
              sources: []
            }
          ],
          ledgerEntries: stage2Entries
        }
      ],
      projects: projectsABC
    });

    expect(stage2.allProjectsById.get("proj-a")!.netPositionYuan).toBe("0.00");
    expect(stage2.allProjectsById.get("proj-a")!.netPositionStatus).toBe("balanced");
    expect(stage2.allProjectsById.get("proj-b")!.netPositionYuan).toBe("-100000.00");
    expect(stage2.allProjectsById.get("proj-b")!.netPositionStatus).toBe("deficit");
    expect(stage2.allProjectsById.get("proj-c")!.netPositionYuan).toBe("200000.00");
    expect(stage2.response.physicalTotalBalanceYuan).toBe("100000.00");
    expect(stage2.response.reconciliation.sumOfAllInternalPositionsYuan).toBe("100000.00");
    expect(stage2.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
    expect(stage2.response.reconciliation.isBalanced).toBe(true);

    // Drill-down flows for Project A are sorted reverse chronologically
    const aFlows = stage2.flowsByProjectId.get("proj-a")!;
    expect(aFlows.map((f) => f.id)).toEqual(["in-a-2", "out-a-1", "in-a-1"]);
    expect(aFlows[1].detailPath).toBe("/付款管理/pay-a-1");
  });

  it("counts only cashPaidCents for mixed loan-offset contract payments and reconciles to 0.00", () => {
    // Project A receives 100万; lends 20万 externally; then settles 50万 contract payment with 30万 cash + 20万 offset.
    // Physical cash remaining = 100万 - 20万 - 30万 = 50万.
    // Project A net = +100万 - 30万 = +70万; outbound lending pool effect = -20万; sum = +50万 === physical 50万!
    const result = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "云南署舜建设有限公司",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "500000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "0.0000",
              sources: []
            }
          ],
          ledgerEntries: [
            makeLedgerEntry({
              id: "open-1",
              scopeKey: "company:co-1",
              accountName: "云南署舜建设有限公司",
              businessKind: "opening",
              registrationId: "reg-open-1",
              direction: "baseline",
              changeYuan: null,
              occurredDate: "2026-12-01",
              sequenceOrder: 1
            }),
            makeLedgerEntry({
              id: "in-a",
              scopeKey: "company:co-1",
              accountName: "云南署舜建设有限公司",
              businessKind: "owner_direct_receipt",
              projectId: "proj-a",
              projectName: "项目A",
              direction: "inflow",
              changeYuan: "+1000000.0000",
              originalAmountYuan: "1000000.0000",
              occurredDate: "2026-12-02",
              sequenceOrder: 2
            }),
            makeLedgerEntry({
              id: "loan-out",
              scopeKey: "company:co-1",
              accountName: "云南署舜建设有限公司",
              businessKind: "outbound_loan_disbursement",
              projectId: "proj-a",
              direction: "outflow",
              changeYuan: "-200000.0000",
              originalAmountYuan: "200000.0000",
              occurredDate: "2026-12-03",
              sequenceOrder: 3
            }),
            makeLedgerEntry({
              id: "pay-mixed",
              entrySource: "contract_payment",
              registrationId: null,
              executionId: "exec-mixed",
              scopeKey: "company:co-1",
              accountName: "云南署舜建设有限公司",
              businessKind: "contract_payment",
              projectId: "proj-a",
              projectName: "项目A",
              direction: "outflow",
              changeYuan: "-300000.0000", // ONLY cashPaidCents (30万), excluding 20万 loan offset!
              originalAmountYuan: "500000.0000", // Original total contract payment (50万)
              summary: "合同付款 · 混凝土分包（实打现金 ¥300000.00，抵扣对外出借 ¥200000.00）",
              occurredDate: "2026-12-04",
              sequenceOrder: 4
            })
          ]
        }
      ],
      projects: [projectsABC[0]]
    });

    const a = result.allProjectsById.get("proj-a")!;
    expect(a.inflowYuan).toBe("1000000.00");
    expect(a.outflowYuan).toBe("300000.00");
    expect(a.netPositionYuan).toBe("700000.00");
    expect(result.response.poolComponents.outboundAndEmployeeLendingUncollectedYuan).toBe("200000.00");
    expect(result.response.poolComponents.outboundAndEmployeeLendingPoolEffectYuan).toBe("-200000.00");
    expect(result.response.reconciliation.sumOfAllInternalPositionsYuan).toBe("500000.00");
    expect(result.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
    expect(result.response.reconciliation.isBalanced).toBe(true);
    // Drill-down flow preserves both signed cash change (-30万) and original total amount (50万)
    const payFlow = result.flowsByProjectId.get("proj-a")!.find((f) => f.id === "pay-mixed")!;
    expect(payFlow.signedChangeYuan).toBe("-300000.00");
    expect(payFlow.originalAmountYuan).toBe("500000.00");
  });

  it("strictly excludes included_in_opening records and reconciles all 4 pool components including Phase 2 company pool hooks", () => {
    const accounts: InternalBankProjectionAccountInput[] = [
      {
        scopeKey: "company:co-1",
        accountName: "云南署舜建设有限公司",
        accountKind: "company",
        companyEntityId: "co-1",
        active: true,
        custodianLabel: "财务",
        // Opening: 500,000 (300,000 proj-a + 200,000 unassigned)
        // + upward_remittance proj-a (+400,000)
        // - expense proj-a (-50,000)
        // - bank_fee company daily (-1,000)
        // + advance_receipt external borrowing (+100,000)
        // - principal_return (-40,000)
        // - transfer_out to public_cash (-150,000)
        // + company_pool_receipt (+80,000)
        // Total co-1 = 500,000 + 400,000 - 50,000 - 1,000 + 100,000 - 40,000 - 150,000 + 80,000 = 839,000
        liveAvailableBalanceYuan: "839000.0000",
        heldTransferAmountYuan: "0.0000",
        registrations: [
          {
            id: "reg-open-co1",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-12-01",
            balanceYuan: "500000.0000",
            sources: [
              { amountYuan: "300000.0000", projectStatus: "project", projectId: "proj-a" },
              { amountYuan: "200000.0000", projectStatus: "pending", projectId: null }
            ]
          }
        ],
        ledgerEntries: [
          makeLedgerEntry({
            id: "co1-open",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "opening",
            registrationId: "reg-open-co1",
            direction: "baseline",
            changeYuan: null,
            occurredDate: "2026-12-01",
            sequenceOrder: 1
          }),
          // Historical included_in_opening entries -> MUST BE IGNORED!
          makeLedgerEntry({
            id: "co1-hist-in",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "upward_remittance_receipt",
            projectId: "proj-a",
            affectsBalance: false,
            includedInOpening: true,
            direction: "none",
            changeYuan: null,
            originalAmountYuan: "999999.0000",
            occurredDate: "2026-11-20",
            sequenceOrder: 2
          }),
          makeLedgerEntry({
            id: "co1-hist-out",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "contract_payment",
            projectId: "proj-a",
            affectsBalance: false,
            includedInOpening: true,
            direction: "none",
            changeYuan: null,
            originalAmountYuan: "888888.0000",
            occurredDate: "2026-11-21",
            sequenceOrder: 3
          }),
          makeLedgerEntry({
            id: "co1-in-a",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "upward_remittance_receipt",
            projectId: "proj-a",
            direction: "inflow",
            changeYuan: "+400000.0000",
            occurredDate: "2026-12-03",
            sequenceOrder: 4
          }),
          makeLedgerEntry({
            id: "co1-exp-a",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "expense_reimbursement",
            projectId: "proj-a",
            direction: "outflow",
            changeYuan: "-50000.0000",
            occurredDate: "2026-12-04",
            sequenceOrder: 5
          }),
          makeLedgerEntry({
            id: "co1-fee",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "bank_fee",
            projectId: null,
            direction: "outflow",
            changeYuan: "-1000.0000",
            occurredDate: "2026-12-04",
            sequenceOrder: 6
          }),
          makeLedgerEntry({
            id: "co1-adv",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "advance_receipt",
            projectId: "proj-a",
            direction: "inflow",
            changeYuan: "+100000.0000",
            occurredDate: "2026-12-05",
            sequenceOrder: 7
          }),
          makeLedgerEntry({
            id: "co1-ret",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "principal_return",
            projectId: "proj-a",
            direction: "outflow",
            changeYuan: "-40000.0000",
            occurredDate: "2026-12-06",
            sequenceOrder: 8
          }),
          makeLedgerEntry({
            id: "co1-tr-out",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            businessKind: "transfer_out",
            direction: "outflow",
            changeYuan: "-150000.0000",
            occurredDate: "2026-12-07",
            sequenceOrder: 9
          }),
          // Phase 2 integrated CompanyPoolReceipt (+100,000 then -20,000 reversal = net +80,000; included_in_opening ignored)
          makeLedgerEntry({
            id: "co1-pool-rcpt",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            kind: "company_pool_receipt",
            businessKind: "company_pool_receipt",
            direction: "inflow",
            changeYuan: "+100000.0000",
            occurredDate: "2026-12-08",
            sequenceOrder: 10
          }),
          makeLedgerEntry({
            id: "co1-pool-rcpt-rev",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            kind: "company_pool_receipt_reversal",
            businessKind: "company_pool_receipt_reversal",
            direction: "outflow",
            changeYuan: "-20000.0000",
            occurredDate: "2026-12-08",
            sequenceOrder: 11
          }),
          makeLedgerEntry({
            id: "co1-pool-rcpt-opening",
            scopeKey: "company:co-1",
            accountName: "云南署舜建设有限公司",
            kind: "company_pool_receipt",
            businessKind: "company_pool_receipt",
            affectsBalance: false,
            includedInOpening: true,
            direction: "none",
            changeYuan: null,
            originalAmountYuan: "50000.0000",
            occurredDate: "2026-11-28",
            sequenceOrder: 12
          })
        ]
      },
      {
        scopeKey: "public_cash",
        accountName: "公共现金",
        accountKind: "public_cash",
        companyEntityId: null,
        active: true,
        custodianLabel: "当前综合部主管",
        // Opening: 100,000 (company_daily)
        // + transfer_in from co-1 (+150,000)
        // + cash_return_receipt with projectId = null (company_pool hook, +30,000)
        // - employee_loan_disbursement (-20,000)
        // + employee_loan_repayment (+5,000)
        // Total public_cash = 100,000 + 150,000 + 30,000 - 20,000 + 5,000 = 265,000
        liveAvailableBalanceYuan: "265000.0000",
        heldTransferAmountYuan: "0.0000",
        registrations: [
          {
            id: "reg-open-cash",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-12-01",
            balanceYuan: "100000.0000",
            sources: [
              { amountYuan: "100000.0000", projectStatus: "company_daily", projectId: null }
            ]
          }
        ],
        ledgerEntries: [
          makeLedgerEntry({
            id: "cash-open",
            scopeKey: "public_cash",
            accountName: "公共现金",
            businessKind: "opening",
            registrationId: "reg-open-cash",
            direction: "baseline",
            changeYuan: null,
            occurredDate: "2026-12-01",
            sequenceOrder: 1
          }),
          makeLedgerEntry({
            id: "cash-tr-in",
            scopeKey: "public_cash",
            accountName: "公共现金",
            businessKind: "transfer_in",
            direction: "inflow",
            changeYuan: "+150000.0000",
            occurredDate: "2026-12-07",
            sequenceOrder: 2
          }),
          // Phase 2 hook: attributionScope = 'company_pool' ProjectCashReturn (projectId = null)
          makeLedgerEntry({
            id: "cash-pool-return",
            scopeKey: "public_cash",
            accountName: "公共现金",
            businessKind: "cash_return_receipt",
            projectId: null,
            direction: "inflow",
            changeYuan: "+30000.0000",
            occurredDate: "2026-12-08",
            sequenceOrder: 3
          }),
          makeLedgerEntry({
            id: "cash-emp-out",
            scopeKey: "public_cash",
            accountName: "公共现金",
            businessKind: "employee_loan_disbursement",
            direction: "outflow",
            changeYuan: "-20000.0000",
            occurredDate: "2026-12-09",
            sequenceOrder: 4
          }),
          makeLedgerEntry({
            id: "cash-emp-repay",
            scopeKey: "public_cash",
            accountName: "公共现金",
            businessKind: "employee_loan_repayment",
            direction: "inflow",
            changeYuan: "+5000.0000",
            occurredDate: "2026-12-10",
            sequenceOrder: 5
          })
        ]
      }
    ];

    const projected = projectInternalBankLedger({
      accounts,
      projects: projectsABC,
      keyword: "项目A",
      onlyWithPosition: true
    });

    // Keyword/onlyWithPosition filters displayed projects, NOT full-pool reconciliation!
    expect(projected.response.filteredProjectCount).toBe(1);
    expect(projected.response.totalProjectCount).toBe(3);

    const projA = projected.allProjectsById.get("proj-a")!;
    expect(projA.openingAttributedYuan).toBe("300000.00");
    expect(projA.inflowYuan).toBe("400000.00"); // historical 999,999 excluded
    expect(projA.outflowYuan).toBe("50000.00"); // historical 888,888 excluded
    expect(projA.netPositionYuan).toBe("350000.00");
    expect(projA.comprehensivePositionYuan).toBe("650000.00");

    const pc = projected.response.poolComponents;
    expect(pc.projectsComprehensiveTotalYuan).toBe("650000.00");
    expect(pc.companyDailyNetYuan).toBe("-1000.00");
    expect(pc.externalBorrowingNetYuan).toBe("60000.00");
    expect(pc.outboundAndEmployeeLendingUncollectedYuan).toBe("15000.00");
    expect(pc.outboundAndEmployeeLendingPoolEffectYuan).toBe("-15000.00");
    expect(pc.borrowingAndLendingPoolEffectYuan).toBe("45000.00");
    expect(pc.openingUnallocatedPoolYuan).toBe("200000.00");
    expect(pc.openingCompanyDailyYuan).toBe("100000.00");
    expect(pc.companyPoolReceiptsNetYuan).toBe("80000.00");
    expect(pc.companyPoolCashReturnsNetYuan).toBe("30000.00");
    expect(pc.companyPoolAndUnallocatedTotalYuan).toBe("410000.00");

    // Physical total = 839,000 + 265,000 = 1,104,000
    // Sum of internal = 650,000 - 1,000 + 45,000 + 410,000 = 1,104,000!
    expect(projected.response.physicalTotalBalanceYuan).toBe("1104000.00");
    expect(projected.response.reconciliation.sumOfAllInternalPositionsYuan).toBe("1104000.00");
    expect(projected.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
    expect(projected.response.reconciliation.isBalanced).toBe(true);
  });

  it("never fakes balance when an in-transit transfer hold exists and clearly explains the difference", () => {
    const projected = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "云南署舜建设有限公司",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "850000.0000", // 1,000,000 opening - 150,000 held in-transit transfer
          heldTransferAmountYuan: "150000.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "1000000.0000",
              sources: [
                { amountYuan: "1000000.0000", projectStatus: "pending", projectId: null }
              ]
            }
          ],
          ledgerEntries: []
        }
      ],
      projects: []
    });

    expect(projected.response.reconciliation.isBalanced).toBe(false);
    expect(projected.response.reconciliation.reconciliationDiffYuan).toBe("-150000.00");
    expect(projected.response.reconciliation.inTransitTransferHeldYuan).toBe("150000.00");
    expect(projected.response.reconciliation.diffReasons.some((r) => r.includes("在途内部转款冻结"))).toBe(true);
  });

  it("supports historical asOfDate cutoff deterministically", () => {
    const projected = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "云南署舜建设有限公司",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "300000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "100000.0000",
              sources: [{ amountYuan: "100000.0000", projectStatus: "pending", projectId: null }]
            }
          ],
          ledgerEntries: [
            makeLedgerEntry({
              id: "in-dec05",
              scopeKey: "company:co-1",
              accountName: "云南署舜建设有限公司",
              businessKind: "owner_direct_receipt",
              projectId: "proj-a",
              direction: "inflow",
              changeYuan: "+500000.0000",
              occurredDate: "2026-12-05",
              sequenceOrder: 2
            }),
            makeLedgerEntry({
              id: "out-dec12",
              scopeKey: "company:co-1",
              accountName: "云南署舜建设有限公司",
              businessKind: "contract_payment",
              projectId: "proj-a",
              direction: "outflow",
              changeYuan: "-300000.0000",
              occurredDate: "2026-12-12",
              sequenceOrder: 3
            })
          ]
        }
      ],
      projects: [projectsABC[0]],
      asOfDate: "2026-12-10",
      now: new Date("2026-12-18T02:00:00Z")
    });

    // On 2026-12-10, the Dec 12 payment has not happened yet -> balance = 100k + 500k = 600k
    expect(projected.response.physicalTotalBalanceYuan).toBe("600000.00");
    expect(projected.allProjectsById.get("proj-a")!.netPositionYuan).toBe("500000.00");
    expect(projected.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
    expect(projected.response.reconciliation.isBalanced).toBe(true);
  });

  it("exports standard Excel workbook with frozen headers, #,##0.00 numeric cells, reconciliation sheet, and formula injection escaping", async () => {
    const projected = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "=HYPERLINK(\"http://evil\",\"云南署舜\")",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "400000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "0.0000",
              sources: []
            }
          ],
          ledgerEntries: [
            makeLedgerEntry({
              id: "in-1",
              scopeKey: "company:co-1",
              accountName: "=HYPERLINK(\"http://evil\",\"云南署舜\")",
              businessKind: "owner_direct_receipt",
              projectId: "proj-a",
              direction: "inflow",
              changeYuan: "+600000.0000",
              occurredDate: "2026-12-05",
              sequenceOrder: 2
            }),
            makeLedgerEntry({
              id: "out-1",
              scopeKey: "company:co-1",
              accountName: "=HYPERLINK(\"http://evil\",\"云南署舜\")",
              businessKind: "contract_payment",
              projectId: "proj-a",
              direction: "outflow",
              changeYuan: "-200000.0000",
              occurredDate: "2026-12-06",
              sequenceOrder: 3
            })
          ]
        }
      ],
      projects: [
        {
          id: "proj-a",
          code: "+CMD",
          name: "@SUM(1,2)水务局运维项目",
          isActive: true,
          operatingMode: "self_operated_general_contractor"
        }
      ]
    });

    const built = await buildInternalBankLedgerWorkbookBuffer({
      ledger: projected.response,
      now: new Date("2026-12-18T02:00:00Z")
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(built.buffer as unknown as ExcelJS.Buffer);

    const reconSheet = workbook.getWorksheet(INTERNAL_BANK_RECONCILIATION_SHEET_NAME);
    const projSheet = workbook.getWorksheet(INTERNAL_BANK_PROJECTS_SHEET_NAME);
    expect(reconSheet).toBeDefined();
    expect(projSheet).toBeDefined();

    // Frozen headers on both sheets
    expect(reconSheet!.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(projSheet!.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });

    // OWASP formula injection escaping on both accountName and projectCode/projectName
    const accountCellValue = String(reconSheet!.getRow(2).getCell(2).value ?? "");
    expect(accountCellValue.startsWith("'=")).toBe(true);

    const projRow = projSheet!.getRow(2);
    expect(String(projRow.getCell(1).value ?? "").startsWith("'+")).toBe(true);
    expect(String(projRow.getCell(2).value ?? "").startsWith("'@")).toBe(true);

    // Numeric money columns with #,##0.00 format
    expect(projRow.getCell(4).value).toBe(600000);
    expect(projRow.getCell(4).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(projRow.getCell(5).value).toBe(200000);
    expect(projRow.getCell(6).value).toBe(400000);
    expect(projRow.getCell(6).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
  });

  it("enforces strict RBAC on controller metadata and service authorization", async () => {
    const getSummaryRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      InternalBankLedgerController.prototype.getSummary
    ) as string[];
    const getFlowsRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      InternalBankLedgerController.prototype.getProjectFlows
    ) as string[];
    const exportRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      InternalBankLedgerController.prototype.exportExcel
    ) as string[];

    for (const roles of [getSummaryRoles, getFlowsRoles, exportRoles]) {
      expect(roles).toEqual([...INTERNAL_BANK_LEDGER_READ_ROLE_KEYS]);
      expect(roles).toContain("finance_director");
      expect(roles).toContain("finance_staff");
      expect(roles).toContain("finance_accountant");
      expect(roles).toContain("comprehensive_director");
      expect(roles).toContain("chairman");
      expect(roles).toContain("general_manager");
      expect(roles).toContain("deputy_general_manager");
      expect(roles).not.toContain("super_admin");
      expect(roles).not.toContain("employee");
      expect(roles).not.toContain("project_manager");
      expect(roles).not.toContain("contract_staff");
    }

    // Service-level authorization rejects unauthorized employee
    const mockTx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "u-emp",
          isActive: true,
          userPositions: [{ position: { key: "employee", isActive: true } }]
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const mockPrisma = {
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockTx))
    };
    const service = new InternalBankLedgerService(mockPrisma as never);
    await expect(service.getSummary("u-emp")).rejects.toBeInstanceOf(ForbiddenException);

    // Service-level authorization also denies super_admin
    const saTx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "u-sa",
          isActive: true,
          userPositions: [{ position: { key: "super_admin", isActive: true } }]
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const saService = new InternalBankLedgerService({
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(saTx))
    } as never);
    await expect(saService.getSummary("u-sa")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("flags active accounts with never-registered opening balance as unknown and never fakes isBalanced=true", () => {
    const projected = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-opened",
          accountName: "华东贸易有限公司",
          accountKind: "company",
          companyEntityId: "co-opened",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "500000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "500000.0000",
              sources: [{ amountYuan: "500000.0000", projectStatus: "pending", projectId: null }]
            }
          ],
          ledgerEntries: []
        },
        {
          scopeKey: "company:co-unopened",
          accountName: "建工智管建设有限公司",
          accountKind: "company",
          companyEntityId: "co-unopened",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: null,
          heldTransferAmountYuan: "0.0000",
          registrations: [],
          ledgerEntries: []
        }
      ],
      projects: []
    });

    expect(projected.response.reconciliation.unknownBalanceAccountNames).toEqual([
      "建工智管建设有限公司"
    ]);
    expect(projected.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
    expect(projected.response.reconciliation.isBalanced).toBe(false);
    expect(projected.response.reconciliation.statusLabel).toContain("1 个未核对余额账户");
    expect(
      projected.response.reconciliation.diffReasons.some((r) => r.includes("建工智管建设有限公司"))
    ).toBe(true);
  });

  it("does not flag a company that genuinely opened after a historical asOfDate cutoff as unknown", () => {
    const projected = projectInternalBankLedger({
      asOfDate: "2026-11-30",
      accounts: [
        {
          scopeKey: "company:co-later",
          accountName: "后期开户公司",
          accountKind: "company",
          companyEntityId: "co-later",
          active: true,
          custodianLabel: "财务",
          liveAvailableBalanceYuan: "100000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-later",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-05",
              balanceYuan: "100000.0000",
              sources: [{ amountYuan: "100000.0000", projectStatus: "pending", projectId: null }]
            }
          ],
          ledgerEntries: []
        }
      ],
      projects: []
    });

    expect(projected.response.reconciliation.unknownBalanceAccountNames).toEqual([]);
    expect(projected.response.reconciliation.isBalanced).toBe(true);
  });

  it("sets standard Excel download headers with Cache-Control no-store on controller export", async () => {
    const mockService = {
      exportExcel: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx-bytes"),
        fileName: "集团资金池与项目内部银行总表-2026-12-18.xlsx",
        exportedRows: 3
      })
    };
    const controller = new InternalBankLedgerController(mockService as never);
    const headers: Record<string, string> = {};
    const stream = await controller.exportExcel(
      { id: "u-boss" } as never,
      { set: (h) => Object.assign(headers, h) },
      { asOfDate: "2026-12-18" }
    );
    expect(mockService.exportExcel).toHaveBeenCalledWith("u-boss", { asOfDate: "2026-12-18" });
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(headers["Content-Type"]).toContain("spreadsheetml.sheet");
    expect(headers["Content-Disposition"]).toContain("attachment;");
    expect(stream).toBeDefined();
  });

  it("classifies offline_backfill_payment using structured offlineBackfillBusinessType instead of substring matching on free-text summary", () => {
    const projected = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "甲公司基本户",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "出纳",
          liveAvailableBalanceYuan: "70000.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [
            {
              id: "reg-open",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-01",
              balanceYuan: "100000.0000",
              sources: [{ amountYuan: "100000.0000", projectStatus: "pending", projectId: null }]
            }
          ],
          ledgerEntries: [
            {
              id: "reg:open",
              entrySource: "registration",
              registrationId: "reg-open",
              executionId: null,
              scopeKey: "company:co-1",
              accountName: "甲公司基本户",
              accountKind: "company",
              kind: "opening",
              businessKind: "opening",
              businessKindLabel: "期初余额登记",
              status: "confirmed",
              statusLabel: "已生效",
              affectsBalance: true,
              includedInOpening: false,
              direction: "baseline",
              changeYuan: null,
              originalAmountYuan: "100000.0000",
              balanceAfterYuan: "100000.0000",
              occurredDate: "2026-12-01",
              recordedAt: "2026-12-01T00:00:00.000Z",
              sequenceOrder: 1,
              businessCode: null,
              projectId: null,
              projectName: null,
              summary: "期初",
              payerName: "—",
              payeeName: "甲公司基本户",
              reason: "期初",
              evidenceReference: null,
              reconciliationNote: null,
              actorName: "财务",
              confirmedByName: "主管",
              confirmedAt: "2026-12-01T00:00:00.000Z",
              reviewNote: null,
              closeReason: null,
              closedByName: null,
              detailPath: null,
              detailActionLabel: null,
              sourceChanges: [],
              coveredPaymentCount: 0,
              approvalEvidence: [],
              canConfirm: false,
              canWithdraw: false,
              pendingConfiguration: false
            },
            // Expense reimbursement whose free-text summary happens to contain "员工暂支" -> MUST stay project outflow, NOT outbound_lending!
            {
              id: "reg:bf-expense",
              entrySource: "registration",
              registrationId: "reg-bf-exp",
              executionId: null,
              scopeKey: "company:co-1",
              accountName: "甲公司基本户",
              accountKind: "company",
              kind: "offline_backfill_payment",
              businessKind: "offline_backfill_payment",
              businessKindLabel: "线下已付补录",
              offlineBackfillBusinessType: "expense_reimbursement",
              status: "confirmed",
              statusLabel: "已生效",
              affectsBalance: true,
              includedInOpening: false,
              direction: "outflow",
              changeYuan: "-20000.0000",
              originalAmountYuan: "20000.0000",
              balanceAfterYuan: "80000.0000",
              occurredDate: "2026-12-02",
              recordedAt: "2026-12-02T00:00:00.000Z",
              sequenceOrder: 2,
              businessCode: "BL-001",
              projectId: "proj-1",
              projectName: "一标段",
              summary: "费用报销（线下补录） · 归还此前员工暂支垫付的差旅费",
              payerName: "甲公司基本户",
              payeeName: "张三",
              reason: "报销",
              evidenceReference: "BL-001",
              reconciliationNote: null,
              actorName: "财务",
              confirmedByName: "主管",
              confirmedAt: "2026-12-02T00:00:00.000Z",
              reviewNote: null,
              closeReason: null,
              closedByName: null,
              detailPath: null,
              detailActionLabel: null,
              sourceChanges: [],
              coveredPaymentCount: 0,
              approvalEvidence: [],
              canConfirm: false,
              canWithdraw: false,
              pendingConfiguration: false
            },
            // Actual employee_loan offline backfill -> MUST go to outbound_lending even if summary doesn't say "员工暂支"
            {
              id: "reg:bf-loan",
              entrySource: "registration",
              registrationId: "reg-bf-loan",
              executionId: null,
              scopeKey: "company:co-1",
              accountName: "甲公司基本户",
              accountKind: "company",
              kind: "offline_backfill_payment",
              businessKind: "offline_backfill_payment",
              businessKindLabel: "线下已付补录",
              offlineBackfillBusinessType: "employee_loan",
              status: "confirmed",
              statusLabel: "已生效",
              affectsBalance: true,
              includedInOpening: false,
              direction: "outflow",
              changeYuan: "-10000.0000",
              originalAmountYuan: "10000.0000",
              balanceAfterYuan: "70000.0000",
              occurredDate: "2026-12-03",
              recordedAt: "2026-12-03T00:00:00.000Z",
              sequenceOrder: 3,
              businessCode: "BL-002",
              projectId: "proj-1",
              projectName: "一标段",
              summary: "自定义摘要：备用金借出",
              payerName: "甲公司基本户",
              payeeName: "李四",
              reason: "暂支",
              evidenceReference: "BL-002",
              reconciliationNote: null,
              actorName: "财务",
              confirmedByName: "主管",
              confirmedAt: "2026-12-03T00:00:00.000Z",
              reviewNote: null,
              closeReason: null,
              closedByName: null,
              detailPath: null,
              detailActionLabel: null,
              sourceChanges: [],
              coveredPaymentCount: 0,
              approvalEvidence: [],
              canConfirm: false,
              canWithdraw: false,
              pendingConfiguration: false
            }
          ]
        }
      ],
      projects: [
        { id: "proj-1", code: "P-1", name: "一标段", isActive: true, operatingMode: "self_operated" }
      ]
    });

    expect(projected.response.poolComponents.outboundAndEmployeeLendingDisbursedYuan).toBe("10000.00");
    expect(projected.response.projects[0]?.outflowYuan).toBe("20000.00");
    expect(projected.response.reconciliation.isBalanced).toBe(true);
  });
});
