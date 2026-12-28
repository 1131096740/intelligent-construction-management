import { Prisma } from "@prisma/client";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService } from "./approval-sms.service";
import { fingerprint } from "../operating-takeover/operating-takeover.utils";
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
    expect(SOURCES).toHaveLength(60);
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
      expect.objectContaining({ where: { status: "pending_archive_confirm" }, select: { id: true } })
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
    ["standard_clause", "standardClauseVersion", "standardClause", "clauseId"],
    ["settlement_template", "settlementTemplateVersion", "settlementTemplate", "settlementTemplateId"]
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

  it("projects clearing_event, affiliate_clearing_authority, and fund_movement", async () => {
    const clearing = await load("clearing_event", {
      clearingEvent: [row({ clearingCaseId: "case-1", workflowStatus: "submitted", currentVersionNo: 1, createdByUserId: "acc" })],
      clearingCase: [row({ id: "case-1", projectId: "p-1", governedSubjectKey: "TAX-01" })],
      clearingEventVersion: [row({ id: "ver-1", clearingEventId: "item", versionNo: 1, createdByUserId: "acc" })]
    });
    expect(clearing?.projectId).toBe("p-1");
    expect(clearing?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });

    const authority = await load("affiliate_clearing_authority", {
      affiliateClearingAuthorityVersion: [row({ status: "submitted", createdByUserId: "c1", submittedByUserId: "s1", protocolReferenceSnapshot: "AUTH-1" })]
    });
    expect(authority?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", excludeUserIds: ["c1", "s1"], status: "处理中" });

    const movement = await load("fund_movement", {
      fundMovement: [row({ status: "submitted", sourceProjectId: "p-src", createdByUserId: "acc", kind: "cross_project_payment" })]
    });
    expect(movement?.projectId).toBe("p-src");
    expect(movement?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], scope: "global", status: "处理中" });
  });

  it("projects 2-stage necessary_expense_reserve and project_fund_dispute with SoD exclusions", async () => {
    const reserveEntry = row({ reserveId: "res-1", status: "submitted", preparedByUserId: "prep", submittedByUserId: "sub" });
    const reserveData = {
      projectNecessaryExpenseReserveEntry: [reserveEntry],
      projectNecessaryExpenseReserve: [row({ id: "res-1", projectId: "p-1", businessCode: "NER-01" })]
    };
    const r0 = await load("necessary_expense_reserve", reserveData);
    expect(r0?.currentNodeIndex).toBe(0);
    expect(r0?.nodes[0]).toMatchObject({ roleKeys: ["project_manager"], scope: "project", excludeUserIds: ["prep"], status: "处理中" });
    reserveEntry.status = "attested";
    reserveEntry.attestedByUserId = "pm";
    reserveEntry.attestedAt = at;
    const r1 = await load("necessary_expense_reserve", reserveData);
    expect(r1?.currentNodeIndex).toBe(1);
    expect(r1?.nodes[1]).toMatchObject({ roleKeys: ["finance_director"], excludeUserIds: ["prep", "pm"], status: "处理中" });

    const disputeEntry = row({ disputeId: "disp-1", status: "attested", preparedByUserId: "prep", submittedByUserId: "sub", attestedByUserId: "pm", attestedAt: at });
    const d1 = await load("project_fund_dispute", {
      projectFundDisputeEntry: [disputeEntry],
      projectFundDispute: [row({ id: "disp-1", projectId: "p-1", businessCode: "DIS-01" })]
    });
    expect(d1?.currentNodeIndex).toBe(1);
    expect(d1?.nodes[0].status).toBe("已通过");
    expect(d1?.nodes[1]).toMatchObject({ roleKeys: ["finance_director"], excludeUserIds: ["prep", "sub", "pm"], status: "处理中" });
  });

  it("projects project_close_profit, operating_takeover_batch, and company_history_expense_batch", async () => {
    const closeSub = await load("project_close_profit", {
      projectCloseDecisionSubmission: [row({ status: "submitted", decisionKind: "final_profit", preparedByUserId: "prep", submittedByUserId: "sub", submittedAt: at })]
    });
    expect(closeSub?.nodes[0]).toMatchObject({ roleKeys: ["chairman", "general_manager"], status: "处理中" });

    const opBatch = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", createdByUserId: "creator", batchNo: "OP-B1" })]
    });
    expect(opBatch?.nodes[0]).toMatchObject({ roleKeys: ["contract_director", "finance_director"], status: "处理中" });

    const histBatch = row({ status: "under_review", batchNo: "HE-B1", revision: 2, confirmedRevision: 1, createdByUserId: "creator", activatedAt: null });
    expect((await load("company_history_expense_batch", { companyHistoryExpenseBatch: [histBatch] }))?.nodes[0]).toMatchObject({
      roleKeys: ["finance_director"], scope: "global", status: "处理中"
    });
    histBatch.confirmedRevision = 2;
    expect((await load("company_history_expense_batch", { companyHistoryExpenseBatch: [histBatch] }))?.status).toBe("approved");
  });

  it("narrows operating_takeover_batch pending roles using current rows snapshot and requiredProfessions", async () => {
    const ownerRow = {
      id: "row-1",
      batchId: "item",
      rowNo: 1,
      sceneKey: "owner_settlement",
      revision: 1,
      valuesSnapshot: { businessRef: "S-1", amountYuan: "100.00" }
    };
    const snap = fingerprint({
      rows: [{ id: ownerRow.id, revision: ownerRow.revision, values: ownerRow.valuesSnapshot }]
    });

    // After contract confirms current snapshot (even though batch revision already bumped), only finance_director remains pending.
    const afterContract = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", revision: 2, createdByUserId: "creator", batchNo: "OP-B2" })],
      operatingTakeoverRow: [ownerRow],
      operatingTakeoverConfirmation: [
        { idempotencyKey: "k-1", batchId: "item", profession: "contract", revision: 1, confirmedByUserId: "u-c", confirmedAt: at, snapshot: { fingerprint: snap, rowCount: 1 } }
      ]
    });
    expect(afterContract?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], status: "处理中" });
    expect(afterContract?.targetPath).toBe("/历史经营接管?projectId=project&batchId=item");

    // After row edit invalidating snapshot, both roles become pending again.
    const afterEdit = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", revision: 3, createdByUserId: "creator", batchNo: "OP-B2" })],
      operatingTakeoverRow: [{ ...ownerRow, revision: 2 }],
      operatingTakeoverConfirmation: [
        { idempotencyKey: "k-1", batchId: "item", profession: "contract", revision: 1, confirmedByUserId: "u-c", confirmedAt: at, snapshot: { fingerprint: snap, rowCount: 1 } }
      ]
    });
    expect(afterEdit?.nodes[0]).toMatchObject({ roleKeys: ["contract_director", "finance_director"], status: "处理中" });

    // Finance-only scene only targets finance_director.
    const financeOnly = await load("operating_takeover_batch", {
      operatingTakeoverBatch: [row({ status: "under_review", revision: 1, createdByUserId: "creator", batchNo: "OP-B3" })],
      operatingTakeoverRow: [{ ...ownerRow, sceneKey: "historical_expense" }],
      operatingTakeoverConfirmation: []
    });
    expect(financeOnly?.nodes[0]).toMatchObject({ roleKeys: ["finance_director"], status: "处理中" });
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

    // 5. ProjectCloseDecisionSubmission: withdrawn/confirmed/submitted read from explicit columns (zero AuditLog reads)
    const withdrawnClose = await assertZeroAuditReads("project_close_profit", {
      projectCloseDecisionSubmission: [
        row({
          status: "withdrawn",
          decisionKind: "final_profit",
          preparedByUserId: "prep",
          submittedByUserId: "sub",
          submittedAt: at,
          withdrawnByUserId: "sub",
          withdrawnAt,
          withdrawReason: "成本口径调整"
        })
      ]
    });
    expect(withdrawnClose?.status).toBe("cancelled");
    expect(withdrawnClose?.history).toEqual([
      { actorUserId: "sub", action: "发起人撤回", createdAt: withdrawnAt, comment: "成本口径调整" }
    ]);
    expect(withdrawnClose?.updatedAt).toEqual(withdrawnAt);

    const confirmedClose = await assertZeroAuditReads("project_close_profit", {
      projectCloseDecisionSubmission: [
        row({
          status: "confirmed",
          decisionKind: "distribution",
          preparedByUserId: "prep",
          submittedByUserId: "sub",
          submittedAt: at
        })
      ],
      projectCloseDistribution: [
        { submissionId: "item", confirmedByUserId: "chair", confirmedAt: withdrawnAt }
      ]
    });
    expect(confirmedClose?.status).toBe("approved");
    expect(confirmedClose?.businessCode).toBe("盈亏分配确认");
    expect(confirmedClose?.history).toEqual([
      { actorUserId: "chair", action: "确认盈亏分配", createdAt: withdrawnAt, comment: null }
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

    // 3. 4 retired sources return [] from listActiveIds with 0 DB queries while layout_template remains active
    for (const [retiredKind, modelName] of [
      ["fund_movement", "fundMovement"],
      ["contract_template", "contractBusinessTemplateVersion"],
      ["standard_clause", "standardClauseVersion"],
      ["settlement_template", "settlementTemplateVersion"]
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
});
