import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getExternalContractApplicationDetail,
  listExternalContractApplications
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
  });
});
