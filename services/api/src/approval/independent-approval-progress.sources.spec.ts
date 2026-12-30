import { Prisma } from "@prisma/client";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService } from "./approval-sms.service";
import { fingerprint } from "../common/takeover-record.utils";
import { SOURCES, INDEPENDENT_REVIEW_LOCK_TABLES } from "./independent-approval-progress.sources";
const at = new Date("2026-10-27T00:00:00Z");
const row = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: "item", projectId: "project", createdAt: at, updatedAt: at, ...extra });
type Data = Record<string, Array<Record<string, unknown>>>;
function db(data: Data) {
  const models = Object.fromEntries(Prisma.dmmf.datamodel.models.map(m => [m.name[0].toLowerCase() + m.name.slice(1), m]));
  const check = (name: string, args: Record<string, unknown>) => {
    const fields = new Set(models[name].fields.map(f => f.name));
    const where = (value: Record<string, unknown>) => {
      for (const [key, item] of Object.entries(value)) {
        if (["OR", "AND", "NOT"].includes(key)) {
          for (const branch of Array.isArray(item) ? item : [item])
            where(branch as Record<string, unknown>);
        }
        else
          expect(fields.has(key)).toBe(true);
      }
    };
    if (args.where)
      where(args.where as Record<string, unknown>);
    for (const key of ["select", "orderBy"])
      if (args[key])
        for (const part of Array.isArray(args[key]) ? args[key] as object[] : [args[key] as object])
          for (const field of Object.keys(part)) expect(fields.has(field)).toBe(true);
  };
  const delegates = Object.fromEntries(Object.keys(models).map(name => [
    name, {
      findUnique: jest.fn(async (args: Record<string, unknown>) => { check(name, args); const where = args.where as Record<string, unknown>; return (data[name] ?? []).find(r => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null; }),
      findMany: jest.fn(async (args: Record<string, unknown>) => { check(name, args); return data[name] ?? []; })
    }
  ]));
  return delegates as unknown as Prisma.TransactionClient;
}
const source = (kind: string) => SOURCES.find(s => s.kind === kind)!;
const load = (kind: string, data: Data) => source(kind).load(db(data), "item");
describe("independent review source eligibility", () => {
  it("registers all independent kinds and uses only existing schema selectors", async () => {
    expect(SOURCES).toHaveLength(56);
    const client = db({});
    for (const s of SOURCES) {
      await s.listIds(client);
      expect(typeof s.listRecentIds).toBe("function");
      await s.listRecentIds!(client, 10);
      await s.listRecentIds!(client, 10, { updatedAt: at, id: "cursor-id" });
      expect(typeof s.listActiveIds).toBe("function");
      await s.listActiveIds!(client);
      expect(await s.load(client, "missing")).toBeNull();
    }
    const models = new Set(Prisma.dmmf.datamodel.models.map(m => m.name));
    for (const name of INDEPENDENT_REVIEW_LOCK_TABLES)
      expect(models.has(name)).toBe(true);
  });

  it("handles partial Prisma mocks defensively without throwing", async () => {
    const emptyDb = {} as unknown as Prisma.TransactionClient;
    for (const s of SOURCES) {
      expect(await s.listIds(emptyDb)).toEqual([]);
      expect(await s.listRecentIds!(emptyDb, 10)).toEqual([]);
      expect(await s.listActiveIds!(emptyDb)).toEqual([]);
      expect(await s.load(emptyDb, "item")).toBeNull();
    }
  });

  it("filters out historical effective/superseded/terminated/closed/paid rows in listActiveIds and skips directory load when idle", async () => {
    const client = db({});
    const delegates = client as unknown as Record<string, { findMany: jest.Mock }>;

    await source("contract_seal").listActiveIds!(client);
    expect(delegates.contractVersion.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { status: "approved_pending_seal" }, select: { id: true } })
    );

    await source("contract_archive").listActiveIds!(client);
    expect(delegates.contractVersion.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { status: { in: ["pending_archive_confirm", "seal_approved_pending_archive"] } }, select: { id: true } })
    );

    await source("settlement_archive").listActiveIds!(client);
    expect(delegates.settlement.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { status: { in: ["pending_archive_confirm", "archive_pending"] } }, select: { id: true } })
    );

    // employeeLoanRepayment is never pending -> 0 DB queries
    expect(await source("loan_repayment").listActiveIds!(client)).toEqual([]);
    expect(delegates.employeeLoanRepayment.findMany).not.toHaveBeenCalled();

    // When all 31 active queries return 0 IDs, listActiveOverdueCandidates skips loading User/Position/UserPosition/ProjectMember
    const idleClient = db({});
    const idleDelegates = idleClient as unknown as Record<string, { findMany: jest.Mock }>;
    const service = new IndependentApprovalProgressService(
      idleClient as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );
    const candidates = await service.listActiveOverdueCandidates(
      idleClient,
      24 * 3_600_000,
      new Date("2026-12-10T02:00:00.000Z")
    );
    expect(candidates).toEqual([]);
    expect(idleDelegates.user.findMany).not.toHaveBeenCalled();
    expect(idleDelegates.position.findMany).not.toHaveBeenCalled();
    expect(idleDelegates.userPosition.findMany).not.toHaveBeenCalled();
    expect(idleDelegates.projectMember.findMany).not.toHaveBeenCalled();
  });
  it.each([
    ["affiliate_contract", "projectAffiliateContractFact", "contract_director"],
    ["affiliate_settlement", "projectAffiliateSettlementFact", "contract_director"],
    ["affiliate_payment", "projectAffiliatePaymentFact", "finance_director"],
    ["affiliate_company_contract", "projectAffiliateCompanyContract", "contract_director"],
    ["upstream_settlement", "projectUpstreamSettlement", "contract_director"],
    ["owner_contract", "projectOwnerContract", "contract_director"]
  ])("projects %s pending facts and excludes drafts", async (kind, model, role) => {
    const data = { [model]: [row({ status: "pending_confirm", recordedByUserId: "author" })] };
    const result = await load(kind, data);
    expect(result?.status).toBe("in_progress");
    expect(result?.nodes[0]).toMatchObject({ scope: "global_or_project", roleKeys: expect.arrayContaining([role]) });
    data[model][0].status = "draft";
    expect(await load(kind, data)).toBeNull();
  });
  it("restricts oral upstream funds to finance director and excludes unreconciled differences", async () => {
    const fact = row({ status: "pending_confirm", recordedByUserId: "author", basisType: "oral", factType: "receipt" });
    expect((await load("upstream_fund", { projectUpstreamFundFact: [fact] }))?.nodes[0].roleKeys).toEqual(["finance_director"]);
    fact.factType = "unreconciled_receipt_difference";
    expect(await load("upstream_fund", { projectUpstreamFundFact: [fact] })).toBeNull();
  });
  it("retains frozen handlers but requires global comprehensive director for governed seal", async () => {
    const data = {
      contractVersion: [row({ contractId: "contract", status: "approved_pending_seal", contractGovernanceVersion: 1 })], contract: [row({ id: "contract", ownerUserId: "author" })], contractSealTask: [row({ id: "task", status: "pending_approval", handlerUserId: "handler" })]
    };
    const result = await load("contract_seal", data);
    expect(result?.nodes[0]).toMatchObject({ scope: "global", roleKeys: ["comprehensive_director"] });
    expect(result?.participantIds).toContain("handler");
    expect(result?.lockTargets).toEqual([{ table: "ContractVersion", id: "item" }, { table: "ContractSealTask", id: "task" }]);
    data.contractVersion[0].status = "draft";
    expect(await load("contract_seal", data)).toBeNull();
  });
  it("targets only current tax stage while retaining later approvers and previous actor", async () => {
    const revision = row({
      status: "pending_contract_confirmation", submittedAt: at, submittedByUserId: "author", contractId: "contract", contractVersionId: "version", financeReviewedByUserId: "former-finance", financeReviewedAt: at
    });
    const result = await load("tax_fact_review", { contractTaxFactRevision: [revision], contract: [row({ id: "contract" })] });
    expect(result?.currentNodeIndex).toBe(1);
    expect(result?.nodes.map(n => n.status)).toEqual(["已通过", "处理中"]);
    expect(result?.history[0].actorUserId).toBe("former-finance");
  });
  it("routes each takeover correction scope using the current domain reviewer policy", async () => {
    const correction = row({
      status: "submitted", submittedAt: at, createdByUserId: "creator", takeoverId: "takeover", correctionScope: "historical_settlement"
    });
    const data = {
      contractTakeoverCorrection: [correction], contractTakeover: [row({ id: "takeover", takeoverStatus: "confirmed", contractId: "contract" })], contract: [row({ id: "contract" })]
    };
    expect((await load("takeover_correction", data))?.nodes[0]).toMatchObject({ roleKeys: ["contract_director"], excludeUserIds: undefined });
    correction.correctionScope = "historical_payment";
    expect((await load("takeover_correction", data))?.nodes[0].roleKeys).toEqual(["finance_director"]);
  });
  it("keeps independent department pending confirmations and suppresses stale finance basis", async () => {
    const contractFacts = {
      takeoverId: "item", revision: 2, financeBasisRevision: 2, confirmedRevision: null, updatedByUserId: "contract-author", updatedAt: at
    };
    const financeFacts = {
      takeoverId: "item", revision: 1, basedOnContractRevision: 2, basedOnFinanceBasisRevision: 2, confirmedRevision: null, updatedByUserId: "finance-author", updatedAt: at
    };
    const data = {
      contractTakeover: [row({ contractId: "contract", createdByUserId: "author" })], contract: [row({ id: "contract" })], contractTakeoverContractFacts: [contractFacts], contractTakeoverFinanceFacts: [financeFacts]
    };
    expect((await load("takeover_contract_confirmation", data))?.status).toBe("in_progress");
    expect((await load("takeover_finance_confirmation", data))?.status).toBe("in_progress");
    financeFacts.basedOnFinanceBasisRevision = 1;
    expect((await load("takeover_contract_confirmation", data))?.nodes[1].status).toBe("未开始");
    expect((await load("takeover_finance_confirmation", data))?.nodes[0].status).toBe("未开始");
  });
  it("does not remind material directors for a replaced receipt version", async () => {
    const procurement = row({ id: "procurement", status: "approved_in_progress", currentVersionId: "version", handlerUserId: "handler" });
    const data = {
      spotProcurementReceipt: [
        row({
          procurementId: "procurement", procurementVersionId: "version", status: "submitted", submittedAt: at, firstSubmittedAt: at, handlerUserId: "handler", currentRevisionNo: 1
        })
      ], spotProcurement: [procurement], spotProcurementVersion: [row({ id: "version", status: "approved", handlerUserId: "handler" })], spotProcurementReceiptRevision: [row({ receiptId: "item", revisionNo: 1, procurementVersionId: "version", handlerUserId: "handler", submittedAt: at })]
    };
    expect((await load("receipt_review", data))?.status).toBe("in_progress");
    procurement.currentVersionId = "replacement";
    expect((await load("receipt_review", data))?.nodes[0].status).toBe("未开始");
  });
  it.each(["no_invoice", "invoice_exception"])("does not remind retired real-form %s reviews", async (kind) => {
    const model = kind === "no_invoice" ? "noInvoiceConfirmation" : "invoiceExceptionConfirmation";
    const payment = row({ paymentType: null });
    const data = {
      [model]: [
        row({
          status: "pending_review", procurementId: "procurement", receiptId: "receipt", procurementVersionId: "version", receiptRevisionNo: 1, procurementLineId: "line"
        })
      ], spotProcurement: [row({ id: "procurement", status: "approved_in_progress", currentVersionId: "version" })], spotProcurementReceipt: [row({ id: "receipt", status: "reviewed", currentRevisionNo: 1, procurementVersionId: "version" })], spotProcurementVersion: [row({ id: "version", status: "approved" })], spotProcurementReceiptLine: [row({ procurementLineId: "line" })], spotProcurementPayment: [payment], spotProcurementReceiptRevision: [row({ receiptId: "receipt", procurementId: "procurement", procurementVersionId: "version", revisionNo: 1 })], spotProcurementReceiptReview: [row({ receiptId: "receipt", receiptRevisionNo: 1, procurementVersionId: "version", decision: "approved", sequenceNo: 1 })]
    };
    expect((await load(kind, data))?.status).toBe("in_progress");
    payment.paymentType = "normal";
    expect((await load(kind, data))?.nodes[0].status).toBe("未开始");
  });
  it("keeps project loan repayment history without advertising a pending finance duty", async () => {
    const account = row({ id: "account", scopeKey: "project:project", userId: "borrower" });
    const data = {
      employeeLoanRepayment: [row({ status: "recorded", recordedByUserId: "recorder", loanAccountId: "account" })], employeeProjectLoanAccount: [account]
    };
    const historical = await load("loan_repayment", data);
    expect(historical?.participantIds).toContain("borrower");
    expect(historical?.nodes[0]).toMatchObject({ status: "未开始", roleKeys: ["finance_director"] });
    account.scopeKey = "company:company";
    expect(await load("loan_repayment", data)).toBeNull();
  });
  it.each([
    ["contract_template", "contractBusinessTemplateVersion", "contractBusinessTemplate", "templateId"],
    ["layout_template", "contractLayoutTemplateVersion", "contractLayoutTemplate", "layoutTemplateId"],
    ["standard_clause", "standardClauseVersion", "standardClause", "clauseId"]
  ])("preserves %s technical publication policy without exposing drafts", async (kind, model, parent, key) => {
    const version = row({ status: "submitted", submittedByUserId: "author", [key]: "parent" });
    const data = { [model]: [version], [parent]: [row({ id: "parent" })] };
    const result = await load(kind, data);
    expect(result?.nodes[0].scope).toBe("global");
    expect(result?.nodes[0].roleKeys.includes("super_admin")).toBe(false);
    version.status = "draft";
    expect(await load(kind, data)).toBeNull();
  });
  it("loads both archive confirmation mechanisms against the real schema", async () => {
    const contract = await load("contract_archive", {
      contractVersion: [row({ contractId: "contract", status: "pending_archive_confirm", contractGovernanceVersion: 1 })], contract: [row({ id: "contract", ownerUserId: "author" })], contractFormalFile: [row({ uploadedByUserId: "handler", status: "active" })], contractSealTask: [row({ status: "completed", handlerUserId: "handler" })]
    });
    expect(contract?.status).toBe("in_progress");
    expect(contract?.nodes[0].scope).toBe("global");
    const settlement = await load("settlement_archive", {
      settlement: [row({ status: "pending_archive_confirm", preparedByUserId: "author" })], settlementArchiveFile: [row({ uploadedByUserId: "handler", status: "pending_confirm" })], settlementSignedDocument: [row({ uploadedByUserId: "handler" })]
    });
    expect(settlement?.status).toBe("in_progress");
    expect(settlement?.nodes[0]).toMatchObject({ scope: "global_or_project", roleKeys: ["contract_director"] });
  });
  it("includes submitted legacy takeover reviews and excludes unsent drafts", async () => {
    const takeover = row({ contractId: "contract", takeoverStatus: "pending_review", submittedByUserId: "author", submittedAt: at });
    const data = { contractTakeover: [takeover], contract: [row({ id: "contract" })] };
    expect((await load("takeover_review", data))?.status).toBe("in_progress");
    takeover.takeoverStatus = "draft";
    takeover.submittedAt = null;
    expect(await load("takeover_review", data)).toBeNull();
  });
  it("only reminds finance for an open requested abnormal termination", async () => {
    const procurement = row({ id: "procurement", status: "approved_in_progress" });
    const data = {
      spotProcurementAbnormalTermination: [row({ status: "requested", requestedByUserId: "requester", procurementId: "procurement" })], spotProcurement: [procurement]
    };
    expect((await load("abnormal_termination", data))?.nodes[0]).toMatchObject({ status: "处理中", roleKeys: ["finance_director"] });
    procurement.status = "closed";
    expect((await load("abnormal_termination", data))?.nodes[0].status).toBe("未开始");
  });
  it("includes batch acceptance review and historical reviewers", async () => {
    const data = {
      contractTakeoverBatch: [row({ status: "under_review", createdByUserId: "importer", responsibleUserId: "responsible", batchNo: "B1" })], auditLog: [row({ actorUserId: "previous-reviewer" })]
    };
    const result = await load("takeover_batch_review", data);
    expect(result?.status).toBe("in_progress");
    expect(result?.participantIds).toContain("previous-reviewer");
    expect(result?.history[0].action).toBe("批次复核");
  });
  it("excludes a final-contract uploader from confirmation unless also the designated handler", async () => {
    const task = row({ status: "completed", handlerUserId: "handler" });
    const data = {
      contractVersion: [row({ contractId: "contract", status: "pending_archive_confirm", contractGovernanceVersion: 1 })], contract: [row({ id: "contract" })], contractFormalFile: [row({ uploadedByUserId: "uploader", status: "active" })], contractSealTask: [task]
    };
    expect((await load("contract_archive", data))?.nodes[0].excludeUserIds).toEqual(["uploader"]);
    task.handlerUserId = "uploader";
    expect((await load("contract_archive", data))?.nodes[0].excludeUserIds).toEqual([]);
  });
  it("routes both written and oral affiliate payments to finance director",async()=>{
    const fact=row({status:"pending_confirm",recordedByUserId:"author",basisType:"written"});
    const data={projectAffiliatePaymentFact:[fact]};
    expect((await load("affiliate_payment",data))?.nodes[0].roleKeys).toEqual(["finance_director"]);
    fact.basisType="oral";expect((await load("affiliate_payment",data))?.nodes[0].roleKeys).toEqual(["finance_director"]);
  });
  it("preserves stopped publication as cancelled even when it previously published",async()=>{
    const result=await load("standard_clause",{standardClauseVersion:[row({status:"stopped",clauseId:"parent",submittedByUserId:"author",publishedAt:at,publishedByUserId:"publisher"})],standardClause:[row({id:"parent"})]});
    expect(result?.status).toBe("cancelled");expect(result?.nodes[0].status).toBe("未执行");expect(result?.history[0].action).toBe("审核发布");
  });

  it.each([
    ["contract_seal","contract_version","contract.seal.approve","同意用章"],
    ["contract_archive","contract_version","contract.formal_file.return_correction","归档退回补正"],
    ["takeover_review","contract_takeover","contract_takeover.return_for_supplement","退回补充"]
  ])("lets a former actual %s reviewer read history without restoring review authority",async(kind,businessType,action,label)=>{
    const data:Data={
      contractVersion:[row({contractId:"contract",status:"seal_approved_pending_archive",contractGovernanceVersion:null})],
      contract:[row({id:"contract",ownerUserId:"author"})],
      contractTakeover:[row({contractId:"contract",takeoverStatus:"needs_supplement",submittedAt:at,createdByUserId:"author"})],
      auditLog:[row({id:"audit",businessType,businessId:"item",action,actorUserId:"former-reviewer",metadata:{reason:"请补齐"}}),row({id:"download",businessType,businessId:"item",action:"file.download",actorUserId:"reader"}),row({id:"foreign",businessType,businessId:"another",action,actorUserId:"foreign-reviewer"})],
      user:[row({id:"former-reviewer",name:"离任审批人",isActive:true}),row({id:"reader",name:"文件读取人",isActive:true}),row({id:"foreign-reviewer",isActive:true})],
      project:[row({id:"project",name:"本地项目"})]
    };
    const service=new IndependentApprovalProgressService(db(data) as unknown as PrismaService,{available:()=>false} as ApprovalSmsService);
    const detail=await service.detail(`independent:${kind}:item`,"former-reviewer");
    expect(detail.history.some(event=>event.actor.id==="former-reviewer"&&event.action===label)).toBe(true);
    expect(detail.pendingRecipients).toEqual([]);
    expect(detail.nodes.flatMap(node=>node.participants).some(person=>person.id==="former-reviewer")).toBe(false);
    await expect(service.detail(`independent:${kind}:item`,"reader")).rejects.toThrow("无权查看");
    await expect(service.detail(`independent:${kind}:item`,"foreign-reviewer")).rejects.toThrow("无权查看");
  });

});

describe('latest-main independent approval sources', () => {
  it.each([
    ['contract_bank_verification','contractBankVerificationRequest','finance_director','global'],
    ['contract_proxy_execution','contractProxyExecution','finance_director','global_or_project'],
    ['upward_contract_amount_revision','upwardContractAmountRevision','contract_director','global_or_project'],
    ['upward_receipt_match','upwardReceiptMatch','finance_director','global_or_project']
  ])('%s preserves actual confirmer scope, self-review exclusion and active-project gate', async(kind,model,role,scope)=>{
    const record=row({status:'pending_confirm',recordedByUserId:'author'});
    const project=row({id:'project',isActive:true});
    const data={[model]:[record],project:[project]};
    const pending=await load(kind,data);
    expect(pending?.nodes[0]).toMatchObject({roleKeys:[role],scope,excludeUserIds:['author'],status:'处理中'});
    expect(pending?.requiresActiveProject).toBe(true);
    expect(pending?.lockTargets[0]).toEqual({table:'Project',id:'project'});
    project.isActive=false;
    expect((await load(kind,data))?.nodes[0].status).toBe('未开始');
    record.status='returned';
    expect((await load(kind,data))?.status).toBe('rejected');
    record.status='draft';
    expect(await load(kind,data)).toBeNull();
  });
  it('economic review targets finance only after contract approval and excludes both preparer and first reviewer',async()=>{
    const record=row({status:'pending_review',financeRequired:true,preparedByUserId:'author'});
    const data={contractEconomicReview:[record],project:[row({id:'project',isActive:true})]};
    const first=await load('contract_economic_review',data);
    expect(first?.nodes.map(n=>n.status)).toEqual(['处理中','未开始']);
    record.status='pending_finance';record.contractReviewedById='first-reviewer';
    const second=await load('contract_economic_review',data);
    expect(second?.currentNodeIndex).toBe(1);
    expect(second?.nodes[1]).toMatchObject({roleKeys:['finance_director'],excludeUserIds:['author','first-reviewer'],status:'处理中'});
    record.status='superseded';
    expect((await load('contract_economic_review',data))?.status).toBe('cancelled');
  });
  it('employee referral uses real global managers and resubmission returns to first review without inventing an applicant account',async()=>{
    const record=row({status:'chairman_review',proposedRoles:['finance_director']});
    const data={employeeRegistration:[record],auditLog:[row({businessType:'employee_registration',businessId:'item',action:'employee.registration.refer',actorUserId:'former-manager'})]};
    const referred=await load('employee_registration',data);
    expect(referred?.currentNodeIndex).toBe(1);
    expect(referred?.nodes[1]).toMatchObject({roleKeys:['chairman'],scope:'global',status:'处理中'});
    expect(referred?.applicantUserId).toBe('');
    expect(referred?.history[0].actorUserId).toBe('former-manager');
    record.status='pending';
    const resumed=await load('employee_registration',data);
    expect(resumed?.currentNodeIndex).toBe(0);
    expect(resumed?.nodes.map(n=>n.status)).toEqual(['处理中','未开始']);
    expect(resumed?.nodes[0].roleKeys).toEqual(['comprehensive_director']);
  });
});

describe("V2 contract seal/archive, takeover pending_finance, construction payment corrections, and new independent sources", () => {
  it("recognizes V2 contract_seal task status=in_seal as pending for global comprehensive_director", async () => {
    const data = {
      contractVersion: [row({ contractId: "contract", status: "approved_pending_seal", numericProtocolVersion: 2 })],
      contract: [row({ id: "contract", ownerUserId: "author", code: "HT-V2" })],
      contractSealTask: [row({ id: "seal-v2", status: "in_seal", handlerUserId: "handler" })]
    };
    const result = await load("contract_seal", data);
    expect(result?.status).toBe("in_progress");
    expect(result?.nodes[0]).toMatchObject({ status: "处理中", scope: "global", roleKeys: ["comprehensive_director"] });
    expect(result?.lockTargets).toEqual([{ table: "ContractVersion", id: "item" }, { table: "ContractSealTask", id: "seal-v2" }]);
  });

  it("recognizes V2 contract_archive pending_confirm via ContractV2ArchiveReview on seal_approved_pending_archive", async () => {
    const reviewAt = new Date("2026-10-28T00:00:00Z");
    const data = {
      contractVersion: [row({ contractId: "contract", status: "seal_approved_pending_archive", numericProtocolVersion: 2 })],
      contract: [row({ id: "contract", ownerUserId: "author", code: "HT-V2-ARC" })],
      contractSealTask: [row({ id: "seal-v2", status: "completed", handlerUserId: "handler" })],
      contractV2ArchiveReview: [row({ id: "v2-review-1", contractVersionId: "item", status: "pending_confirm", submittedByUserId: "uploader", updatedAt: reviewAt })]
    };
    const result = await load("contract_archive", data);
    expect(result?.status).toBe("in_progress");
    expect(result?.nodes[0]).toMatchObject({ status: "处理中", scope: "global", roleKeys: ["contract_director"], excludeUserIds: ["uploader"] });
    expect(result?.lockTargets).toEqual([{ table: "ContractVersion", id: "item" }, { table: "ContractV2ArchiveReview", id: "v2-review-1" }]);
    expect(result?.updatedAt).toEqual(reviewAt);
  });

  it("recognizes takeover_review pending_finance stage and three-stage progression to pending_review", async () => {
    const takeoverRow = row({ contractId: "contract", takeoverStatus: "pending_finance", createdByUserId: "creator" });
    const data = { contractTakeover: [takeoverRow], contract: [row({ id: "contract", code: "HT-TK" })] };
    const financeStage = await load("takeover_review", data);
    expect(financeStage?.status).toBe("in_progress");
    expect(financeStage?.currentNodeIndex).toBe(0);
    expect(financeStage?.nodes.map(n => ({ roleKeys: n.roleKeys, status: n.status }))).toEqual([
      { roleKeys: ["finance_staff"], status: "处理中" },
      { roleKeys: ["finance_director"], status: "未开始" },
      { roleKeys: ["contract_director"], status: "未开始" }
    ]);

    takeoverRow.takeoverStatus = "pending_review";
    takeoverRow.historicalBalanceConfirmedByUserId = "fin-dir";
    takeoverRow.historicalBalanceConfirmedAt = at;
    const contractStage = await load("takeover_review", data);
    expect(contractStage?.currentNodeIndex).toBe(2);
    expect(contractStage?.nodes.map(n => n.status)).toEqual(["已通过", "已通过", "处理中"]);
    expect(contractStage?.participantIds).toContain("fin-dir");
  });

  it("routes upstream_fund and affiliate_payment construction payment correction rows to finance_director", async () => {
    const upstreamCorrection = row({ status: "pending_confirm", recordedByUserId: "author", basisType: "written", factType: "receipt", entryKind: "correction", adjustsFactId: "orig-1" });
    expect((await load("upstream_fund", { projectUpstreamFundFact: [upstreamCorrection] }))?.nodes[0].roleKeys).toEqual(["finance_director"]);

    const upstreamRemittance = row({ status: "pending_confirm", recordedByUserId: "author", basisType: "written", factType: "affiliate_remittance_to_company", entryKind: "original" });
    expect((await load("upstream_fund", { projectUpstreamFundFact: [upstreamRemittance] }))?.nodes[0].roleKeys).toEqual(["finance_director"]);

    const affiliateReversal = row({ status: "pending_confirm", recordedByUserId: "author", basisType: "written", entryKind: "reversal", adjustsFactId: "orig-2" });
    expect((await load("affiliate_payment", { projectAffiliatePaymentFact: [affiliateReversal] }))?.nodes[0].roleKeys).toEqual(["finance_director"]);
  });

  it.each([
    ["project_cash_return", "projectCashReturnRegistration", "CR-001"],
    ["fund_advance_receipt", "registeredFundAdvanceReceipt", "AR-001"],
    ["non_operating_income", "nonOperatingIncomeRegistration", "NOI-001"],
    ["offline_paid_backfill", "offlinePaidBackfillRecord", "BF-001"],
    ["principal_repayment_backfill", "principalRepaymentBackfillRecord", "HKBL-001"],
    ["outbound_loan_repayment", "outboundLoanRepayment", "DWJHK-001"],
    ["loan_bilateral_offset", "loanBilateralOffsetRecord", "JKHD-001"]
  ])("projects historical receipt/backfill %s for global finance_director", async (kind, modelName, code) => {
    const r = row({ status: "pending_review", createdByUserId: "cashier", code });
    const pending = await load(kind, { [modelName]: [r] });
    expect(pending?.status).toBe("in_progress");
    expect(pending?.businessCode).toBe(code);
    expect(pending?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });
    r.status = "confirmed";
    expect((await load(kind, { [modelName]: [r] }))?.status).toBe("approved");
    r.status = "reversed";
    expect((await load(kind, { [modelName]: [r] }))?.status).toBe("cancelled");
  });

  it("projects outbound_loan_backfill only for entryMode=backfill rows and ignores approval mode rows", async () => {
    const backfill = row({ entryMode: "backfill", status: "pending_review", createdByUserId: "cashier", code: "DWJBL-001" });
    const pending = await load("outbound_loan_backfill", { outboundLoan: [backfill] });
    expect(pending?.status).toBe("in_progress");
    expect(pending?.businessCode).toBe("DWJBL-001");
    expect(pending?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });

    backfill.status = "confirmed";
    expect((await load("outbound_loan_backfill", { outboundLoan: [backfill] }))?.status).toBe("approved");

    const approvalMode = row({ entryMode: "approval", status: "pending_review", createdByUserId: "cashier", code: "DWJ-001" });
    expect(await load("outbound_loan_backfill", { outboundLoan: [approvalMode] })).toBeNull();
  });

  it("projects registered_fund_transfer by destination account kind and rejected_held resolution", async () => {
    const transfer = row({ status: "pending_receipt", createdByUserId: "creator", sourceAccountId: "acc-src", destinationAccountId: "acc-dst", evidenceReference: "TR-001" });
    const publicCashData = {
      registeredFundTransfer: [transfer],
      registeredFundAccount: [row({ id: "acc-src", kind: "company_bank" }), row({ id: "acc-dst", kind: "public_cash" })]
    };
    expect((await load("registered_fund_transfer", publicCashData))?.nodes[0]).toMatchObject({ roleKeys: ["comprehensive_director"], scope: "global", status: "处理中" });

    transfer.status = "rejected_held";
    const rejectedHeld = await load("registered_fund_transfer", publicCashData);
    expect(rejectedHeld?.nodes[0]).toMatchObject({ roleKeys: ["finance_staff", "finance_director"], selectedUserIds: ["creator"], status: "处理中" });
  });

  it("projects company_transfer_original_debt_correction using requestedAt and transfer project", async () => {
    const corr = { id: "item", outgoingEventId: "evt-1", status: "pending", requestedByUserId: "staff", requestedAt: at };
    const result = await load("company_transfer_original_debt_correction", {
      companyTransferOriginalDebtCorrection: [corr],
      companyTransferEvent: [row({ id: "evt-1", transferId: "tr-1" })],
      companyTransfer: [row({ id: "tr-1", sourceProjectId: "proj-1", code: "HZ-009" })]
    });
    expect(result?.projectId).toBe("proj-1");
    expect(result?.businessCode).toBe("HZ-009");
    expect(result?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });
  });

  it("projects external_contract_seal (upward only) and external_contract_archive", async () => {
    const upward = row({ applicationType: "upward", status: "approved_pending_seal", applicantUserId: "app", applicationCode: "ECA-01" });
    expect((await load("external_contract_seal", { externalContractApplication: [upward] }))?.nodes[0]).toMatchObject({
      roleKeys: ["comprehensive_director"], scope: "global", status: "处理中"
    });
    upward.applicationType = "outside";
    expect(await load("external_contract_seal", { externalContractApplication: [upward] })).toBeNull();

    upward.status = "pending_archive_confirm";
    expect((await load("external_contract_archive", { externalContractApplication: [upward] }))?.nodes[0]).toMatchObject({
      roleKeys: ["contract_director"], scope: "global_or_project", status: "处理中"
    });
  });

  it("projects contract_signed_change and signed_contract_settlement", async () => {
    const signedChange = await load("contract_signed_change", {
      contractSignedChange: [
        row({
          contractId: "c-1",
          status: "pending_review",
          submittedByUserId: "staff",
          amountDeltaYuan: "-1250.50"
        })
      ],
      contract: [row({ id: "c-1", projectId: "p-1", code: "HT-01", ownerUserId: "owner" })]
    });
    expect(signedChange?.projectId).toBe("p-1");
    expect(signedChange?.amountCents).toBe(-125_050n);
    expect(signedChange?.nodes[0]).toMatchObject({ roleKeys: ["contract_director"], status: "处理中" });

    const settlementRow = row({ state: "pending_review", ownerUserId: "staff", number: "JS-S-01" });
    const signedSettlement = await load("signed_contract_settlement", { signedContractSettlement: [settlementRow] });
    expect(signedSettlement?.status).toBe("in_progress");
    expect(signedSettlement?.businessCode).toBe("JS-S-01");
    expect(signedSettlement?.nodes[0]).toMatchObject({ roleKeys: ["contract_director"], status: "处理中" });
    settlementRow.state = "returned";
    expect((await load("signed_contract_settlement", { signedContractSettlement: [settlementRow] }))?.status).toBe("rejected");
  });

  it("projects public_cash_handover, operating_cost_attribution, payment_execution_correction, and owner_contract_supplement", async () => {
    const handover = await load("public_cash_handover", {
      publicCashHandover: [row({ status: "pending", accountId: "cash-1", fromCustodianId: "old-c", toCustodianId: "new-c", startedByUserId: "old-c", startedRevision: 1, evidenceReference: "HO-1" })],
      registeredFundAccount: [row({ id: "cash-1", writeRevision: 1 })]
    });
    expect(handover?.nodes[0]).toMatchObject({ roleKeys: ["comprehensive_director"], selectedUserIds: ["new-c"], scope: "global", status: "处理中" });

    const attribution = await load("operating_cost_attribution", {
      operatingCostAttributionConfirmation: [row({ status: "pending_review", requestedByUserId: "acc", companyNameSnapshot: "甲公司" })]
    });
    expect(attribution?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], status: "处理中" });

    const payCorr = await load("payment_execution_correction", {
      paymentExecutionCorrection: [row({ status: "pending_confirm", requestedByUserId: "staff", paymentRequestId: "pay-1", correctedAmountCents: 80000n })],
      paymentRequest: [row({ id: "pay-1", code: "FK-001" })]
    });
    expect(payCorr?.businessCode).toBe("FK-001");
    expect(payCorr?.targetPath).toBe("/付款管理/pay-1?tab=execution&correctionId=item");
    expect(payCorr?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });

    const payCorrRejected = await load("payment_execution_correction", {
      paymentExecutionCorrection: [row({ status: "rejected", requestedByUserId: "staff", rejectedByUserId: "dir", rejectedAt: new Date("2026-11-05T00:00:00Z"), rejectionReason: "金额与回单不符", paymentRequestId: "pay-1" })],
      paymentRequest: [row({ id: "pay-1", code: "FK-001" })]
    });
    expect(payCorrRejected?.status).toBe("rejected");
    expect(payCorrRejected?.nodes[0]?.status).toBe("已驳回");

    const ownerSupp = await load("owner_contract_supplement", {
      projectOwnerContractSupplement: [row({ status: "pending_confirm", recordedByUserId: "staff", supplementCode: "BC-01" })]
    });
    expect(ownerSupp?.nodes[0]).toMatchObject({ roleKeys: ["contract_director"], status: "处理中" });
  });

  it("projects fund_movement", async () => {
    const movement = await load("fund_movement", {
      fundMovement: [row({ status: "submitted", sourceProjectId: "p-src", createdByUserId: "acc", kind: "cross_project_payment" })]
    });
    expect(movement?.projectId).toBe("p-src");
    expect(movement?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });
  });

  it("projects active historical_expense operating_takeover_batch and company_history_expense_batch", async () => {
    const opBatch = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", sceneKeys: ["historical_expense"], createdByUserId: "creator", batchNo: "OP-B1" })]
    });
    expect(opBatch?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], status: "处理中" });
    expect(opBatch?.targetPath).toBe("/历史费用核实入账?projectId=project&recordId=item");

    const histBatch = row({ status: "under_review", batchNo: "HE-B1", revision: 2, confirmedRevision: 1, createdByUserId: "creator", activatedAt: null });
    expect((await load("company_history_expense_batch", { companyHistoryExpenseBatch: [histBatch] }))?.nodes[0]).toMatchObject({
      roleKeys: ["finance_director"], scope: "global", status: "处理中"
    });
    histBatch.confirmedRevision = 2;
    expect((await load("company_history_expense_batch", { companyHistoryExpenseBatch: [histBatch] }))?.status).toBe("approved");
  });

  it("keeps historical_expense active across lifecycle and completely excludes retired multi-scene batches from approval center", async () => {
    const expenseRow = {
      id: "row-1",
      batchId: "item",
      rowNo: 1,
      sceneKey: "historical_expense",
      revision: 1,
      valuesSnapshot: { businessRef: "S-1", amountYuan: "100.00" }
    };
    const snap = fingerprint({
      rows: [{ id: expenseRow.id, revision: expenseRow.revision, values: expenseRow.valuesSnapshot }]
    });

    // 1. SQL selectors narrow to historical_expense batches in listIds / listRecentIds / listActiveIds
    const queryClient = db({});
    const queryDelegates = queryClient as unknown as Record<string, { findMany: jest.Mock }>;
    await source("operating_takeover_batch").listIds(queryClient);
    expect(queryDelegates.operatingTakeoverBatch.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ["under_review", "activated", "cancelled"] },
          sceneKeys: { array_contains: ["historical_expense"] }
        }
      })
    );
    await source("operating_takeover_batch").listRecentIds!(queryClient, 10);
    expect(queryDelegates.operatingTakeoverBatch.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ["under_review", "activated", "cancelled"] },
          sceneKeys: { array_contains: ["historical_expense"] }
        }
      })
    );
    await source("operating_takeover_batch").listActiveIds!(queryClient);
    expect(queryDelegates.operatingTakeoverBatch.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          status: "under_review",
          sceneKeys: { array_contains: ["historical_expense"] }
        }
      })
    );

    // 2. Active historical_expense batches (LSFY-*) work for under_review, activated, and cancelled
    const financeOnly = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", revision: 1, sceneKeys: ["historical_expense"], createdByUserId: "creator", batchNo: "LSFY-20261230001" })],
      operatingTakeoverRow: [expenseRow],
      operatingTakeoverConfirmation: []
    });
    expect(financeOnly?.status).toBe("in_progress");
    expect(financeOnly?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], status: "处理中" });
    expect(financeOnly?.targetPath).toBe("/历史费用核实入账?projectId=project&recordId=item");

    const activatedExpense = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "activated", revision: 2, sceneKeys: ["historical_expense"], createdByUserId: "creator", activatedByUserId: "fd-1", activatedAt: at, batchNo: "LSFY-20261230002" })],
      operatingTakeoverRow: [expenseRow],
      operatingTakeoverConfirmation: [
        { idempotencyKey: "k-fin", batchId: "item", profession: "finance", revision: 1, confirmedByUserId: "fd-1", confirmedAt: at, snapshot: { fingerprint: snap, rowCount: 1 } }
      ]
    });
    expect(activatedExpense?.status).toBe("approved");
    expect(activatedExpense?.nodes[0]?.status).toBe("已通过");
    expect(activatedExpense?.targetPath).toBe("/历史费用核实入账?projectId=project&recordId=item");

    const cancelledExpense = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "cancelled", revision: 1, sceneKeys: ["historical_expense"], createdByUserId: "creator", batchNo: "LSFY-20261230003" })],
      operatingTakeoverRow: [expenseRow],
      operatingTakeoverConfirmation: []
    });
    expect(cancelledExpense?.status).toBe("cancelled");
    expect(cancelledExpense?.nodes[0]?.status).toBe("未执行");

    // 3. Retired non-historical_expense batches (owner_settlement / mixed / empty) return null in all statuses
    for (const legacyStatus of ["under_review", "activated", "cancelled"] as const) {
      const legacyOwnerSettlement = await load("operating_takeover_batch", {
        operatingTakeoverBatch: [row({ status: legacyStatus, revision: 11, sceneKeys: ["owner_settlement"], createdByUserId: "creator", batchNo: "OT-20261023044551" })],
        operatingTakeoverRow: [{ ...expenseRow, sceneKey: "owner_settlement" }],
        operatingTakeoverConfirmation: [
          { idempotencyKey: "k-1", batchId: "item", profession: "contract", revision: 1, confirmedByUserId: "u-c", confirmedAt: at, snapshot: { fingerprint: snap, rowCount: 1 } }
        ]
      });
      expect(legacyOwnerSettlement).toBeNull();
    }

    const legacyMixedScenes = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", revision: 3, sceneKeys: ["historical_expense", "owner_settlement"], createdByUserId: "creator", batchNo: "OT-MIXED" })],
      operatingTakeoverRow: [
        expenseRow,
        { ...expenseRow, id: "row-2", rowNo: 2, sceneKey: "owner_settlement" }
      ],
      operatingTakeoverConfirmation: []
    });
    expect(legacyMixedScenes).toBeNull();

    const legacyEmptyScenes = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", revision: 1, sceneKeys: [], createdByUserId: "creator", batchNo: "OT-EMPTY" })],
      operatingTakeoverRow: [],
      operatingTakeoverConfirmation: []
    });
    expect(legacyEmptyScenes).toBeNull();

    // 4. IndependentApprovalProgressService hides retired batch from listForMerge (active/ended/all), detail, remind, recentPendingReminders, and overdue sweeps while keeping active historical_expense visible
    const serviceData: Data = {
      project: [row({ id: "project", name: "测试项目", isActive: true })],
      operatingTakeoverBatch: [
        row({ id: "legacy-batch", projectId: "project", status: "under_review", revision: 11, sceneKeys: ["owner_settlement"], createdByUserId: "creator", batchNo: "OT-20261023044551" }),
        row({ id: "legacy-activated", projectId: "project", status: "activated", revision: 2, sceneKeys: ["owner_settlement"], createdByUserId: "creator", activatedByUserId: "fd-1", activatedAt: at, batchNo: "OT-20261023044552" }),
        row({ id: "active-lsfy", projectId: "project", status: "under_review", revision: 1, sceneKeys: ["historical_expense"], createdByUserId: "creator", batchNo: "LSFY-20261230001" }),
        row({ id: "activated-lsfy", projectId: "project", status: "activated", revision: 2, sceneKeys: ["historical_expense"], createdByUserId: "creator", activatedByUserId: "fd-1", activatedAt: at, batchNo: "LSFY-20261230002" })
      ],
      operatingTakeoverRow: [
        { ...expenseRow, id: "r-legacy", batchId: "legacy-batch", sceneKey: "owner_settlement" },
        { ...expenseRow, id: "r-legacy-act", batchId: "legacy-activated", sceneKey: "owner_settlement" },
        { ...expenseRow, id: "r-active", batchId: "active-lsfy", sceneKey: "historical_expense" },
        { ...expenseRow, id: "r-active-act", batchId: "activated-lsfy", sceneKey: "historical_expense" }
      ],
      operatingTakeoverConfirmation: [
        { idempotencyKey: "k-legacy", batchId: "legacy-batch", profession: "contract", revision: 1, confirmedByUserId: "fd-1", confirmedAt: at, snapshot: { fingerprint: snap, rowCount: 1 } }
      ],
      user: [
        row({ id: "creator", name: "经办人", isActive: true, phone: "13800000001" }),
        row({ id: "fd-1", name: "财务主管", isActive: true, phone: "13800000002" })
      ],
      position: [row({ id: "pos-fd", key: "finance_director" })],
      userPosition: [{ userId: "fd-1", positionId: "pos-fd", projectId: null }],
      projectMember: [],
      auditLog: [
        {
          id: "rem-legacy",
          actorUserId: "creator",
          action: "approval_progress.in_app_request",
          businessType: "approval_progress_reminder",
          businessId: "independent:operating_takeover_batch:legacy-batch",
          metadata: { recipientIds: ["fd-1"], currentNodeIndex: 0, reminderToken: "stale-token" },
          createdAt: at
        }
      ]
    };
    const svcClient = db(serviceData);
    const svcDelegates = svcClient as unknown as Record<string, { findMany: jest.Mock }>;
    for (const table of ["operatingTakeoverRow", "operatingTakeoverConfirmation"]) {
      svcDelegates[table].findMany.mockImplementation(async (args: { where?: { batchId?: string } }) =>
        (serviceData[table] ?? []).filter((r) => !args?.where?.batchId || r.batchId === args.where.batchId)
      );
    }
    const prismaLike = Object.assign(svcClient as unknown as Record<string, unknown>, {
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(svcClient))
    });
    const service = new IndependentApprovalProgressService(
      prismaLike as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );

    const activeMerged = await service.listForMerge("fd-1", {
      kind: "operating_takeover_batch",
      statusScope: "active",
      allowViewer: true
    });
    expect(activeMerged.items.map((item) => item.businessId)).toEqual(["active-lsfy"]);
    expect(activeMerged.items[0]?.status).toBe("in_progress");
    expect(activeMerged.items[0]?.pendingRecipients.map((p) => p.id)).toEqual(["fd-1"]);

    const endedMerged = await service.listForMerge("fd-1", {
      kind: "operating_takeover_batch",
      statusScope: "ended",
      allowViewer: true
    });
    expect(endedMerged.items.map((item) => item.businessId)).toEqual(["activated-lsfy"]);
    expect(endedMerged.items[0]?.status).toBe("approved");

    const allMerged = await service.listForMerge("fd-1", {
      kind: "operating_takeover_batch",
      allowViewer: true
    });
    expect(allMerged.items.map((item) => item.businessId).sort()).toEqual(["activated-lsfy", "active-lsfy"]);

    await expect(service.detail("independent:operating_takeover_batch:legacy-batch", "fd-1")).rejects.toThrow("审核流程不存在或无权查看");
    await expect(
      service.remind(
        "independent:operating_takeover_batch:legacy-batch",
        "creator",
        "11111111-1111-4111-8111-111111111111",
        "any-token"
      )
    ).rejects.toThrow("审核流程不存在或无权查看");
    expect(await service.recentPendingReminders("fd-1", new Date(at.getTime() + 60_000))).toEqual([]);

    const activeDetail = await service.detail("independent:operating_takeover_batch:active-lsfy", "fd-1");
    expect(activeDetail.status).toBe("in_progress");
    expect(activeDetail.targetPath).toBe("/历史费用核实入账?projectId=project&recordId=active-lsfy");

    const overdue = await service.listActiveOverdueCandidates(
      svcClient,
      24 * 3_600_000,
      new Date("2026-12-10T02:00:00.000Z")
    );
    const takeoverOverdue = overdue.filter((c) => c.dutyKey.includes("operating_takeover_batch"));
    expect(takeoverOverdue.map((c) => c.dutyKey)).toEqual([
      "independent:operating_takeover_batch:active-lsfy:node:0:rev:1"
    ]);
  });

  it("projects all explicit Issue #917 status machines with empty AuditLog and exact timelines", async () => {
    const withdrawnAt = new Date("2026-11-02T09:30:00Z");
    const abandonedAt = new Date("2026-11-02T10:45:00Z");
    const assertZeroAuditReads = async (
      kind: string,
      tables: Record<string, Array<Record<string, unknown>>>
    ) => {
      const auditFindMany = jest.fn().mockResolvedValue([]);
      const db = Object.fromEntries(
        Object.entries(tables).map(([name, rows]) => [
          name,
          {
            findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
              rows.find((candidate) => Object.entries(where).every(([k, v]) => candidate[k] === v)) ?? null
            ),
            findMany: jest.fn(async () => rows)
          }
        ])
      ) as Record<string, unknown>;
      db.auditLog = { findMany: auditFindMany, findUnique: jest.fn().mockResolvedValue(null) };
      const subject = await SOURCES.find((s) => s.kind === kind)!.load(db as never, "item");
      expect(auditFindMany).not.toHaveBeenCalled();
      return subject;
    };

    // 1. Contract V2 archive review withdrawn leaves no phantom in_progress archive progress
    const withdrawnV2Archive = await load("contract_archive", {
      contractVersion: [row({ contractId: "c-1", status: "seal_approved_pending_archive", numericProtocolVersion: 2 })],
      contract: [row({ id: "c-1", projectId: "p-1", code: "HT-V2", ownerUserId: "u-staff" })],
      contractV2ArchiveReview: [row({ contractVersionId: "item", status: "withdrawn", submittedByUserId: "u-staff" })]
    });
    expect(withdrawnV2Archive).toBeNull();

    // 2. ContractTakeover withdrawn to draft is excluded
    const draftTakeover = await load("takeover_review", {
      contractTakeover: [row({ contractId: "c-1", takeoverStatus: "draft", submittedAt: at, createdByUserId: "u-staff" })],
      contract: [row({ id: "c-1", projectId: "p-1", code: "HT-TK", ownerUserId: "u-staff" })]
    });
    expect(draftTakeover).toBeNull();

    // 3. PublicCashHandover: all 5 explicit statuses with empty AuditLog
    const withdrawnHandover = await assertZeroAuditReads("public_cash_handover", {
      publicCashHandover: [
        row({
          status: "withdrawn",
          accountId: "cash-1",
          fromCustodianId: "old-c",
          toCustodianId: "new-c",
          startedByUserId: "old-c",
          startedRevision: 1,
          withdrawnByUserId: "old-c",
          withdrawnAt,
          withdrawReason: "金额填错",
          evidenceReference: "HO-WD"
        })
      ]
    });
    expect(withdrawnHandover?.status).toBe("cancelled");
    expect(withdrawnHandover?.nodes[0]?.status).toBe("未执行");
    expect(withdrawnHandover?.history).toEqual([
      { actorUserId: "old-c", action: "发起人撤回", createdAt: withdrawnAt, comment: "金额填错" }
    ]);
    expect(withdrawnHandover?.updatedAt).toEqual(withdrawnAt);

    const supersededHandover = await assertZeroAuditReads("public_cash_handover", {
      publicCashHandover: [
        row({
          status: "superseded",
          accountId: "cash-1",
          fromCustodianId: "old-c",
          toCustodianId: "new-c",
          startedByUserId: "old-c",
          startedRevision: 1
        })
      ]
    });
    expect(supersededHandover?.status).toBe("cancelled");

    const confirmedHandover = await assertZeroAuditReads("public_cash_handover", {
      publicCashHandover: [
        row({
          status: "confirmed",
          accountId: "cash-1",
          fromCustodianId: "old-c",
          toCustodianId: "new-c",
          startedByUserId: "old-c",
          startedRevision: 1
        })
      ],
      publicCashHandoverReceipt: [
        { handoverId: "item", confirmedByUserId: "new-c", createdAt: withdrawnAt }
      ]
    });
    expect(confirmedHandover?.status).toBe("approved");
    expect(confirmedHandover?.history).toEqual([
      { actorUserId: "new-c", action: "确认接收公共现金", createdAt: withdrawnAt, comment: null }
    ]);

    const awaitingReconHandover = await assertZeroAuditReads("public_cash_handover", {
      publicCashHandover: [
        row({
          status: "awaiting_reconciliation",
          accountId: "cash-1",
          fromCustodianId: "old-c",
          toCustodianId: "new-c",
          startedByUserId: "old-c",
          startedRevision: 1
        })
      ]
    });
    expect(awaitingReconHandover?.status).toBe("approved");

    // 4. FundMovement: never-submitted abandoned draft returns null; withdrawn-then-abandoned becomes cancelled with timeline event; draft stays null
    const draftMovement = await assertZeroAuditReads("fund_movement", {
      fundMovement: [row({ status: "draft", sourceProjectId: "p-src", createdByUserId: "acc", kind: "cross_project_payment" })]
    });
    expect(draftMovement).toBeNull();

    const neverSubmittedAbandonedMovement = await assertZeroAuditReads("fund_movement", {
      fundMovement: [
        row({
          status: "abandoned",
          sourceProjectId: "p-src",
          createdByUserId: "acc",
          abandonedByUserId: "acc",
          abandonedAt,
          abandonReason: "草稿放弃",
          kind: "cross_project_payment"
        })
      ]
    });
    expect(neverSubmittedAbandonedMovement).toBeNull();

    const abandonedMovement = await assertZeroAuditReads("fund_movement", {
      fundMovement: [
        row({
          status: "abandoned",
          sourceProjectId: "p-src",
          createdByUserId: "acc",
          lastWithdrawnByUserId: "acc",
          lastWithdrawnAt: at,
          abandonedByUserId: "acc",
          abandonedAt,
          abandonReason: "方案取消",
          kind: "cross_project_payment"
        })
      ]
    });
    expect(abandonedMovement?.status).toBe("cancelled");
    expect(abandonedMovement?.nodes[0]?.status).toBe("未执行");
    expect(abandonedMovement?.history).toEqual([
      { actorUserId: "acc", action: "发起人放弃", createdAt: abandonedAt, comment: "方案取消" }
    ]);

    // 6. CompanyHistoryExpenseBatch: draft/never-submitted abandoned -> null, under_review / unconfirmed partially_activated -> in_progress, confirmed partially_activated / activated -> approved, withdrawn+abandoned -> cancelled
    const draftHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({ status: "draft", batchNo: "HE-W3-1", revision: 1, confirmedRevision: null, createdByUserId: "creator", activatedAt: null })
      ]
    });
    expect(draftHistBatch).toBeNull();

    const neverSubmittedAbandonedHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({
          status: "abandoned",
          batchNo: "HE-W3-2-DRAFT",
          revision: 1,
          confirmedRevision: null,
          createdByUserId: "creator",
          activatedAt: null,
          abandonedByUserId: "creator",
          abandonedAt,
          abandonReason: "草稿放弃"
        })
      ]
    });
    expect(neverSubmittedAbandonedHistBatch).toBeNull();

    const abandonedHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({
          status: "abandoned",
          batchNo: "HE-W3-2",
          revision: 2,
          confirmedRevision: null,
          createdByUserId: "creator",
          activatedAt: null,
          withdrawnByUserId: "creator",
          withdrawnAt: at,
          abandonedByUserId: "creator",
          abandonedAt,
          abandonReason: "重复导入"
        })
      ]
    });
    expect(abandonedHistBatch?.status).toBe("cancelled");
    expect(abandonedHistBatch?.history).toEqual([
      { actorUserId: "creator", action: "发起人放弃", createdAt: abandonedAt, comment: "重复导入" }
    ]);

    const resubmittedHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({ status: "under_review", batchNo: "HE-W3-3", revision: 3, confirmedRevision: null, createdByUserId: "creator", activatedAt: null })
      ]
    });
    expect(resubmittedHistBatch?.status).toBe("in_progress");

    const partialUnconfirmedHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({ status: "partially_activated", batchNo: "HE-W3-4", revision: 3, confirmedRevision: 2, createdByUserId: "creator", activatedAt: at })
      ]
    });
    expect(partialUnconfirmedHistBatch?.status).toBe("in_progress");
    expect(partialUnconfirmedHistBatch?.nodes[0]?.status).toBe("处理中");

    const partialConfirmedHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({ status: "partially_activated", batchNo: "HE-W3-4B", revision: 3, confirmedRevision: 3, createdByUserId: "creator", activatedAt: at })
      ]
    });
    expect(partialConfirmedHistBatch?.status).toBe("approved");

    const activatedHistBatch = await assertZeroAuditReads("company_history_expense_batch", {
      companyHistoryExpenseBatch: [
        row({ status: "activated", batchNo: "HE-W3-5", revision: 3, confirmedRevision: 2, createdByUserId: "creator", activatedAt: at })
      ]
    });
    expect(activatedHistBatch?.status).toBe("approved");
  });

  it("R1 Audit Item 11: resolves affiliateNameSnapshot as payerName across all 6 contract follow-up approval sources and fixes affiliate_deduction payer/payee direction", async () => {
    const affContract = row({
      id: "c-aff",
      projectId: "p-1",
      code: "HT-AFF-01",
      name: "表外劳务分包合同",
      companyEntityName: "我方公司（不应误显）",
      counterparty: "劳务分包商乙",
      ownerUserId: "u-staff"
    });
    const affVersion = row({
      id: "cv-aff-1",
      contractId: "c-aff",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "affiliate",
      affiliateNameSnapshot: "中建表外施工企业",
      companyEntityNameSnapshot: "我方公司（不应误显）"
    });

    // 1. settlement_archive
    const settlementArchiveRes = await load("settlement_archive", {
      settlement: [row({ contractId: "c-aff", contractVersionId: "cv-aff-1", status: "pending_archive_confirm", code: "JS-AFF-1", periodLabel: "第1期", preparedByUserId: "u-staff" })],
      contract: [affContract],
      contractVersion: [affVersion],
      settlementArchiveFile: [row({ settlementId: "item", status: "pending_confirm", uploadedByUserId: "u-staff" })]
    });
    expect(settlementArchiveRes?.payerName).toBe("中建表外施工企业");
    expect(settlementArchiveRes?.payeeName).toBe("劳务分包商乙");

    // 2. tax_fact_review
    const taxRes = await load("tax_fact_review", {
      contractTaxFactRevision: [row({ contractId: "c-aff", contractVersionId: "cv-aff-1", status: "pending_finance_review", submittedAt: at, submittedByUserId: "u-staff" })],
      contract: [affContract],
      contractVersion: [affVersion]
    });
    expect(taxRes?.payerName).toBe("中建表外施工企业");

    // 3. takeover_correction
    const takeoverCorrRes = await load("takeover_correction", {
      contractTakeoverCorrection: [row({ takeoverId: "tk-aff", status: "submitted", submittedAt: at, submittedByUserId: "u-staff", correctionScope: "historical_settlement" })],
      contractTakeover: [row({ id: "tk-aff", contractId: "c-aff", contractVersionId: "cv-aff-1", takeoverStatus: "confirmed" })],
      contract: [affContract],
      contractVersion: [affVersion]
    });
    expect(takeoverCorrRes?.payerName).toBe("中建表外施工企业");

    // 4. takeover_review
    const takeoverRevRes = await load("takeover_review", {
      contractTakeover: [row({ contractId: "c-aff", contractVersionId: "cv-aff-1", takeoverStatus: "pending_review", submittedAt: at, submittedByUserId: "u-staff" })],
      contract: [affContract],
      contractVersion: [affVersion]
    });
    expect(takeoverRevRes?.payerName).toBe("中建表外施工企业");

    // 5. takeover_contract_confirmation / takeover_finance_confirmation
    const takeoverContractSide = await load("takeover_contract_confirmation", {
      contractTakeover: [row({ contractId: "c-aff", contractVersionId: "cv-aff-1", activatedAt: null, createdByUserId: "u-staff" })],
      contractTakeoverContractFacts: [row({ takeoverId: "item", revision: 1, financeBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-staff" })],
      contractTakeoverFinanceFacts: [row({ takeoverId: "item", revision: 1, basedOnFinanceBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-staff" })],
      contract: [affContract],
      contractVersion: [affVersion]
    });
    expect(takeoverContractSide?.payerName).toBe("中建表外施工企业");

    // 6. contract_signed_change (looks up effective version by contractId when contractVersionId is absent)
    const signedChangeRes = await load("contract_signed_change", {
      contractSignedChange: [row({ contractId: "c-aff", status: "pending_review", submittedByUserId: "u-staff", amountDeltaYuan: "1000.00" })],
      contract: [affContract],
      contractVersion: [affVersion]
    });
    expect(signedChangeRes?.payerName).toBe("中建表外施工企业");

    // 7. upstream_fund affiliate_deduction: payer is construction enterprise, payee is deduction counterparty
    const deductionRes = await load("upstream_fund", {
      projectUpstreamFundFact: [
        row({
          factType: "affiliate_deduction",
          status: "pending_confirm",
          affiliateNameSnapshot: "中建表外施工企业",
          counterpartyName: "税务代扣收款方",
          recordedByUserId: "u-staff",
          basisType: "written"
        })
      ]
    });
    expect(deductionRes?.payerName).toBe("中建表外施工企业");
    expect(deductionRes?.payeeName).toBe("税务代扣收款方");

    // 8. fund_advance_receipt & bank_fee_registration populate both payer and payee
    const advanceRes = await load("fund_advance_receipt", {
      registeredFundAdvanceReceipt: [
        row({
          status: "pending_review",
          code: "DZJK-202612-001",
          contributorNameSnapshot: "昆明滇池劳务公司",
          accountNameSnapshot: "云南建工智管基本户",
          createdByUserId: "u-staff"
        })
      ]
    });
    expect(advanceRes?.payerName).toBe("昆明滇池劳务公司");
    expect(advanceRes?.payeeName).toBe("云南建工智管基本户");

    const bankFeeRes = await load("bank_fee_registration", {
      bankFeeRegistration: [
        row({
          status: "pending_review",
          code: "SXF-202612-001",
          accountNameSnapshot: "云南建工智管基本户",
          createdByUserId: "u-staff"
        })
      ]
    });
    expect(bankFeeRes?.payerName).toBe("云南建工智管基本户");
    expect(bankFeeRes?.payeeName).toBe("开户银行");
  });

  it("PR3 FSM fixes: registered_fund_transfer uses received, takeoverSide cancels abandoned/voided, retired sources skip listActiveIds, signed_contract_settlement requires active project", async () => {
    // 1. registered_fund_transfer: confirmed state is "received" (never "confirmed")
    const receivedTransfer = row({
      status: "received",
      createdByUserId: "creator",
      sourceAccountId: "acc-src",
      destinationAccountId: "acc-dst",
      evidenceReference: "TR-RECV"
    });
    const transferData = {
      registeredFundTransfer: [receivedTransfer],
      registeredFundAccount: [
        row({ id: "acc-src", kind: "company_bank" }),
        row({ id: "acc-dst", kind: "public_cash" })
      ]
    };
    const loadedReceived = await load("registered_fund_transfer", transferData);
    expect(loadedReceived?.status).toBe("approved");
    expect(loadedReceived?.nodes[0]?.status).toBe("已通过");

    receivedTransfer.status = "confirmed";
    expect(await load("registered_fund_transfer", transferData)).toBeNull();

    // 2. takeoverSide: abandoned/voided takeovers are cancelled (not in_progress) and excluded from listActiveIds
    const contractFacts = {
      takeoverId: "item",
      revision: 1,
      financeBasisRevision: 1,
      confirmedRevision: null,
      updatedByUserId: "contract-author",
      updatedAt: at
    };
    const financeFacts = {
      takeoverId: "item",
      revision: 1,
      basedOnFinanceBasisRevision: 1,
      confirmedRevision: null,
      updatedByUserId: "finance-author",
      updatedAt: at
    };
    for (const terminalStatus of ["abandoned", "voided"] as const) {
      const takeoverData = {
        contractTakeover: [row({ contractId: "contract", createdByUserId: "author", activatedAt: null, takeoverStatus: terminalStatus })],
        contract: [row({ id: "contract" })],
        contractTakeoverContractFacts: [contractFacts],
        contractTakeoverFinanceFacts: [financeFacts]
      };
      for (const sideKind of ["takeover_contract_confirmation", "takeover_finance_confirmation"] as const) {
        const projected = await load(sideKind, takeoverData);
        expect(projected?.status).toBe("cancelled");
        expect(projected?.nodes.map((node) => node.status)).toEqual(["未执行", "未执行"]);
      }
    }

    const client = db({});
    const delegates = client as unknown as Record<string, { findMany: jest.Mock }>;
    await source("takeover_contract_confirmation").listActiveIds!(client);
    expect(delegates.contractTakeover.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { activatedAt: null, takeoverStatus: { notIn: ["abandoned", "voided"] } }
      })
    );

    // 3. 3 retired sources return [] from listActiveIds with 0 DB queries while layout_template remains active
    for (const [retiredKind, modelName] of [
      ["fund_movement", "fundMovement"],
      ["contract_template", "contractBusinessTemplateVersion"],
      ["standard_clause", "standardClauseVersion"]
    ] as const) {
      delegates[modelName].findMany.mockClear();
      expect(await source(retiredKind).listActiveIds!(client)).toEqual([]);
      expect(delegates[modelName].findMany).not.toHaveBeenCalled();
    }
    delegates.contractLayoutTemplateVersion.findMany.mockClear();
    await source("layout_template").listActiveIds!(client);
    expect(delegates.contractLayoutTemplateVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "submitted" } })
    );

    // 4. signed_contract_settlement sets requiresActiveProject = true so inactive projects never emit overdue candidates
    const signedRow = row({ state: "pending_review", ownerUserId: "staff", number: "JS-INACTIVE" });
    const signedSubject = await load("signed_contract_settlement", { signedContractSettlement: [signedRow] });
    expect(signedSubject?.requiresActiveProject).toBe(true);

    const inactiveProjectDb = db({
      signedContractSettlement: [signedRow],
      project: [row({ id: "project", isActive: false })],
      user: [row({ id: "dir-1", name: "合同主管", isActive: true })],
      position: [row({ id: "pos-cd", key: "contract_director" })],
      userPosition: [row({ userId: "dir-1", positionId: "pos-cd", projectId: "project" })],
      projectMember: []
    });
    const service = new IndependentApprovalProgressService(
      inactiveProjectDb as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );
    const overdue = await service.listActiveOverdueCandidates(
      inactiveProjectDb,
      24 * 3_600_000,
      new Date("2026-12-10T02:00:00.000Z")
    );
    expect(overdue.filter((c) => c.dutyKey.includes("signed_contract_settlement"))).toEqual([]);
  });

  it("P1-4, P1-12, P1-13: companyHistoryExpenseBatch includes partially_activated in listActiveIds; overdue skips ALL inactive project-scoped reviews and scopes dutyKey/enteredAt across resubmissions", async () => {
    const client = db({});
    const delegates = client as unknown as Record<string, { findMany: jest.Mock }>;
    await source("company_history_expense_batch").listActiveIds!(client);
    expect(delegates.companyHistoryExpenseBatch.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { status: { in: ["under_review", "partially_activated"] } }
      })
    );

    // P1-12: project-scoped independent reviews without explicit requiresActiveProject (e.g., contract_signed_change, payment_execution_correction)
    // MUST still skip inactive projects while allowing active projects and company-level (projectId=null) reviews.
    const oldAt = new Date("2026-12-01T00:00:00.000Z");
    const now = new Date("2026-12-10T02:00:00.000Z");
    const overdueDb = db({
      project: [
        row({ id: "proj-inactive", isActive: false }),
        row({ id: "proj-active", isActive: true })
      ],
      contract: [
        row({ id: "con-inactive", projectId: "proj-inactive", code: "HT-INACTIVE", ownerUserId: "staff" }),
        row({ id: "con-active", projectId: "proj-active", code: "HT-ACTIVE", ownerUserId: "staff" })
      ],
      contractSignedChange: [
        row({ id: "csc-inactive", contractId: "con-inactive", status: "pending_review", submittedByUserId: "staff", createdAt: oldAt, updatedAt: oldAt }),
        row({ id: "csc-active", contractId: "con-active", status: "pending_review", submittedByUserId: "staff", createdAt: oldAt, updatedAt: oldAt })
      ],
      outboundLoan: [
        row({
          id: "loan-rev2",
          entryMode: "backfill",
          status: "pending_review",
          projectId: null,
          revision: 2,
          code: "CJ-REV2",
          borrowerNameSnapshot: "张三",
          createdByUserId: "staff",
          returnedByUserId: "fd-1",
          returnedAt: new Date("2026-12-05T00:00:00.000Z"),
          returnReason: "补材料",
          createdAt: oldAt,
          updatedAt: new Date("2026-12-08T00:00:00.000Z")
        })
      ],
      contractTakeover: [
        row({
          id: "to-resubmitted",
          projectId: "proj-active",
          contractId: "con-active",
          takeoverStatus: "pending_cashier",
          createdByUserId: "staff",
          submittedByUserId: "staff",
          submittedAt: new Date("2026-12-10T00:00:00.000Z"),
          createdAt: oldAt,
          updatedAt: new Date("2026-12-10T00:00:00.000Z")
        }),
        row({
          id: "to-overdue-r1",
          projectId: "proj-active",
          contractId: "con-active",
          takeoverStatus: "pending_cashier",
          createdByUserId: "staff",
          submittedByUserId: "staff",
          submittedAt: new Date("2026-12-07T00:00:00.000Z"),
          createdAt: oldAt,
          updatedAt: new Date("2026-12-07T00:00:00.000Z")
        })
      ],
      auditLog: [
        {
          id: "al-1",
          businessType: "contract_takeover",
          businessId: "to-resubmitted",
          action: "contract_takeover.cashier_reject",
          actorUserId: "cashier-1",
          metadata: { reason: "金额不符" },
          createdAt: new Date("2026-12-05T00:00:00.000Z")
        },
        {
          id: "al-2",
          businessType: "contract_takeover",
          businessId: "to-overdue-r1",
          action: "contract_takeover.cashier_reject",
          actorUserId: "cashier-1",
          metadata: { reason: "凭证不齐" },
          createdAt: new Date("2026-12-05T00:00:00.000Z")
        }
      ],
      user: [
        row({ id: "dir-1", name: "合同主管", isActive: true }),
        row({ id: "fd-1", name: "财务主管", isActive: true }),
        row({ id: "cashier-1", name: "出纳", isActive: true })
      ],
      position: [
        row({ id: "pos-cd", key: "contract_director" }),
        row({ id: "pos-fd", key: "finance_director" }),
        row({ id: "pos-fs", key: "finance_staff" })
      ],
      userPosition: [
        { userId: "dir-1", positionId: "pos-cd", projectId: null },
        { userId: "fd-1", positionId: "pos-fd", projectId: null },
        { userId: "cashier-1", positionId: "pos-fs", projectId: null }
      ],
      projectMember: []
    });
    const service = new IndependentApprovalProgressService(
      overdueDb as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );
    const overdue = await service.listActiveOverdueCandidates(overdueDb, 24 * 3_600_000, now);

    // Inactive project's contract_signed_change is skipped; active project's is included
    expect(overdue.find((c) => c.dutyKey.includes("csc-inactive"))).toBeUndefined();
    expect(overdue.find((c) => c.dutyKey === "independent:contract_signed_change:csc-active:node:0")).toBeDefined();

    // P1-13: outbound_loan_backfill revision 2 after prior return gets revision+return suffix and uses updatedAt (2026-12-08), NOT stale returnedAt (2026-12-05)
    const loanCandidate = overdue.find((c) => c.dutyKey.includes("loan-rev2"));
    expect(loanCandidate).toBeDefined();
    expect(loanCandidate?.dutyKey).toBe("independent:outbound_loan_backfill:loan-rev2:node:0:rev:2:r1");
    expect(loanCandidate?.enteredAt.toISOString()).toBe("2026-12-08T00:00:00.000Z");

    // P1-13: takeover_review resubmitted 2h ago after a 5-day-old return MUST NOT trigger premature 24h overdue SMS
    expect(overdue.find((c) => c.dutyKey.includes("to-resubmitted"))).toBeUndefined();

    // P1-13: takeover_review resubmitted 3 days ago after a prior return DOES trigger with :r1 suffix and enteredAt = resubmit submittedAt (2026-12-07)
    const takeoverCandidate = overdue.find((c) => c.dutyKey.includes("to-overdue-r1"));
    expect(takeoverCandidate).toBeDefined();
    expect(takeoverCandidate?.dutyKey).toBe("independent:takeover_review:to-overdue-r1:node:0:r1");
    expect(takeoverCandidate?.enteredAt.toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("P2: companyHistoryExpenseBatch partially_activated never uses stale prior-revision confirmedAt as overdue enteredAt", async () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    const createdAt = new Date("2026-12-01T00:00:00.000Z");
    const staleConfirmedAt = new Date("2026-12-02T00:00:00.000Z");
    const activatedAt = new Date("2026-12-02T01:00:00.000Z");
    const recentVerifyAt = new Date("2026-12-10T10:00:00.000Z"); // 2h ago -> must NOT trigger 24h overdue
    const overdueVerifyAt = new Date("2026-12-08T06:00:00.000Z"); // 54h ago -> MUST trigger 24h overdue

    const overdueDb = db({
      companyHistoryExpenseBatch: [
        row({
          id: "he-recent-verify",
          batchNo: "HE-PA-1",
          status: "partially_activated",
          revision: 4,
          confirmedRevision: 2,
          confirmedByUserId: "fd-1",
          confirmedAt: staleConfirmedAt,
          activatedAt,
          createdByUserId: "staff",
          createdAt
        }),
        row({
          id: "he-no-post-verify",
          batchNo: "HE-PA-2",
          status: "partially_activated",
          revision: 3,
          confirmedRevision: 2,
          confirmedByUserId: "fd-1",
          confirmedAt: staleConfirmedAt,
          activatedAt,
          createdByUserId: "staff",
          createdAt
        }),
        row({
          id: "he-overdue-verify",
          batchNo: "HE-PA-3",
          status: "partially_activated",
          revision: 4,
          confirmedRevision: 2,
          confirmedByUserId: "fd-1",
          confirmedAt: staleConfirmedAt,
          activatedAt,
          createdByUserId: "staff",
          createdAt
        })
      ],
      auditLog: [
        {
          id: "al-he-1",
          businessType: "company_history_expense_batch",
          businessId: "he-recent-verify",
          action: "company_history_expense.verify",
          actorUserId: "staff",
          metadata: {},
          createdAt: recentVerifyAt
        },
        {
          id: "al-he-2",
          businessType: "company_history_expense_batch",
          businessId: "he-overdue-verify",
          action: "company_history_expense.verify",
          actorUserId: "staff",
          metadata: {},
          createdAt: overdueVerifyAt
        }
      ],
      user: [row({ id: "fd-1", name: "财务主管", isActive: true })],
      position: [row({ id: "pos-fd", key: "finance_director" })],
      userPosition: [{ userId: "fd-1", positionId: "pos-fd", projectId: null }],
      projectMember: []
    });

    const service = new IndependentApprovalProgressService(
      overdueDb as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );
    const overdue = await service.listActiveOverdueCandidates(overdueDb, 24 * 3_600_000, now);

    // Newly verified row (2h ago) on a 8-day-old partially_activated batch MUST NOT fire false overdue SMS
    expect(overdue.find((c) => c.dutyKey.includes("he-recent-verify"))).toBeUndefined();
    // Partially activated batch with no post-confirm verify/resubmit MUST NOT fire from stale confirmedAt
    expect(overdue.find((c) => c.dutyKey.includes("he-no-post-verify"))).toBeUndefined();
    // Row verified 54h ago DOES fire with :rev:4 and enteredAt = verify timestamp (NOT stale confirmedAt)
    const overdueCandidate = overdue.find((c) => c.dutyKey.includes("he-overdue-verify"));
    expect(overdueCandidate).toBeDefined();
    expect(overdueCandidate?.dutyKey).toBe("independent:company_history_expense_batch:he-overdue-verify:node:0:rev:4");
    expect(overdueCandidate?.enteredAt.toISOString()).toBe(overdueVerifyAt.toISOString());
  });

  it("projects unified 3-step contract_post_approval & external_contract_post_approval progress, excludes from merged list, and sweeps overdue only on node 1", async () => {
    const sealedAt = new Date("2026-12-08T00:00:00.000Z");
    const uploadedAt = new Date("2026-12-09T00:00:00.000Z");
    const now = new Date("2026-12-10T12:00:00.000Z");

    const baseData: Data = {
      project: [row({ id: "project", name: "测试项目", isActive: true })],
      contract: [
        row({ id: "c-seal", projectId: "project", code: "HT-SEAL", name: "待盖章合同", ownerUserId: "staff-1", counterparty: "乙A" }),
        row({ id: "c-upload", projectId: "project", code: "HT-UPLOAD", name: "待上传合同", ownerUserId: "staff-1", counterparty: "乙B" }),
        row({ id: "c-confirm", projectId: "project", code: "HT-CONFIRM", name: "待确认合同", ownerUserId: "staff-1", counterparty: "乙C" }),
        row({ id: "c-eff", projectId: "project", code: "HT-EFF", name: "已生效合同", ownerUserId: "staff-1", counterparty: "乙D" })
      ],
      contractVersion: [
        row({ id: "v-seal", contractId: "c-seal", status: "approved_pending_seal", numericProtocolVersion: 2, updatedAt: sealedAt }),
        row({ id: "v-upload", contractId: "c-upload", status: "seal_approved_pending_archive", numericProtocolVersion: 2, updatedAt: sealedAt }),
        row({ id: "v-confirm", contractId: "c-confirm", status: "seal_approved_pending_archive", numericProtocolVersion: 2, updatedAt: sealedAt }),
        row({ id: "v-eff", contractId: "c-eff", status: "effective", numericProtocolVersion: 2, updatedAt: uploadedAt })
      ],
      contractSealTask: [
        row({ id: "t-seal", contractVersionId: "v-seal", handlerUserId: "staff-1", status: "in_seal", updatedAt: sealedAt }),
        row({ id: "t-upload", contractVersionId: "v-upload", handlerUserId: "staff-1", status: "completed", completedByUserId: "comp-1", completedAt: sealedAt, updatedAt: sealedAt }),
        row({ id: "t-confirm", contractVersionId: "v-confirm", handlerUserId: "staff-1", status: "completed", completedByUserId: "comp-1", completedAt: sealedAt, updatedAt: sealedAt }),
        row({ id: "t-eff", contractVersionId: "v-eff", handlerUserId: "staff-1", status: "completed", completedByUserId: "comp-1", completedAt: sealedAt, updatedAt: sealedAt })
      ],
      contractV2ArchiveReview: [
        row({ id: "rev-confirm", contractVersionId: "v-confirm", status: "pending_confirm", submittedByUserId: "director-uploader", createdAt: uploadedAt, updatedAt: uploadedAt })
      ],
      contractArchiveFile: [
        row({ id: "arch-eff", contractVersionId: "v-eff", uploadedByUserId: "staff-1", confirmedByUserId: "director-1", confirmedAt: uploadedAt })
      ],
      externalContractApplication: [
        row({ id: "ext-upward-seal", projectId: "project", applicationType: "upward", status: "approved_pending_seal", applicationCode: "DS-1", contractName: "对上待盖章", applicantUserId: "staff-1", updatedAt: sealedAt }),
        row({ id: "ext-outside-upload", projectId: "project", applicationType: "outside", status: "seal_approved_pending_archive", applicationCode: "BW-1", contractName: "表外待上传", applicantUserId: "staff-1", updatedAt: sealedAt }),
        row({ id: "ext-outside-confirm", projectId: "project", applicationType: "outside", status: "pending_archive_confirm", applicationCode: "BW-2", contractName: "表外待确认", applicantUserId: "staff-1", archiveUploadedByUserId: "staff-1", archiveUploadedAt: uploadedAt, updatedAt: uploadedAt })
      ],
      user: [
        row({ id: "comp-1", name: "综合部主管", isActive: true, phone: "13800000001" }),
        row({ id: "staff-1", name: "合同员甲", isActive: true, phone: "13800000002" }),
        row({ id: "director-1", name: "合同主管甲", isActive: true, phone: "13800000003" }),
        row({ id: "director-uploader", name: "合同主管乙", isActive: true, phone: "13800000004" })
      ],
      position: [
        row({ id: "p-comp", key: "comprehensive_director" }),
        row({ id: "p-cs", key: "contract_staff" }),
        row({ id: "p-cd", key: "contract_director" })
      ],
      userPosition: [
        { userId: "comp-1", positionId: "p-comp", projectId: null },
        { userId: "staff-1", positionId: "p-cs", projectId: null },
        { userId: "director-1", positionId: "p-cd", projectId: null },
        { userId: "director-uploader", positionId: "p-cd", projectId: null }
      ],
      projectMember: [],
      auditLog: []
    };

    const client = db(baseData);
    // Filter contractSealTask / contractV2ArchiveReview / contractArchiveFile by contractVersionId in mock findMany
    const delegates = client as unknown as Record<string, { findMany: jest.Mock }>;
    for (const key of ["contractSealTask", "contractV2ArchiveReview", "contractArchiveFile"]) {
      delegates[key].findMany.mockImplementation(async (args: { where?: { contractVersionId?: string } }) =>
        (baseData[key] ?? []).filter(r => !args?.where?.contractVersionId || r.contractVersionId === args.where.contractVersionId)
      );
    }

    // 1. 表内 V2 三步串联状态
    const sSeal = await source("contract_post_approval").load(client, "v-seal");
    expect(sSeal?.currentNodeIndex).toBe(0);
    expect(sSeal?.nodes.map(n => [n.name, n.status])).toEqual([
      ["综合部确认盖章", "处理中"],
      ["上传双方签章原件", "未开始"],
      ["合同部主管归档确认", "未开始"]
    ]);

    const sUpload = await source("contract_post_approval").load(client, "v-upload");
    expect(sUpload?.currentNodeIndex).toBe(1);
    expect(sUpload?.nodes.map(n => [n.name, n.status])).toEqual([
      ["综合部确认盖章", "已通过"],
      ["上传双方签章原件", "处理中"],
      ["合同部主管归档确认", "未开始"]
    ]);

    const sConfirm = await source("contract_post_approval").load(client, "v-confirm");
    expect(sConfirm?.currentNodeIndex).toBe(2);
    expect(sConfirm?.nodes.map(n => [n.name, n.status])).toEqual([
      ["综合部确认盖章", "已通过"],
      ["上传双方签章原件", "已通过"],
      ["合同部主管归档确认", "处理中"]
    ]);
    // Non-handler director who uploaded is excluded from node 2 pending confirmers
    expect(sConfirm?.nodes[2]?.excludeUserIds).toEqual(["director-uploader"]);

    const sEff = await source("contract_post_approval").load(client, "v-eff");
    expect(sEff?.status).toBe("approved");
    expect(sEff?.currentNodeIndex).toBe(3);
    expect(sEff?.nodes.every(n => n.status === "已通过")).toBe(true);

    // 2. 表外/对上三步串联状态 + 免我方用章节点无误归属签名
    const service = new IndependentApprovalProgressService(
      client as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );
    const extOutsideDetail = await service.detail("independent:external_contract_post_approval:ext-outside-confirm", "staff-1");
    expect(extOutsideDetail.title).toBe("表外合同盖章与归档");
    expect(extOutsideDetail.nodes.map(n => [n.name, n.status])).toEqual([
      ["施工企业盖章（免我方用章）", "已通过"],
      ["上传双方签章原件", "已通过"],
      ["合同部主管归档确认", "处理中"]
    ]);
    // Exempt node 0 must NOT falsely display the uploader's signature
    expect(extOutsideDetail.nodes[0]?.signatures).toEqual([]);

    const extUpwardDetail = await service.detail("independent:external_contract_post_approval:ext-upward-seal", "staff-1");
    expect(extUpwardDetail.title).toBe("对上合同盖章与归档");
    expect(extUpwardDetail.nodes.map(n => [n.name, n.status])).toEqual([
      ["综合部确认盖章", "处理中"],
      ["上传双方签章原件", "未开始"],
      ["合同部主管归档确认", "未开始"]
    ]);

    // 3. Merged list excludes contract_post_approval & external_contract_post_approval when kind is unset
    const merged = await service.listForMerge("director-1", { allowViewer: true });
    expect(merged.items.some(i => i.businessType === "contract_post_approval" || i.businessType === "external_contract_post_approval")).toBe(false);
    // Explicit kind query returns them
    const byKind = await service.listForMerge("director-1", { kind: "contract_post_approval", businessId: "v-upload", allowViewer: true });
    expect(byKind.items).toHaveLength(1);
    expect(byKind.items[0]?.id).toBe("independent:contract_post_approval:v-upload");

    // 4. Overdue sweep emits ONLY node 1 (上传双方签章原件) for both new sources — zero duplication on node 0 or node 2
    const overdue = await service.listActiveOverdueCandidates(client, 24 * 3_600_000, now);
    const postApprovalOverdue = overdue.filter(c =>
      c.dutyKey.includes(":contract_post_approval:") || c.dutyKey.includes(":external_contract_post_approval:")
    );
    expect(postApprovalOverdue.map(c => c.dutyKey).sort()).toEqual([
      "independent:contract_post_approval:v-upload:node:1",
      "independent:external_contract_post_approval:ext-outside-upload:node:1"
    ]);
  });

  it("P1-1/P1-2/P1-3: reads V2 contractArchiveFile even with contractGovernanceVersion=1, isolates node signatures across overlapping roles, and allows uploader & downstream director reminders", async () => {
    const t0 = new Date("2026-12-28T01:00:00Z");
    const t1 = new Date("2026-12-28T02:00:00Z");
    const t2 = new Date("2026-12-28T03:00:00Z");
    const data: Data = {
      project: [row({ id: "proj-1", name: "测试项目", isActive: true })],
      contract: [
        row({ id: "c-direct", projectId: "proj-1", ownerUserId: "director-1", code: "HT-DIR", name: "主管直归合同" }),
        row({ id: "c-collab", projectId: "proj-1", ownerUserId: "owner-1", code: "HT-COL", name: "协作上传合同" })
      ],
      contractVersion: [
        // V2 with contractGovernanceVersion = 1 (matches real DB rows!)
        row({ id: "v-direct", contractId: "c-direct", numericProtocolVersion: 2, contractGovernanceVersion: 1, status: "effective", updatedAt: t2 }),
        row({ id: "v-collab-upload", contractId: "c-collab", numericProtocolVersion: 2, contractGovernanceVersion: 1, status: "seal_approved_pending_archive", updatedAt: t0 }),
        row({ id: "v-collab-confirm", contractId: "c-collab", numericProtocolVersion: 2, contractGovernanceVersion: 1, status: "seal_approved_pending_archive", updatedAt: t1 }),
        row({ id: "v-collab-done", contractId: "c-collab", numericProtocolVersion: 2, contractGovernanceVersion: 1, status: "effective", updatedAt: t2 })
      ],
      contractSealTask: [
        row({ id: "st-direct", contractVersionId: "v-direct", status: "completed", handlerUserId: "director-1", completedByUserId: "comp-dir", completedAt: t0, updatedAt: t0 }),
        row({ id: "st-up", contractVersionId: "v-collab-upload", status: "completed", handlerUserId: "owner-1", completedByUserId: "comp-dir", completedAt: t0, updatedAt: t0 }),
        row({ id: "st-cf", contractVersionId: "v-collab-confirm", status: "completed", handlerUserId: "owner-1", completedByUserId: "comp-dir", completedAt: t0, updatedAt: t0 }),
        row({ id: "st-dn", contractVersionId: "v-collab-done", status: "completed", handlerUserId: "owner-1", completedByUserId: "comp-dir", completedAt: t0, updatedAt: t0 })
      ],
      contractV2ArchiveReview: [
        // v-direct has NO review row (direct_self_confirm!)
        row({ id: "rv-cf", contractVersionId: "v-collab-confirm", status: "pending_confirm", submittedByUserId: "collab-staff", createdAt: t1, updatedAt: t1 }),
        row({ id: "rv-dn", contractVersionId: "v-collab-done", status: "confirmed", submittedByUserId: "director-uploader", createdAt: t1, reviewedByUserId: "director-1", reviewedAt: t2, updatedAt: t2 })
      ],
      contractArchiveFile: [
        row({ id: "af-direct", contractVersionId: "v-direct", status: "confirmed", uploadedByUserId: "director-1", createdAt: t1, confirmedByUserId: "director-1", confirmedAt: t2 }),
        row({ id: "af-dn", contractVersionId: "v-collab-done", status: "confirmed", uploadedByUserId: "owner-1", createdAt: t2, confirmedByUserId: "director-1", confirmedAt: t2 })
      ],
      contractFormalFile: [],
      user: [
        row({ id: "owner-1", name: "原经办", isActive: true, phone: "13800000010" }),
        row({ id: "comp-dir", name: "杨颖", isActive: true, phone: "13800000011" }),
        row({ id: "collab-staff", name: "张工", isActive: true, phone: "13800000012" }),
        row({ id: "director-1", name: "陈全航", isActive: true, phone: "13800000013" }),
        row({ id: "director-uploader", name: "副合同主管", isActive: true, phone: "13800000014" })
      ],
      position: [
        { id: "p-comp", key: "comprehensive_director" },
        { id: "p-cs", key: "contract_staff" },
        { id: "p-cd", key: "contract_director" }
      ],
      userPosition: [
        { userId: "comp-dir", positionId: "p-comp", projectId: null },
        { userId: "collab-staff", positionId: "p-cs", projectId: null },
        { userId: "director-1", positionId: "p-cd", projectId: null },
        { userId: "director-uploader", positionId: "p-cd", projectId: null }
      ],
      projectMember: [],
      auditLog: []
    };

    const client = db(data);
    const delegates = client as unknown as Record<string, { findMany: jest.Mock }>;
    for (const key of ["contractSealTask", "contractV2ArchiveReview", "contractArchiveFile", "contractFormalFile"]) {
      delegates[key].findMany.mockImplementation(async (args: { where?: { contractVersionId?: string } }) =>
        (data[key] ?? []).filter(r => !args?.where?.contractVersionId || r.contractVersionId === args.where.contractVersionId)
      );
    }

    const service = new IndependentApprovalProgressService(
      client as unknown as PrismaService,
      { available: () => true } as ApprovalSmsService
    );

    // P1-1: Direct self-confirmed V2 (with contractGovernanceVersion=1) reads contractArchiveFile
    // and populates signatures on all 3 nodes without dropping node 1 / node 2!
    const directDetail = await service.detail("independent:contract_post_approval:v-direct", "director-1");
    expect(directDetail.nodes[0]?.signatures?.map(s => s.name)).toEqual(["杨颖"]);
    expect(directDetail.nodes[1]?.signatures?.map(s => s.name)).toEqual(["陈全航"]);
    expect(directDetail.nodes[2]?.signatures?.map(s => s.name)).toEqual(["陈全航"]);

    // P1-2: Director A uploaded, Director B confirmed — node 1 must show ONLY Director A, node 2 ONLY Director B!
    const collabDoneDetail = await service.detail("independent:contract_post_approval:v-collab-done", "director-1");
    expect(collabDoneDetail.nodes[0]?.signatures?.map(s => s.name)).toEqual(["杨颖"]);
    expect(collabDoneDetail.nodes[1]?.signatures?.map(s => s.name)).toEqual(["副合同主管"]);
    expect(collabDoneDetail.nodes[2]?.signatures?.map(s => s.name)).toEqual(["陈全航"]);

    // P1-3a: Collaborator uploader (张工) can remind contract_director during pending_archive_confirm
    const confirmDetailForUploader = await service.detail("independent:contract_post_approval:v-collab-confirm", "collab-staff");
    expect(confirmDetailForUploader.canRemind).toBe(true);
    expect(confirmDetailForUploader.remindableRecipients?.map(r => r.id)).toEqual(
      expect.arrayContaining(["director-1", "director-uploader"])
    );

    // P1-3b: Downstream contract_director (陈全航) can remind contract_staff during pending_archive (excluding self!)
    const uploadDetailForDirector = await service.detail("independent:contract_post_approval:v-collab-upload", "director-1");
    expect(uploadDetailForDirector.canRemind).toBe(true);
    expect(uploadDetailForDirector.remindableRecipients?.map(r => r.id)).toContain("collab-staff");
    expect(uploadDetailForDirector.remindableRecipients?.map(r => r.id)).not.toContain("director-1");
  });
});
