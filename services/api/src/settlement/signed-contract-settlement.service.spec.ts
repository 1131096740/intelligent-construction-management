import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuthService } from "../auth/auth.service";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import type { PrismaService } from "../database/prisma.service";
import { SignedContractSettlementService } from "./signed-contract-settlement.service";

const base = {
  id: "settlement",
  projectId: "project",
  contractId: "contract",
  contractKind: "downstream",
  ownerUserId: "staff",
  number: "原纸质编号",
  amountYuan: new Prisma.Decimal("-8"),
  state: "pending_review",
  revision: 2,
  attachments: [{ fileId: "file", sha256: "a".repeat(64), file: { originalName: "原件.pdf", storageStatus: "active", contentSha256: "a".repeat(64) } }]
};

function fixture() {
  const tx = {
    project: { findFirst: jest.fn().mockResolvedValue({ id: "project" }) },
    contract: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({ id: "contract", contractTypeKey: "equipment_rental", name: "设备合同", counterparty: "设备公司" }) },
    contractPartySnapshot: { findFirst: jest.fn().mockResolvedValue({ businessPartyVersionId: "supplier-v1" }) },
    contractVersion: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({ id: "contract-v2", versionNo: 2, signingSubjectType: "our_company", companyEntityVersionId: "payer-v1", companyEntityIdSnapshot: "our-company", companyEntityNameSnapshot: "施工公司" }) },
    projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({
      id: "outside-original", externalContractReference: "表外合同", documentVersion: 3, contractType: "equipment_rental",
      affiliateBusinessPartyVersionId: "affiliate-v1", counterpartyVersionId: "supplier-v2"
    }) },
    projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({
      id: "upward-original", contractName: "对上合同", documentVersion: 2,
      affiliateBusinessPartyVersionId: "affiliate-v1", companyEntityVersionId: "participating-company-v1"
    }) },
    projectAffiliateSettlementFact: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
    contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
    settlement: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 1000n } }),
      findMany: jest.fn().mockResolvedValue([])
    },
    fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file", contentSha256: "a".repeat(64), mimeType: "application/pdf" }]) },
    signedContractSettlementAttachment: { findFirst: jest.fn().mockResolvedValue(null), createMany: jest.fn() },
    signedContractSettlement: {
      create: jest.fn().mockResolvedValue({ id: "settlement" }),
      findFirst: jest.fn().mockResolvedValue(base),
      findMany: jest.fn().mockResolvedValue([{ ...base, reviewedAt: new Date("2026-11-22"), confirmationNo: 1n }]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountYuan: null }, _max: { confirmationNo: null } }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    $queryRaw: jest.fn().mockResolvedValue([])
  };
  const user = { findUnique: jest.fn() };
  const auth = { confirmPassword: jest.fn() };
  const prisma = { user, $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) };
  const visibility = { effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["project", ["contract_director"]]])) };
  const svc = new SignedContractSettlementService(prisma as unknown as PrismaService, visibility as unknown as ProjectVisibilityService, auth as unknown as AuthService);
  return { svc, tx, visibility, user, auth, prisma };
}

describe("已签结算复核业务", () => {
  it("沿用原合同选择接口读取受限岗位的三类项目合同", async () => {
    const { svc, tx } = fixture();
    const priorKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = "a".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      const result = [
        { id: "downstream", kind: "downstream", relationship: "inside", label: "表内合同" },
        { id: "outside", kind: "outside_fact", relationship: "outside", label: "表外合同" },
        { id: "upward", kind: "upward", relationship: "upward", label: "对上合同" }
      ];
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ result }]);
      await expect(svc.contracts("project", "staff")).resolves.toEqual(result);
      expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_signed_settlement_contract_read_v1")]),
        "project", "staff", "picker", null, null, binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
    } finally {
      if (priorKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = priorKey;
    }
  });

  it("合同概览由定向投影合并正式累计和历史起点", async () => {
    const { svc, tx } = fixture();
    const priorKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = "a".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ projection: { confirmedYuan: "70.0001", canReadSignedAttachments: true, rows: [] } }])
        .mockResolvedValueOnce([binding]).mockResolvedValueOnce([{result:{contractVersionId:"contract-v2",originalFileId:null,relationship:"inside",name:"设备合同"}}]);
      const result = await svc.overview("project", "director", "downstream", "contract");
      expect(result.confirmedYuan).toBe("70.0001");
      expect(result.retentionWithheldYuan).toBe("0.0000");
      expect(result.payableYuan).toBe("70.0001");
      expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_signed_settlement_confirmed_projection_v1")]),
        "project", "director", "downstream", "contract", "overview", binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
      expect(tx.signedContractSettlement.aggregate).not.toHaveBeenCalled();
      expect(tx.settlement.aggregate).not.toHaveBeenCalled();
    } finally {
      if (priorKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = priorKey;
    }
  });

  it("使用定向复核入口，不直接修改结算表", async () => {
    const { svc, tx } = fixture();
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      const reviewed = { id: "settlement", state: "confirmed", confirmationNo: "1" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed }]);
      await expect(svc.review("project", "settlement", "director", 2, "confirm")).resolves.toEqual(reviewed);
      expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_review_signed_settlement_draft_v1")]),
        "project", "settlement", "director", 2, "confirm", null, false, binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
      expect(tx.signedContractSettlement.updateMany).not.toHaveBeenCalled();
      } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("主管确认下游可结算合同后，在同一事务追加已签结算经营来源", async () => {
    const { tx, visibility, auth, prisma } = fixture();
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue({ created: true }) };
    const service = new SignedContractSettlementService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      auth as unknown as AuthService,
      operatingSources
    );
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      const reviewed = {
        id: "settlement",
        state: "confirmed",
        confirmationNo: "1",
        contractKind: "downstream",
        confirmedContractSource: { contractTypeKey: "labor_subcontract" }
      };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed }]);
      await expect(service.review("project", "settlement", "director", 2, "confirm")).resolves.toEqual(reviewed);
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
        tx,
        {
          projectId: "project",
          sourceType: "signed_contract_settlement",
          sourceBusinessId: "settlement"
        },
        "director"
      );
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("returns a retryable conflict when PostgreSQL aborts a concurrent signed review", async () => {
    const { tx, visibility, auth, prisma } = fixture();
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn() };
    const service = new SignedContractSettlementService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      auth as unknown as AuthService,
      operatingSources
    );
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      const deadlock = new Prisma.PrismaClientKnownRequestError("transaction rolled back", {
        code: "P2010", clientVersion: "test", meta: { code: "40P01" }
      });
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockRejectedValueOnce(deadlock);
      await expect(service.review("project", "settlement", "director", 2, "confirm")).rejects.toBeInstanceOf(ConflictException);
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("驳回不追加；表外与对上确认后追加经营来源；无成本分类的下游合同不追加", async () => {
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn() };
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      const returned = fixture();
      const returnedService = new SignedContractSettlementService(
        returned.prisma as unknown as PrismaService,
        returned.visibility as unknown as ProjectVisibilityService,
        returned.auth as unknown as AuthService,
        operatingSources
      );
      returned.tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "settlement", state: "returned", confirmationNo: null, contractKind: "downstream"
      } }]);
      await returnedService.review("project", "settlement", "director", 2, "return", "原因");
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();

      const outside = fixture();
      const outsideService = new SignedContractSettlementService(
        outside.prisma as unknown as PrismaService,
        outside.visibility as unknown as ProjectVisibilityService,
        outside.auth as unknown as AuthService,
        operatingSources
      );
      outside.tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "settlement", state: "confirmed", confirmationNo: "1", contractKind: "outside_fact",
        confirmedContractSource: { contractTypeKey: "labor_subcontract" }
      } }]);
      await outsideService.review("project", "settlement", "director", 2, "confirm");
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
        outside.tx,
        { projectId: "project", sourceType: "signed_contract_settlement", sourceBusinessId: "settlement" },
        "director"
      );

      const upward = fixture();
      const upwardService = new SignedContractSettlementService(
        upward.prisma as unknown as PrismaService,
        upward.visibility as unknown as ProjectVisibilityService,
        upward.auth as unknown as AuthService,
        operatingSources
      );
      upward.tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "upward-settlement", state: "confirmed", confirmationNo: "1", contractKind: "upward",
        confirmedContractSource: { relationship: "upward" }
      } }]);
      await upwardService.review("project", "upward-settlement", "director", 2, "confirm");
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
        upward.tx,
        { projectId: "project", sourceType: "signed_contract_settlement", sourceBusinessId: "upward-settlement" },
        "director"
      );

      const unsupported = fixture();
      const unsupportedService = new SignedContractSettlementService(
        unsupported.prisma as unknown as PrismaService,
        unsupported.visibility as unknown as ProjectVisibilityService,
        unsupported.auth as unknown as AuthService,
        operatingSources
      );
      unsupported.tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "settlement", state: "confirmed", confirmationNo: "1", contractKind: "downstream",
        confirmedContractSource: { contractTypeKey: "general_direct_payment" }
      } }]);
      await unsupportedService.review("project", "settlement", "director", 2, "confirm");
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(2);

      const otherContract = fixture();
      const otherService = new SignedContractSettlementService(
        otherContract.prisma as unknown as PrismaService,
        otherContract.visibility as unknown as ProjectVisibilityService,
        otherContract.auth as unknown as AuthService,
        operatingSources
      );
      otherContract.tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "other-settlement", state: "confirmed", confirmationNo: "1", contractKind: "downstream",
        confirmedContractSource: { contractTypeKey: "other" }
      } }]);
      await otherService.review("project", "other-settlement", "director", 2, "confirm");
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(3);
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("同合同版本同结算期次已有旧结算时，拒绝确认并回滚整笔事务", async () => {
    const { tx, visibility, auth, prisma } = fixture();
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn() };
    const service = new SignedContractSettlementService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      auth as unknown as AuthService,
      operatingSources
    );
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "settlement-dup", state: "confirmed", confirmationNo: "1", contractKind: "downstream",
        contractId: "contract", number: "第 1 期",
        confirmedContractSource: { sourceRecordId: "contract-v1", contractTypeKey: "labor_subcontract" }
      } }]);
      tx.settlement.findMany.mockResolvedValue([
        { contractVersionId: "contract-v1", code: "JS-001", periodLabel: "第1期" }
      ]);
      await expect(
        service.review("project", "settlement-dup", "director", 2, "confirm")
      ).rejects.toBeInstanceOf(ConflictException);
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("同合同不同结算期次仍可确认并追加经营来源", async () => {
    const { tx, visibility, auth, prisma } = fixture();
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue({ created: true }) };
    const service = new SignedContractSettlementService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      auth as unknown as AuthService,
      operatingSources
    );
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: {
        id: "settlement-new", state: "confirmed", confirmationNo: "2", contractKind: "downstream",
        contractId: "contract", number: "第2期",
        confirmedContractSource: { sourceRecordId: "contract-v1", contractTypeKey: "labor_subcontract" }
      } }]);
      tx.settlement.findMany.mockResolvedValue([
        { contractVersionId: "contract-v1", code: "JS-001", periodLabel: "第1期" }
      ]);
      await service.review("project", "settlement-new", "director", 2, "confirm");
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("事务外验证自审密码，只把验证结果与见证传给数据库", async () => {
    const { svc, tx, auth, user } = fixture();
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      user.findUnique.mockResolvedValue({ isActive: true, passwordHash: "credential-fingerprint" });
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ reviewed: { state: "returned" } }]);
      await expect(svc.review("project", "settlement", "director", 2, "return", "  原因  ", "本人密码")).resolves.toEqual({ state: "returned" });
      expect(auth.confirmPassword).toHaveBeenCalledWith("director", "本人密码", expect.any(Object));
      expect(auth.confirmPassword.mock.invocationCallOrder[0]).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[0]);
      expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_review_signed_settlement_draft_v1")]),
        "project", "settlement", "director", 2, "return", "原因", true, binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });
});

describe("已签结算付款依据附件", () => {
  it("retains the historical upstream opening without loading a current affiliate contract alias", async () => {
    const { svc, tx } = fixture();
    const key = "SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY";
    const priorKey = process.env[key];
    process.env[key] = "a".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ projection: {
        confirmedYuan: "70.0000", canReadSignedAttachments: true,
        rows: [{ id: "signed", number: "接管后结算", amountYuan: "10.0000", confirmedAt: "2026-11-25T00:00:00.000Z", confirmationNo: "1", attachmentFileIds: [] }]
      } }]).mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ result: {
        contractVersionId: "historical-version", historicalTakeoverId: "takeover", originalFileId: null, relationship: "upward"
      } }]);

      await expect(svc.paymentBasis("project", "staff", "upward", "historical-contract")).resolves.toMatchObject({
        confirmedYuan: "70.0000", latestConfirmed: { id: "signed", amountYuan: "10.0000" },
        confirmedHistory: [], downstreamCapacity: null
      });
      expect(tx.projectAffiliateSettlementFact.findMany).not.toHaveBeenCalled();
      expect(tx.settlement.findMany).not.toHaveBeenCalled();
    } finally {
      if (priorKey === undefined) delete process.env[key];
      else process.env[key] = priorKey;
    }
  });

  it.each([
    ["project_manager", false, []],
    ["comprehensive_director", false, []],
    ["comprehensive_staff", false, []],
    ["contract_staff", true, ["file"]]
  ])("按项目岗位 %s 的定向投影返回付款依据", async (role, canRead, fileIds) => {
    const { svc, tx } = fixture();
    const priorKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = "a".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ projection: {
        confirmedYuan: "2.0000", canReadSignedAttachments: canRead,
        rows: [{ id: "signed", number: "original", amountYuan: "-8.0000", confirmedAt: "2026-11-22T00:00:00.000Z", confirmationNo: "1", attachmentFileIds: ["file"] }]
      } }]).mockResolvedValueOnce([binding]).mockResolvedValueOnce([{result:{contractVersionId:null,originalFileId:"contract-evidence",relationship:"upward"}}]);
      tx.projectAffiliateSettlementFact.findMany.mockResolvedValueOnce([{
        id: "legacy", periodLabel: "原结算", amountCents: 1000n, effectDirection: "increase",
        confirmedAt: new Date("2026-11-21T00:00:00.000Z"), evidenceFileId: "legacy-evidence"
      }]);
      const result = await svc.paymentBasis("project", role, "upward", "contract");

      expect(result.canReadSignedAttachments).toBe(canRead);
      expect(result.latestConfirmed).toMatchObject({ amountYuan: "-8.0000", attachmentFileIds: fileIds });
      expect(result.confirmedHistory[0]).toMatchObject({ attachmentFileIds: canRead ? ["legacy-evidence"] : [] });
      expect(result.contractAttachmentIds).toEqual(canRead ? ["contract-evidence"] : []);
      expect(tx.signedContractSettlement.findMany).not.toHaveBeenCalled();
    } finally {
      if (priorKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = priorKey;
    }
  });
});

describe("受限岗位保存已签结算草稿", () => {
  const keySetting = "SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY";
  const binding = { database: "isolated", role: "isolated_attachment_runtime", xid: "88", backend: "5", expires: "1795370000" };
  const input = { contractKind: "downstream" as const, contractId: "contract", number: "原纸质编号", amountYuan: "1.0001", fileIds: ["file"] };
  let oldKey: string | undefined;

  beforeEach(() => {
    oldKey = process.env[keySetting];
    process.env[keySetting] = "b".repeat(64);
  });
  afterEach(() => {
    if (oldKey === undefined) delete process.env[keySetting];
    else process.env[keySetting] = oldKey;
  });

  it("只使用绑定经办人、项目、草稿版本和附件的同事务入口", async () => {
    const { svc, tx, visibility } = fixture();
    const draft = { id: "settlement", contractKind: "downstream", contractId: "contract", state: "draft", amountYuan: "1.0001" };
    tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ draft }]);
    await expect(svc.save("project", "staff", input, "settlement", 2)).resolves.toEqual(draft);
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_save_signed_settlement_draft_v2")]),
      "project", "staff", "settlement", 2, "downstream", "contract", input.number, "1.0001", '["file"]',
      binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/),
      JSON.stringify({
        settlementCategory: null,
        grossAmountYuan: null,
        deductionAmountYuan: "0.0000",
        retentionWithheldYuan: "0.0000",
        accountingNote: null
      }));
    expect(tx.signedContractSettlement.create).not.toHaveBeenCalled();
    expect(tx.signedContractSettlement.updateMany).not.toHaveBeenCalled();
    expect(tx.fileObject.findMany).not.toHaveBeenCalled();
    expect(visibility.effectiveRoleKeysByProjectInTransaction).not.toHaveBeenCalled();
  });

  it("正式落库结算分类、扣前金额、扣款、质保金扣留与核算备注，并拦截非法组合", async () => {
    const { svc, tx } = fixture();
    const draft = {
      id: "s-ret",
      contractKind: "downstream",
      contractId: "contract",
      state: "draft",
      amountYuan: "9500.0000",
      settlementCategory: "final",
      grossAmountYuan: "10000.0000",
      deductionAmountYuan: "500.0000",
      retentionWithheldYuan: "475.0000",
      retentionReleasedYuan: "0.0000",
      payableAmountYuan: "9025.0000",
      accountingNote: "完工扣款与5%质保金"
    };
    tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ draft }]);
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-RET-01",
        amountYuan: "9500",
        fileIds: ["file"],
        settlementCategory: "final",
        grossAmountYuan: "10000",
        deductionAmountYuan: "500",
        retentionWithheldYuan: "475",
        accountingNote: "  完工扣款与5%质保金  "
      })
    ).resolves.toEqual(draft);
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([expect.stringContaining("jg_save_signed_settlement_draft_v2")]),
      "project",
      "staff",
      null,
      null,
      "downstream",
      "contract",
      "JS-RET-01",
      "9500.0000",
      '["file"]',
      binding.expires,
      expect.stringMatching(/^[a-f0-9]{64}$/),
      JSON.stringify({
        settlementCategory: "final",
        grossAmountYuan: "10000.0000",
        deductionAmountYuan: "500.0000",
        retentionWithheldYuan: "475.0000",
        accountingNote: "完工扣款与5%质保金"
      })
    );

    // gross - deduction !== amount -> 400
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-BAD-1",
        amountYuan: "9400",
        grossAmountYuan: "10000",
        deductionAmountYuan: "500"
      })
    ).rejects.toThrow("扣前金额减去扣款金额必须等于本期审定净额");

    // 负向结算禁填扣款/质保金
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-BAD-2",
        amountYuan: "-100",
        retentionWithheldYuan: "10"
      })
    ).rejects.toThrow("负向冲减结算不能填写扣前金额、扣款或质保金扣留");

    // 质保金 > 本期审定净额 -> 400
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-BAD-3",
        amountYuan: "100",
        retentionWithheldYuan: "100.01"
      })
    ).rejects.toThrow("质保金扣留金额不能大于本期审定金额");

    // 对上合同禁填质保金
    await expect(
      svc.save("project", "staff", {
        contractKind: "upward",
        contractId: "upward-contract",
        number: "JS-BAD-4",
        amountYuan: "100",
        retentionWithheldYuan: "5"
      })
    ).rejects.toThrow("对上合同结算不能扣留质保金");

    // 负数扣款/质保金 -> 400
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-BAD-5",
        amountYuan: "100",
        deductionAmountYuan: "-5"
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("提交只调用绑定原草稿与修订号的定向入口，并返回正式累计和本单预计累计", async () => {
    const { svc, tx } = fixture();
    const submitted = { id: "settlement", revision: 3, state: "pending_review", confirmedYuan: "10.0000", expectedYuan: "2.0000" };
    tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ submitted }]);
    await expect(svc.submit("project", "settlement", "staff", 2)).resolves.toEqual(submitted);
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_submit_signed_settlement_draft_v1")]),
      "project", "settlement", "staff", 2, binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
    expect(tx.signedContractSettlement.updateMany).not.toHaveBeenCalled();
  });

  it("签发配置缺失时拒绝保存，并拒绝重复附件", async () => {
    const { svc, tx } = fixture();
    delete process.env[keySetting];
    await expect(svc.save("project", "staff", input)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(svc.save("project", "staff", { ...input, fileIds: ["file", "file"] })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("已签结算附件专用元数据读取", () => {
  const key = "a".repeat(64);
  const binding = { database: "isolated", role: "isolated_attachment_runtime", xid: "88", backend: "5", expires: "1795370000" };
  let previousKey: string | undefined;
  beforeEach(() => {
    previousKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = key;
  });
  afterEach(() => {
    if (previousKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = previousKey;
  });

  it("在同事务使用经办人及项目、结算和原件组合签发附件读取见证", async () => {
    const { svc, tx } = fixture();
    const metadata = { fileId: "file", originalName: "原件.pdf", mimeType: "application/pdf" };
    tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([metadata]);
    expect(await svc.attachmentMetadata("project", "settlement", "file", "staff")).toEqual(metadata);
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_read_signed_settlement_attachment_metadata_v1")]),
      "project", "settlement", "file", "staff", binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
  });

  it("普通角色没有匹配附件，以及应用见证未配置时拒绝读取", async () => {
    const { svc, tx } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([]);
    await expect(svc.attachmentMetadata("project", "settlement", "file", "other")).rejects.toBeInstanceOf(ForbiddenException);
    delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    await expect(svc.attachmentMetadata("project", "settlement", "file", "staff")).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });
});

describe("受限岗位读取原结算工作台列表", () => {
  it("按项目和经办人签发只读见证，并沿用原列表响应", async () => {
    const { svc, tx, visibility } = fixture();
    const previousKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = "a".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      const rows = [{ id: "visible-draft", state: "draft", canUpdate: true, canReview: false }];
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ rows }]);
      await expect(svc.list("project", "staff")).resolves.toEqual([{ ...rows[0], canReadAttachments: true }]);
      expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.arrayContaining([expect.stringContaining("jg_list_signed_settlements_v1")]),
        "project", "staff", binding.expires, expect.stringMatching(/^[a-f0-9]{64}$/));
      expect(tx.signedContractSettlement.findMany).not.toHaveBeenCalled();
      expect(visibility.effectiveRoleKeysByProjectInTransaction).toHaveBeenCalledWith(tx, "staff", ["project"]);
    } finally {
      if (previousKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = previousKey;
    }
  });
});

describe("历史接管对上合同应用层防御（#682 方案 A 不得误判为表内下游合同）", () => {
  it("contracts() 过滤掉被误返回为 downstream 的历史接管对上合同，同时保留正常下游与对上合同", async () => {
    const { svc, tx } = fixture();
    const previousKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = "a".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "91", backend: "6", expires: "1795370000" };
      tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{
        result: [
          { kind: "downstream", id: "c-simple-upward", label: "对上历史合同", relationship: "inside" },
          { kind: "downstream", id: "c-normal-down", label: "正常下游合同", relationship: "inside" },
          { kind: "upward", id: "c-simple-upward-fixed", label: "已正确识别对上合同", relationship: "upward" }
        ]
      }]);
      (tx as Record<string, unknown>).contractVersion = {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-simple-upward",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              simpleTakeover: { entry: "simple_takeover" }
            }
          },
          {
            contractId: "c-normal-down",
            draftData: {
              historicalTakeover: true,
              relationship: "inside",
              simpleTakeover: { entry: "simple_takeover" }
            }
          }
        ])
      };
      await expect(svc.contracts("project", "staff")).resolves.toEqual([
        { kind: "downstream", id: "c-normal-down", label: "正常下游合同", relationship: "inside" },
        { kind: "upward", id: "c-simple-upward-fixed", label: "已正确识别对上合同", relationship: "upward" }
      ]);
    } finally {
      if (previousKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = previousKey;
    }
  });

  it("save() 拒绝将历史接管对上合同按 downstream 登记草稿", async () => {
    const { svc, tx } = fixture();
    const previousDraftKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      (tx as Record<string, unknown>).contractVersion = {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-simple-upward",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              simpleTakeover: { entry: "simple_takeover" }
            }
          }
        ])
      };
      await expect(
        svc.save("project", "staff", {
          contractKind: "downstream",
          contractId: "c-simple-upward",
          number: "JS-1",
          amountYuan: "100.00"
        })
      ).rejects.toThrow("历史接管对上合同");
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    } finally {
      if (previousDraftKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = previousDraftKey;
    }
  });

  it("v2 补充版本未复制 upward 标记时仍识别 superseded 原始版本并阻断按 downstream 登记", async () => {
    const { svc, tx } = fixture();
    const previousDraftKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const findMany = jest.fn().mockResolvedValue([
        { contractId: "c-upward-v2", draftData: {} },
        {
          contractId: "c-upward-v2",
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            simpleTakeover: { entry: "simple_takeover" }
          }
        }
      ]);
      (tx as Record<string, unknown>).contractVersion = { findMany };
      await expect(
        svc.save("project", "staff", {
          contractKind: "downstream",
          contractId: "c-upward-v2",
          number: "JS-V2",
          amountYuan: "100.00"
        })
      ).rejects.toThrow("历史接管对上合同");
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: ["effective", "superseded"] }
          })
        })
      );
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    } finally {
      if (previousDraftKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = previousDraftKey;
    }
  });

  it("提交已签结算待复核时向在职合同部主管入队 settlement 待办短信并在事务提交后派发", async () => {
    const { tx, visibility, auth, prisma } = fixture();
    const notifications = {
      queueDuty: jest.fn().mockResolvedValue(true),
      queueRejection: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const service = new SignedContractSettlementService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      auth as unknown as AuthService,
      undefined,
      notifications as never
    );
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw
        .mockResolvedValueOnce([binding])
        .mockResolvedValueOnce([{ submitted: { id: "settlement", state: "pending_review", revision: 2 } }])
        .mockResolvedValueOnce([
          { projectId: "project", userId: "dir-project", roleKey: "contract_director", userIsActive: true },
          { projectId: "project", userId: "dir-inactive", roleKey: "contract_director", userIsActive: false }
        ])
        .mockResolvedValueOnce([
          { projectId: "project", userId: "dir-global", roleKey: "contract_director", userIsActive: true }
        ]);

      await expect(service.submit("project", "settlement", "staff", 2)).resolves.toMatchObject({
        id: "settlement",
        state: "pending_review"
      });
      expect(notifications.queueDuty).toHaveBeenCalledWith(tx, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: "settlement",
        recipientUserIds: ["dir-project", "dir-global"],
        actorUserId: "staff",
        eventKey: "submit:2"
      });
      expect(notifications.afterCommit).toHaveBeenCalledTimes(1);
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });

  it("驳回已签结算时向原制单人入队 settlement 退回短信并派发，确认通过时不触发退回短信", async () => {
    const { tx, visibility, auth, prisma } = fixture();
    (tx.signedContractSettlement as Record<string, unknown>).findUnique = jest
      .fn()
      .mockResolvedValue({ ownerUserId: "staff" });
    const notifications = {
      queueDuty: jest.fn().mockResolvedValue(true),
      queueRejection: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const service = new SignedContractSettlementService(
      prisma as unknown as PrismaService,
      visibility as unknown as ProjectVisibilityService,
      auth as unknown as AuthService,
      undefined,
      notifications as never
    );
    const oldKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
      tx.$queryRaw
        .mockResolvedValueOnce([binding])
        .mockResolvedValueOnce([{ reviewed: { id: "settlement", state: "returned" } }]);

      await service.review("project", "settlement", "director", 2, "return", "金额不符");
      expect(notifications.queueRejection).toHaveBeenCalledWith(tx, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: "settlement",
        recipientUserId: "staff",
        actorUserId: "director",
        eventKey: "return:2"
      });
      expect(notifications.afterCommit).toHaveBeenCalledTimes(1);

      notifications.queueRejection.mockClear();
      notifications.afterCommit.mockClear();
      tx.$queryRaw
        .mockResolvedValueOnce([binding])
        .mockResolvedValueOnce([{ reviewed: { id: "settlement", state: "confirmed" } }]);

      await service.review("project", "settlement", "director", 2, "confirm");
      expect(notifications.queueRejection).not.toHaveBeenCalled();
      expect(notifications.afterCommit).not.toHaveBeenCalled();
    } finally {
      if (oldKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = oldKey;
    }
  });
});

describe("已签结算金额边界与草稿删除/待复核撤回", () => {
  const keySetting = "SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY";
  let oldKey: string | undefined;

  beforeEach(() => {
    oldKey = process.env[keySetting];
    process.env[keySetting] = "b".repeat(64);
  });
  afterEach(() => {
    if (oldKey === undefined) delete process.env[keySetting];
    else process.env[keySetting] = oldKey;
  });

  it.each(["0", "0.0000", "0.0049", "-0.0049", "0.0099"])("保存草稿拒绝无效或不足1分的金额 %s", async (amountYuan) => {
    const { svc, tx } = fixture();
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-ZERO",
        amountYuan
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("保存草稿仍允许合法负数冲减金额（如 -8 / -1.0001）", async () => {
    const { svc, tx } = fixture();
    const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
    tx.$queryRaw.mockResolvedValueOnce([binding]).mockResolvedValueOnce([{ draft: { id: "s1", amountYuan: "-8.0000" } }]);
    await expect(
      svc.save("project", "staff", {
        contractKind: "downstream",
        contractId: "contract",
        number: "JS-DEDUCT",
        amountYuan: "-8"
      })
    ).resolves.toMatchObject({ id: "s1" });
  });

  it("提交待复核在事务内拦截 0 与 0.0049 草稿金额，且复核 SQL 返回值防并发 TOCTOU 绕过", async () => {
    const { svc, tx } = fixture();
    tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
      ...base,
      state: "draft",
      revision: 1,
      ownerUserId: "staff",
      amountYuan: new Prisma.Decimal("0.0049")
    });
    await expect(svc.submit("project", "settlement", "staff", 1)).rejects.toThrow("不能小于 0.01 元");
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
      ...base,
      state: "draft",
      revision: 1,
      ownerUserId: "staff",
      amountYuan: new Prisma.Decimal("0")
    });
    await expect(svc.submit("project", "settlement", "staff", 1)).rejects.toThrow("不能为 0");
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    // 模拟预检通过但并发修改后，SQL 函数 FOR UPDATE 锁下返回 0.0049 -> 抛 400 回滚整笔事务
    const binding = { database: "isolated", role: "runtime", xid: "88", backend: "5", expires: "1795370000" };
    tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
      ...base,
      state: "draft",
      revision: 1,
      ownerUserId: "staff",
      amountYuan: new Prisma.Decimal("100.0000")
    });
    tx.$queryRaw
      .mockResolvedValueOnce([binding])
      .mockResolvedValueOnce([{ submitted: { id: "settlement", state: "pending_review", revision: 2, amountYuan: "0.0049" } }]);
    await expect(svc.submit("project", "settlement", "staff", 1)).rejects.toThrow("不能小于 0.01 元");
  });

  it("原制单人可删除草稿并清理附件与写审计，非本人/待复核/已确认/旧版本均拦截", async () => {
    const { svc, tx } = fixture();
    const auditCreate = jest.fn().mockResolvedValue({ id: "audit-1" });
    const attachmentDeleteMany = jest.fn().mockResolvedValue({ count: 1 });
    Object.assign(tx, {
      auditLog: { create: auditCreate },
      signedContractSettlementAttachment: {
        deleteMany: attachmentDeleteMany
      },
      signedContractSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "s-draft",
          projectId: "project",
          contractKind: "downstream",
          contractId: "contract",
          ownerUserId: "staff",
          number: "JS-DRAFT",
          amountYuan: new Prisma.Decimal("100.0000"),
          state: "draft",
          revision: 2
        }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });

    await expect(svc.deleteDraft("project", "s-draft", "other", 2)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.deleteDraft("project", "s-draft", "staff", 1)).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.deleteDraft("project", "s-draft", "staff", 2)).resolves.toEqual({
      id: "s-draft",
      deleted: true,
      state: "draft"
    });
    expect(attachmentDeleteMany).toHaveBeenCalledWith({ where: { settlementId: "s-draft" } });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(attachmentDeleteMany.mock.invocationCallOrder[0]);
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorUserId: "staff",
        action: "settlement.signed_draft_deleted",
        businessType: "settlement",
        businessId: "s-draft"
      })
    }));

    tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
      id: "s-confirmed",
      projectId: "project",
      contractKind: "downstream",
      contractId: "contract",
      ownerUserId: "staff",
      number: "JS-OK",
      amountYuan: new Prisma.Decimal("100.0000"),
      state: "confirmed",
      revision: 3
    });
    await expect(svc.deleteDraft("project", "s-confirmed", "staff", 3)).rejects.toBeInstanceOf(ConflictException);
  });

  it("原制单人可撤回待复核结算至草稿并递增版本号写审计，返回完整附件与读取权限，非本人/非待复核均拦截", async () => {
    const { svc, tx } = fixture();
    const auditCreate = jest.fn().mockResolvedValue({ id: "audit-2" });
    const createdAt = new Date("2026-12-20T01:00:00.000Z");
    Object.assign(tx, {
      auditLog: { create: auditCreate },
      signedContractSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "s-pending",
          projectId: "project",
          contractKind: "downstream",
          contractId: "contract",
          ownerUserId: "staff",
          number: "JS-PEND",
          amountYuan: new Prisma.Decimal("200.0000"),
          state: "pending_review",
          revision: 3,
          confirmationNo: null,
          createdAt,
          attachments: [
            {
              fileId: "file-2",
              file: { id: "file-2", originalName: "b.pdf", mimeType: "application/pdf" }
            },
            {
              fileId: "file-1",
              file: { id: "file-1", originalName: "a.png", mimeType: "image/png" }
            }
          ]
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    });

    await expect(svc.withdraw("project", "s-pending", "other", 3)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.withdraw("project", "s-pending", "staff", 2)).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.withdraw("project", "s-pending", "staff", 3)).resolves.toMatchObject({
      id: "s-pending",
      state: "draft",
      revision: 4,
      amountYuan: "200.0000",
      createdAt: createdAt.toISOString(),
      submittedAt: null,
      reviewedAt: null,
      reviewedByUserId: null,
      reviewReason: null,
      confirmationNo: null,
      attachments: [
        { fileId: "file-1", originalName: "a.png", mimeType: "image/png" },
        { fileId: "file-2", originalName: "b.pdf", mimeType: "application/pdf" }
      ],
      canUpdate: true,
      canReview: false,
      canReadAttachments: true,
      selfReview: true
    });
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorUserId: "staff",
        action: "settlement.signed_withdrawn",
        businessType: "settlement",
        businessId: "s-pending"
      })
    }));

    tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
      id: "s-draft",
      projectId: "project",
      contractKind: "downstream",
      contractId: "contract",
      ownerUserId: "staff",
      number: "JS-DRAFT",
      amountYuan: new Prisma.Decimal("100.0000"),
      state: "draft",
      revision: 1
    });
    await expect(svc.withdraw("project", "s-draft", "staff", 1)).rejects.toBeInstanceOf(ConflictException);
  });

  it("deleteDraft 与 withdraw 遇到非 P2010 的数据库 permission denied / 42501 错误时返回中文 503", async () => {
    const { svc, tx } = fixture();
    const permErr = new Prisma.PrismaClientUnknownRequestError(
      'permission denied for table "SignedContractSettlement"',
      { clientVersion: "test" }
    );
    tx.$queryRaw.mockRejectedValueOnce(permErr);
    await expect(svc.deleteDraft("project", "s-draft", "staff", 1)).rejects.toThrow(
      "当前数据库权限暂不支持直接删除已签结算草稿"
    );

    tx.$queryRaw.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("ERROR: 42501 insufficient privilege", {
        code: "P2028",
        clientVersion: "test"
      })
    );
    await expect(svc.withdraw("project", "s-pending", "staff", 1)).rejects.toThrow(
      "当前数据库权限暂不支持直接撤回待复核结算"
    );
  });

  it("Wave 2: draft/returned 同项目换合同保留附件，跨项目换项目自动清空旧项目路径附件并提示重传", async () => {
    const previousKey = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = "b".repeat(64);
    try {
      const { svc, tx } = fixture();
      (tx.signedContractSettlement as Record<string, unknown>).findUnique = jest
        .fn()
        .mockResolvedValueOnce({
          id: "s-1",
          projectId: "proj-a",
          attachments: [{ fileId: "old-file-1" }]
        })
        .mockResolvedValueOnce({
          id: "s-1",
          projectId: "proj-a",
          attachments: [{ fileId: "old-file-1" }]
        });
      tx.$queryRaw
        .mockResolvedValueOnce([{ database: "db", role: "jiangkong_runtime", xid: "1", backend: "1", expires: "9999999999" }])
        .mockResolvedValueOnce([{ draft: { id: "s-1", projectId: "proj-a", contractKind: "downstream", contractId: "contract-2", state: "draft", revision: 2 } }])
        .mockResolvedValueOnce([{ database: "db", role: "jiangkong_runtime", xid: "2", backend: "1", expires: "9999999999" }])
        .mockResolvedValueOnce([{ draft: { id: "s-1", projectId: "proj-b", contractKind: "downstream", contractId: "contract-3", state: "draft", revision: 3 } }]);

      // Same-project contract switch keeps attachments
      const sameProjectRes = await svc.save(
        "proj-a",
        "staff",
        { contractKind: "downstream", contractId: "contract-2", number: "JS-02", amountYuan: "100.0000", fileIds: ["old-file-1"] },
        "s-1",
        1
      );
      expect(sameProjectRes).toMatchObject({ id: "s-1", contractId: "contract-2", revision: 2 });
      const sameProjectCallValues = tx.$queryRaw.mock.calls[1].slice(1);
      expect(sameProjectCallValues).toContain(JSON.stringify(["old-file-1"]));

      // Cross-project move strips old-project attachments and returns reupload hint
      const crossProjectRes = await svc.save(
        "proj-a",
        "staff",
        {
          targetProjectId: "proj-b",
          contractKind: "downstream",
          contractId: "contract-3",
          number: "JS-02",
          amountYuan: "100.0000",
          fileIds: ["old-file-1"]
        },
        "s-1",
        2
      );
      expect(crossProjectRes).toMatchObject({
        id: "s-1",
        projectId: "proj-b",
        projectChanged: true,
        attachmentsClearedOnProjectSwitch: true,
        clearedAttachmentCount: 1,
        reuploadAttachmentsRequired: true
      });
      const crossProjectCallValues = tx.$queryRaw.mock.calls[3].slice(1);
      expect(crossProjectCallValues).toContain("proj-b");
      expect(crossProjectCallValues).toContain(JSON.stringify([]));
    } finally {
      if (previousKey === undefined) delete process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
      else process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = previousKey;
    }
  });
});
