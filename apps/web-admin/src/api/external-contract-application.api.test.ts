import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXTERNAL_CONTRACT_TYPE_LABELS,
  getExternalContractApplicationDetail,
  listExternalContractApplications,
  reviewExternalContractApplication
} from "./external-contract-application.api";
import { normalizeExternalContractDetail } from "../pages/contracts/external-contract-detail.normalize";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));
import { apiFetch } from "./api-fetch";

const mockApiFetch = vi.mocked(apiFetch);

describe("external contract application API normalizers", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("unwraps { items } from list endpoint and maps partyAName/partyBName onto snapshots", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: "app-outside-1",
              applicationCode: "BW-2026-001",
              paperContractNumber: null,
              applicationType: "outside",
              projectId: "proj-1",
              projectName: "星海科创园综合楼施工项目",
              contractTypeKey: "labor_subcontract",
              contractName: "主体结构工程劳务分包合同",
              partyAName: "华筑建工集团有限公司",
              partyBName: "启明建筑劳务有限公司",
              amountNature: "fixed",
              amountCents: "215000000",
              status: "effective",
              applicantUserId: "u-1",
              applicantName: "林小晴",
              signedAt: "2026-02-22T00:00:00.000Z",
              materializedAffiliateFactId: "fact-1",
              materializedAffiliateCompanyContractId: null,
              draftFileCount: 1,
              signedFileCount: 1,
              createdAt: "2026-02-20T00:00:00.000Z",
              updatedAt: "2026-02-22T00:00:00.000Z"
            },
            {
              id: "app-upward-1",
              applicationCode: "DS-2026-001",
              paperContractNumber: null,
              applicationType: "upward",
              projectId: "proj-1",
              projectName: "星海科创园综合楼施工项目",
              contractTypeKey: "generic_contract",
              contractName: "项目管理与技术咨询服务协议",
              partyAName: "华筑建工集团有限公司",
              partyBName: "中恒建设工程管理有限公司",
              amountNature: "fixed",
              amountCents: "46000000",
              status: "seal_approved_pending_archive",
              applicantUserId: "u-1",
              applicantName: "林小晴",
              signedAt: null,
              materializedAffiliateFactId: null,
              materializedAffiliateCompanyContractId: null,
              draftFileCount: 1,
              signedFileCount: 0,
              createdAt: "2026-02-20T00:00:00.000Z",
              updatedAt: "2026-02-21T00:00:00.000Z"
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const rows = await listExternalContractApplications({ projectId: "proj-1" });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "app-outside-1",
      affiliateNameSnapshot: "华筑建工集团有限公司",
      counterpartyName: "启明建筑劳务有限公司",
      companyEntityNameSnapshot: null
    });
    expect(rows[1]).toMatchObject({
      id: "app-upward-1",
      affiliateNameSnapshot: "华筑建工集团有限公司",
      counterpartyName: "中恒建设工程管理有限公司",
      companyEntityNameSnapshot: "中恒建设工程管理有限公司"
    });
  });

  it("normalizes flat project fields and approval block from getDetail response", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "app-upward-1",
          applicationCode: "DS-2026-001",
          paperContractNumber: null,
          applicationType: "upward",
          projectId: "proj-1",
          projectName: "星海科创园综合楼施工项目",
          projectCode: "JGXM-2026-01",
          contractTypeKey: "generic_contract",
          contractName: "项目管理与技术咨询服务协议",
          affiliateAssignmentId: "aff-1",
          affiliateNameSnapshot: "华筑建工集团有限公司",
          affiliateCreditCodeSnapshot: null,
          counterpartyName: "中恒建设工程管理有限公司",
          counterpartyVersionId: null,
          counterpartyContactName: null,
          counterpartyContactPhone: null,
          counterpartyBankName: null,
          counterpartyBankAccountName: null,
          counterpartyBankAccountNo: null,
          companyEntityId: "ent-1",
          companyEntityNameSnapshot: "中恒建设工程管理有限公司",
          companyEntityCreditCodeSnapshot: null,
          amountNature: "fixed",
          amountCents: "46000000",
          taxRateBps: 600,
          summary: "现场施工组织与资料管理",
          paymentTermsSummary: "按产值回款比例结算",
          advanceAllowed: false,
          advanceLimitCents: null,
          advanceTermsSummary: null,
          status: "seal_approved_pending_archive",
          applicantUserId: "u-1",
          applicantName: "林小晴",
          applicantRoleKey: "contract_staff",
          submittedAt: "2026-02-20T01:00:00.000Z",
          approvedAt: "2026-02-20T05:00:00.000Z",
          sealConfirmedByUserId: "u-5",
          sealConfirmedByName: "孙志强",
          sealConfirmedAt: "2026-02-21T02:00:00.000Z",
          sealComment: "已加盖公章",
          signedAt: null,
          archiveUploadedByUserId: null,
          archiveUploadedByName: null,
          archiveUploadedAt: null,
          archiveConfirmedByUserId: null,
          archiveConfirmedByName: null,
          archiveConfirmedAt: null,
          archiveSelfConfirmed: false,
          archiveSelfConfirmReason: null,
          canDirectArchiveConfirm: true,
          materializedAffiliateFactId: null,
          materializedAffiliateCompanyContractId: null,
          draftFiles: [
            {
              id: "df-1",
              fileId: "f-1",
              displayOrder: 0,
              originalName: "对上协议草稿.pdf",
              mimeType: "application/pdf",
              sizeBytes: 2048,
              createdAt: "2026-02-20T00:00:00.000Z"
            }
          ],
          signedFiles: [],
          approval: {
            id: "ai-1",
            status: "approved",
            currentNodeIndex: 5,
            nodes: [{ index: 0, name: "综合部审核", roleKeys: ["comprehensive_director"] }],
            actionLogs: [
              {
                id: "log-1",
                action: "approve",
                actorUserId: "u-2",
                actorName: "陈明远",
                approvedRoleKey: "contract_director",
                comment: "同意通过",
                createdAt: "2026-02-20T03:00:00.000Z"
              }
            ]
          },
          ownerContractRisk: {
            status: "clear",
            ownerContractAmountCents: "1970000000",
            downstreamContractAmountCents: "0",
            excessAmountCents: "0",
            requiresExplicitConfirmation: false,
            message: "对上合同不占用下游超额额度"
          },
          reviewContext: {
            canReview: false,
            isLastApprovalNode: false,
            isSelfReview: false
          },
          availableActions: ["upload_signed_archive"],
          createdAt: "2026-02-20T00:00:00.000Z",
          updatedAt: "2026-02-21T02:00:00.000Z"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const rawDetail = await getExternalContractApplicationDetail("app-upward-1");
    expect(rawDetail.availableActions).toEqual(["upload_signed_archive"]);
    const detail = normalizeExternalContractDetail(rawDetail);
    expect(detail.project).toEqual({
      id: "proj-1",
      name: "星海科创园综合楼施工项目",
      code: "JGXM-2026-01",
      isActive: true
    });
    expect(detail.canDirectArchiveConfirm).toBe(true);
    expect(detail.draftFiles[0]).toMatchObject({
      fileRole: "draft_document",
      uploadedAt: "2026-02-20T00:00:00.000Z"
    });
    expect(detail.approvalInstance).toMatchObject({
      id: "ai-1",
      status: "approved",
      frozenNodes: [{ index: 0, name: "综合部审核", roleKeys: ["comprehensive_director"] }]
    });
    expect(detail.approvalInstance?.actionLogs).toHaveLength(1);
    expect(detail.reviewContext).toEqual({
      canReview: false,
      isLastApprovalNode: false,
      isSelfReview: false,
      isParallel: false,
      pendingDuties: []
    });
  });

  it("normalizes parallel reviewContext and pendingDuties safely", () => {
    const normalized = normalizeExternalContractDetail({
      id: "app-outside-2",
      applicationCode: "BW-2026-002",
      paperContractNumber: null,
      applicationType: "outside",
      project: { id: "proj-1", name: "测试项目", code: "XM-01", isActive: true },
      contractTypeKey: "labor_subcontract",
      contractName: "劳务分包合同",
      affiliateAssignmentId: "aff-1",
      affiliateNameSnapshot: "施工企业A",
      affiliateCreditCodeSnapshot: null,
      counterpartyName: "分包商B",
      counterpartyVersionId: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      companyEntityId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      amountNature: "fixed",
      amountCents: "100000",
      taxRateBps: 900,
      summary: "摘要",
      paymentTermsSummary: null,
      advanceAllowed: false,
      advanceLimitCents: null,
      advanceTermsSummary: null,
      status: "in_approval",
      applicantUserId: "u-1",
      applicantName: "经办人",
      applicantRoleKey: "contract_director",
      submittedAt: "2026-12-10T00:00:00Z",
      approvedAt: null,
      sealConfirmedByUserId: null,
      sealConfirmedByName: null,
      sealConfirmedAt: null,
      sealComment: null,
      signedAt: null,
      archiveUploadedByUserId: null,
      archiveUploadedByName: null,
      archiveUploadedAt: null,
      archiveConfirmedByUserId: null,
      archiveConfirmedByName: null,
      archiveConfirmedAt: null,
      archiveSelfConfirmed: false,
      archiveSelfConfirmReason: null,
      materializedAffiliateFactId: null,
      materializedAffiliateCompanyContractId: null,
      draftFiles: [],
      signedFiles: [],
      approvalInstance: null,
      ownerContractRisk: {
        status: "exceeds_owner_contract",
        ownerContractAmountCents: "50000",
        downstreamContractAmountCents: "100000",
        excessAmountCents: "50000",
        requiresExplicitConfirmation: true,
        message: "超出业主主合同金额"
      },
      reviewContext: {
        canReview: true,
        isLastApprovalNode: true,
        isSelfReview: true,
        isParallel: true,
        pendingDuties: [
          {
            nodeIndex: 1,
            name: "合同部主管审核",
            roleKeys: ["contract_director"],
            isSelfReview: true,
            requiresOwnerRiskConfirmation: false
          },
          {
            nodeIndex: 3,
            name: "董事长/总经理审批",
            roleKeys: ["chairman", "general_manager"],
            isSelfReview: false,
            requiresOwnerRiskConfirmation: true
          }
        ]
      },
      availableActions: ["review"],
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z"
    });

    expect(normalized.reviewContext.isParallel).toBe(true);
    expect(normalized.reviewContext.pendingDuties).toEqual([
      {
        nodeIndex: 1,
        name: "合同部主管审核",
        roleKeys: ["contract_director"],
        isSelfReview: true,
        requiresOwnerRiskConfirmation: false
      },
      {
        nodeIndex: 3,
        name: "董事长/总经理审批",
        roleKeys: ["chairman", "general_manager"],
        isSelfReview: false,
        requiresOwnerRiskConfirmation: true
      }
    ]);
  });

  it("sends expectedNodeIndex in reviewExternalContractApplication payload", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: "app-outside-2", applicationCode: "BW-2026-002", status: "in_approval" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    await reviewExternalContractApplication("app-outside-2", {
      decision: "approve",
      comment: "同意",
      expectedNodeIndex: 3,
      ownerContractRiskConfirmed: true
    });

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockApiFetch.mock.calls[0];
    expect(url).toBe("/external-contract-applications/app-outside-2/review");
    expect(JSON.parse(String(init?.body))).toEqual({
      decision: "approve",
      comment: "同意",
      expectedNodeIndex: 3,
      ownerContractRiskConfirmed: true
    });
  });

  it("maps canonical and legacy external contract type keys to unified Chinese labels", () => {
    expect(EXTERNAL_CONTRACT_TYPE_LABELS.other).toBe("其他合同");
    expect(EXTERNAL_CONTRACT_TYPE_LABELS.generic_contract).toBe("其他合同");
    expect(EXTERNAL_CONTRACT_TYPE_LABELS.general_settlement).toBe("其他合同");
    expect(EXTERNAL_CONTRACT_TYPE_LABELS.general_direct_payment).toBe("直接付款合同");
  });

  it("surfaces Chinese validation errors from payload.errors on 400 responses", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: "提交内容格式不正确，请检查后重试",
          errors: ["主管自确认说明必须是文字"]
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      )
    );

    await expect(
      reviewExternalContractApplication("app-outside-2", {
        decision: "approve",
        comment: "同意",
        expectedNodeIndex: 3
      })
    ).rejects.toThrow("提交内容格式不正确，请检查后重试：主管自确认说明必须是文字");
  });

  it("preserves server-supplied canDownload flags on draftFiles and signedFiles during normalization", () => {
    const normalized = normalizeExternalContractDetail({
      id: "app-delegate-1",
      applicationCode: "BW-2026-099",
      paperContractNumber: null,
      applicationType: "outside",
      contractTypeKey: "material_purchase",
      contractName: "钢材购销表外合同",
      affiliateAssignmentId: "aff-1",
      affiliateNameSnapshot: "华筑建工",
      affiliateCreditCodeSnapshot: null,
      counterpartyName: "钢材供应公司",
      counterpartyVersionId: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      companyEntityId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      amountNature: "fixed",
      amountCents: "100000",
      taxRateBps: 1300,
      summary: "",
      paymentTermsSummary: null,
      advanceAllowed: false,
      advanceLimitCents: null,
      advanceTermsSummary: null,
      status: "in_approval",
      applicantUserId: "u-init",
      applicantName: "合同员",
      applicantRoleKey: "contract_staff",
      submittedAt: null,
      approvedAt: null,
      sealConfirmedByUserId: null,
      sealConfirmedByName: null,
      sealConfirmedAt: null,
      sealComment: null,
      signedAt: null,
      archiveUploadedByUserId: null,
      archiveUploadedByName: null,
      archiveUploadedAt: null,
      archiveConfirmedByUserId: null,
      archiveConfirmedByName: null,
      archiveConfirmedAt: null,
      archiveSelfConfirmed: false,
      archiveSelfConfirmReason: null,
      materializedAffiliateFactId: null,
      materializedAffiliateCompanyContractId: null,
      project: { id: "p-1", name: "测试项目", code: "XM-1", isActive: true },
      draftFiles: [
        {
          id: "df-1",
          fileId: "file-draft-1",
          fileRole: "draft_document",
          displayOrder: 1,
          originalName: "待审合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          uploadedAt: "2026-12-30T00:00:00Z",
          canDownload: true
        }
      ],
      signedFiles: [
        {
          id: "sf-1",
          fileId: "file-signed-1",
          fileRole: "signed_archive",
          displayOrder: 1,
          originalName: "签章件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 2048,
          uploadedAt: "2026-12-30T00:00:00Z",
          canDownload: false
        }
      ],
      approvalInstance: null,
      ownerContractRisk: {
        status: "clear",
        ownerContractAmountCents: "0",
        downstreamContractAmountCents: "0",
        excessAmountCents: "0",
        requiresExplicitConfirmation: false,
        message: ""
      },
      reviewContext: {
        canReview: false,
        isLastApprovalNode: false,
        isSelfReview: false,
        isParallel: false,
        pendingDuties: []
      },
      availableActions: [],
      createdAt: "2026-12-30T00:00:00Z",
      updatedAt: "2026-12-30T00:00:00Z"
    });

    expect(normalized.draftFiles[0]?.canDownload).toBe(true);
    expect(normalized.signedFiles[0]?.canDownload).toBe(false);
  });
});
