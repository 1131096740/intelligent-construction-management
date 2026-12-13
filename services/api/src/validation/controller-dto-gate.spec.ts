import { BadRequestException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { createApiValidationPipe } from "./api-validation";
import { stripUndefinedDtoFields, toQueryRecord } from "./dto-input-helpers";
import {
  BatchMergeApprovalFormsDto,
  DownloadApprovalFormDto
} from "../approval/dto/approval-form.dto";
import { CreateApprovalDelegationDto } from "../approval/dto/create-approval-delegation.dto";
import {
  ConfirmClearingEventDto,
  CreateClearingCaseDto
} from "../clearing/clearing.dto";
import {
  SignedContractArchiveV2Pipe,
  SignedContractArchiveV2RequestDto
} from "../contract/dto/contract-lifecycle-v2.dto";
import {
  CreateSimpleContractWorkbenchDto,
  ExportSimpleBillDto,
  SaveSimpleContractWorkbenchDto
} from "../contract-html-document/dto/contract-simple-workbench.dto";
import {
  PrepareEconomicReviewDto,
  PrepareEconomicSettlementDto
} from "../contract-ledger/dto/contract-economic-review.dto";
import {
  CreateSimpleTakeoverDto,
  FinanceConfirmSimpleTakeoverDto,
  SaveSimpleTakeoverDto
} from "../contract-takeover/dto/contract-simple-takeover.dto";
import {
  ContractLifecycleLedgerQueryDto,
  ExpenseClaimLedgerQueryDto,
  GeneralProcurementLedgerExportQueryDto,
  PaymentListQueryDto,
  SignedSettlementLedgerQueryDto,
  SpotProcurementListQueryDto,
  UploadAttachmentIdempotencyDto
} from "../core-flow/dto/ledger-query.dto";
import { UploadExpenseClaimBatchVoucherDto } from "../expense-claim/dto/upload-expense-claim-batch-voucher.dto";
import { FundFlowQueryDto } from "../fund-flow/dto/fund-flow-query.dto";
import { DeleteFundExecutionDraftDto } from "../fund-execution/fund-execution.dto";
import { CreateProjectDto } from "../project/dto/create-project.dto";
import { UpdateProjectStatusDto } from "../project/dto/update-project-status.dto";
import { UploadTemporaryContractAdvanceAttachmentDto } from "../temporary-contract-advance/dto/upload-temporary-contract-advance-attachment.dto";

describe("controller DTO gate compatibility with ApiValidationPipe", () => {
  const pipe = createApiValidationPipe();

  it("strips ES2022 undefined class fields while preserving null and nested values", () => {
    const instance = new CreateClearingCaseDto();
    instance.idempotencyKey = "idem-1";
    instance.expectedRevision = 0;
    instance.category = "deposit";
    instance.authoritySelectionRef = "auth-ref-1";

    expect(Object.hasOwn(instance, "projectId")).toBe(true);
    const cleaned = stripUndefinedDtoFields(instance);
    expect(Object.hasOwn(cleaned, "projectId")).toBe(false);
    expect(cleaned).toEqual({
      idempotencyKey: "idem-1",
      expectedRevision: 0,
      category: "deposit",
      authoritySelectionRef: "auth-ref-1"
    });
  });

  it("preserves SignedContractArchiveV2Pipe branch separation through SignedContractArchiveV2RequestDto", async () => {
    const v2Pipe = new SignedContractArchiveV2Pipe();
    const sha = "a".repeat(64);
    const generatedPayload = {
      expectedApprovalInstanceId: randomUUID(),
      expectedSealTaskId: randomUUID(),
      documentContentRevision: 1,
      documentContentFingerprint: sha,
      archiveProtocolVersion: 2,
      archiveSource: "generated_approval",
      idempotencyKey: randomUUID(),
      fileIds: [randomUUID()],
      confirmedMatchingSignedDocument: true
    };
    const outerGenerated = await pipe.transform(generatedPayload, {
      type: "body",
      metatype: SignedContractArchiveV2RequestDto
    });
    const innerGenerated = await v2Pipe.transform(outerGenerated);
    expect(innerGenerated).toMatchObject({ archiveSource: "generated_approval" });

    const directPayload = {
      archiveProtocolVersion: 2,
      archiveSource: "direct_signed",
      idempotencyKey: randomUUID(),
      expectedDraftRevision: 2,
      expectedInputSha256: sha,
      fileIds: [randomUUID()],
      confirmedMatchingSignedDocument: true
    };
    const outerDirect = await pipe.transform(directPayload, {
      type: "body",
      metatype: SignedContractArchiveV2RequestDto
    });
    const innerDirect = await v2Pipe.transform(outerDirect);
    expect(innerDirect).toMatchObject({ archiveSource: "direct_signed" });

    // Cross-branch field mixing must still be blocked by SignedContractArchiveV2Pipe
    const mixedOuter = await pipe.transform(
      { ...directPayload, expectedSealTaskId: randomUUID() },
      { type: "body", metatype: SignedContractArchiveV2RequestDto }
    );
    await expect(v2Pipe.transform(mixedOuter)).rejects.toThrow(BadRequestException);

    // Unknown spoofed fields must be rejected at the outer pipe
    await expect(
      pipe.transform(
        { ...directPayload, unexpectedHackField: true },
        { type: "body", metatype: SignedContractArchiveV2RequestDto }
      )
    ).rejects.toThrow(BadRequestException);
  });

  it("validates simple workbench and simple takeover payloads including notionBill dynamic cells, parties, companySelection, and extraClausesText", async () => {
    const bill = {
      version: 1,
      columns: [
        { id: "c1", name: "名称", type: "text", systemKey: "name", locked: true },
        { id: "c2", name: "单价", type: "number", systemKey: "unitPriceInclTax", width: 120 },
        { id: "c_custom", name: "材质标签", type: "multi_select", options: ["A", "B"] }
      ],
      rows: [
        {
          id: "r1",
          cells: { c1: "钢筋", c2: 4200, c_custom: ["A"], customDynamicKey: "备注" },
          amountManual: false,
          priceInputMode: "incl"
        }
      ],
      totalAmountYuan: 4200
    };

    const workbenchCreate = await pipe.transform(
      {
        projectId: "proj-1",
        originalContractId: "orig-1",
        form: {
          contractName: "合成买卖合同",
          contractNo: "HT-001",
          contractTypeKey: "material_purchase",
          contractRelationship: "in_ledger",
          amountNature: "uncapped",
          amountYuan: null,
          advanceLimitYuan: 50000,
          changeDirection: "unchanged",
          changeAmountDeltaYuan: null,
          partyA: { companyId: "comp-1", name: "我方公司" },
          partyB: { name: "乙方公司", bankAccountNo: "62220001" },
          taxRatePercent: "13",
          extraClausesText: "补充约定条款"
        },
        notionBill: bill,
        parties: [{ name: "关联方" }],
        companySelection: { id: "comp-1", versionId: "ver-1", name: "我方公司" }
      },
      { type: "body", metatype: CreateSimpleContractWorkbenchDto }
    );
    expect(stripUndefinedDtoFields(workbenchCreate)).toMatchObject({
      projectId: "proj-1",
      notionBill: { rows: [{ cells: { customDynamicKey: "备注" } }] }
    });

    await expect(
      pipe.transform(
        { form: { contractName: "部分保存" } },
        { type: "body", metatype: SaveSimpleContractWorkbenchDto }
      )
    ).resolves.toMatchObject({ form: { contractName: "部分保存" } });

    await expect(
      pipe.transform(
        { notionBill: bill, contractName: "清单导出" },
        { type: "body", metatype: ExportSimpleBillDto }
      )
    ).resolves.toMatchObject({ contractName: "清单导出" });

    await expect(
      pipe.transform(
        {
          projectId: "proj-1",
          form: { contractName: "历史合同", contractTypeKey: "material_purchase", amountYuan: "10000" },
          historicalSettledYuan: "2000",
          historicalPaidYuan: 1500,
          signedScanIds: ["file-1"]
        },
        { type: "body", metatype: CreateSimpleTakeoverDto }
      )
    ).resolves.toMatchObject({ projectId: "proj-1", historicalPaidYuan: 1500 });

    await expect(
      pipe.transform(
        { form: { contractName: "更新历史合同" }, historicalSettledYuan: 3000 },
        { type: "body", metatype: SaveSimpleTakeoverDto }
      )
    ).resolves.toMatchObject({ historicalSettledYuan: 3000 });

    await expect(
      pipe.transform(
        { historicalSettledYuan: 100, historicalPaidYuan: 50, confirmationPassword: "secret" },
        { type: "body", metatype: FinanceConfirmSimpleTakeoverDto }
      )
    ).resolves.toMatchObject({ confirmationPassword: "secret" });

    await expect(
      pipe.transform(
        { projectId: "proj-1", spoofedExtra: "bad" },
        { type: "body", metatype: CreateSimpleContractWorkbenchDto }
      )
    ).rejects.toThrow(BadRequestException);
  });

  it("validates ledger query DTOs without enableImplicitConversion breaking string/string[] params", async () => {
    const lifecycleQuery = await pipe.transform(
      {
        view: "formal_ledger",
        scope: "formal_ledger",
        page: "2",
        pageSize: "20",
        projectId: "proj-1",
        dateFrom: "2026-01-01",
        dateTo: "2026-12-31",
        status: "effective",
        keyword: "钢材",
        sort: "amountYuan:desc",
        columns: ["contractNo", "amountYuan"]
      },
      { type: "query", metatype: ContractLifecycleLedgerQueryDto }
    );
    expect(toQueryRecord(lifecycleQuery)).toEqual({
      view: "formal_ledger",
      scope: "formal_ledger",
      page: "2",
      pageSize: "20",
      projectId: "proj-1",
      dateFrom: "2026-01-01",
      dateTo: "2026-12-31",
      status: "effective",
      keyword: "钢材",
      sort: "amountYuan:desc",
      columns: ["contractNo", "amountYuan"]
    });

    await expect(
      pipe.transform(
        { view: "my_drafts", page: "1", limit: "25", columns: "code,amount" },
        { type: "query", metatype: PaymentListQueryDto }
      )
    ).resolves.toMatchObject({ limit: "25", columns: "code,amount" });

    await expect(
      pipe.transform(
        { projectId: "p1", companyEntityId: "c1", type: "receipt", page: "1", pageSize: "50" },
        { type: "query", metatype: FundFlowQueryDto }
      )
    ).resolves.toMatchObject({ type: "receipt", page: "1" });

    await expect(
      pipe.transform(
        { view: "all", claimType: "loan", page: "1" },
        { type: "query", metatype: ExpenseClaimLedgerQueryDto }
      )
    ).resolves.toMatchObject({ claimType: "loan" });

    await expect(
      pipe.transform(
        { view: "active", surface: "receipt", page: "1" },
        { type: "query", metatype: SpotProcurementListQueryDto }
      )
    ).resolves.toMatchObject({ surface: "receipt" });

    await expect(
      pipe.transform(
        { view: "all", status: "drafts", keyword: "测试", page: "1", columns: "reason" },
        { type: "query", metatype: GeneralProcurementLedgerExportQueryDto }
      )
    ).resolves.toMatchObject({ view: "all", status: "drafts" });

    await expect(
      pipe.transform(
        { projectId: "p1", page: "1", pageSize: "20" },
        { type: "query", metatype: SignedSettlementLedgerQueryDto }
      )
    ).resolves.toMatchObject({ projectId: "p1" });

    await expect(
      pipe.transform(
        { unknownQueryKey: "hack" },
        { type: "query", metatype: ContractLifecycleLedgerQueryDto }
      )
    ).rejects.toThrow(BadRequestException);
  });

  it("validates economic review, clearing, approval, project, fund execution, and upload DTOs", async () => {
    await expect(
      pipe.transform(
        {
          projectId: "p1",
          leftSourceRef: "contract:c1",
          rightSourceRef: "contract:c2",
          relation: "supplements",
          coverage: [
            { scope: "混合分项", leftAmountYuan: "1.0001", rightAmountYuan: "1.0001", owner: "right" }
          ],
          reason: "核对",
          idempotencyKey: randomUUID(),
          confirmationPassword: "pw",
          expectedDirectSources: [
            {
              sourceRef: "contract:c1",
              contractVersionId: "cv-1",
              sourceRevision: 1,
              inputSha256: "a".repeat(64)
            }
          ]
        },
        { type: "body", metatype: PrepareEconomicReviewDto }
      )
    ).resolves.toMatchObject({ projectId: "p1" });

    await expect(
      pipe.transform(
        {
          projectId: "p1",
          sourceRef: "settlement:s1",
          allocations: [{ scopeKey: "k1", amountYuan: "100.0000", numericProtocolVersion: 2, amountCents: null }],
          confirmationPassword: "pw"
        },
        { type: "body", metatype: PrepareEconomicSettlementDto }
      )
    ).resolves.toMatchObject({ sourceRef: "settlement:s1" });

    await expect(
      pipe.transform(
        {
          idempotencyKey: randomUUID(),
          expectedRevision: 1,
          allocations: [{ sourceKind: "authority_cap", amountCents: "100" }]
        },
        { type: "body", metatype: ConfirmClearingEventDto }
      )
    ).resolves.toMatchObject({ expectedRevision: 1 });

    await expect(
      pipe.transform(
        {
          items: [
            { businessType: "contract", businessId: "c1", expectedApprovalInstanceId: "app-1" }
          ]
        },
        { type: "body", metatype: BatchMergeApprovalFormsDto }
      )
    ).resolves.toHaveProperty("items");

    await expect(
      pipe.transform(
        { disposition: "inline", downloadReason: "业务归档" },
        { type: "body", metatype: DownloadApprovalFormDto }
      )
    ).resolves.toMatchObject({ disposition: "inline" });

    await expect(
      pipe.transform(
        { toUserId: "u2", startsAt: "2026-01-01T00:00:00Z", endsAt: "2026-01-02T00:00:00Z" },
        { type: "body", metatype: CreateApprovalDelegationDto }
      )
    ).resolves.toMatchObject({ toUserId: "u2" });

    await expect(
      pipe.transform({ code: "  ", name: "项目" }, { type: "body", metatype: CreateProjectDto })
    ).resolves.toMatchObject({ code: "  " });

    await expect(
      pipe.transform({ isActive: false }, { type: "body", metatype: UpdateProjectStatusDto })
    ).resolves.toMatchObject({ isActive: false });

    await expect(
      pipe.transform({ expectedRevision: 2 }, { type: "body", metatype: DeleteFundExecutionDraftDto })
    ).resolves.toMatchObject({ expectedRevision: 2 });

    await expect(
      pipe.transform({ idempotencyKey: "refund-key" }, { type: "body", metatype: UploadAttachmentIdempotencyDto })
    ).resolves.toMatchObject({ idempotencyKey: "refund-key" });

    await expect(
      pipe.transform(
        { idempotencyKey: "key-1", scopeKey: "scope-1" },
        { type: "body", metatype: UploadExpenseClaimBatchVoucherDto }
      )
    ).resolves.toMatchObject({ idempotencyKey: "key-1", scopeKey: "scope-1" });

    await expect(
      pipe.transform(
        { idempotencyKey: randomUUID(), projectId: "proj-1" },
        { type: "body", metatype: UploadTemporaryContractAdvanceAttachmentDto }
      )
    ).resolves.toMatchObject({ projectId: "proj-1" });

    await expect(
      pipe.transform(
        { idempotencyKey: "not-a-uuid", projectId: "proj-1" },
        { type: "body", metatype: UploadTemporaryContractAdvanceAttachmentDto }
      )
    ).rejects.toThrow(BadRequestException);
  });
});
