import { createApiValidationPipe } from "../../validation/api-validation";
import {
  GenerateContractDraftPreviewDto,
  SaveContractDraftAggregateDto,
  SubmitContractDraftDto,
  UploadContractDraftFileDto
} from "./contract-workbench.dto";

const bodyMetadata = {
  type: "body" as const,
  metatype: SaveContractDraftAggregateDto
};

function validPayload() {
  return {
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
    saveKind: "manual",
    expectedRevision: 7,
    changedSections: [
      "draft",
      "parties",
      "bills",
      "payment_terms",
      "attachments",
      "negotiation_documents"
    ],
    draft: {
      companyEntityId: "company-version-1",
      draftData: { fieldValues: { name: "测试合同" } },
      clauses: [
        {
          key: "payment",
          title: "付款条款",
          numberingMode: "automatic",
          required: true,
          content: { type: "doc", content: [] }
        }
      ],
      pricingNature: "fixed_total",
      amountSource: "manual",
      manualAmountCents: "75000000",
      layoutTemplateVersionId: "layout-version-1",
      taxFacts: {
        invoiceType: "vat_special",
        taxMode: "single_rate",
        defaultTaxRatePercent: "9",
        source: "contract_document"
      }
    },
    parties: [
      {
        roleKey: "party_a",
        displayOrder: 0,
        businessPartyVersionId: "party-version-1",
        snapshot: { name: "甲方" }
      }
    ],
    bills: [
      {
        billKey: "main",
        expectedRevision: 2,
        rows: [
          {
            clientRowKey: "client-row-1",
            rowKey: "row-1",
            sortOrder: 0,
            itemName: "混凝土",
            unit: "m³",
            quantity: "2000",
            unitPrice: "375",
            taxRatePercent: "9",
            taxRateSource: "version_default",
            isProvisional: false,
            customData: {}
          }
        ]
      }
    ],
    paymentTerms: {
      originalText: "结算生效后 30 天付款。",
      stages: [
        {
          name: "进度款",
          basis: "current_settlement",
          ratioBps: 8000,
          triggerEvent: "结算生效",
          dueDays: 30,
          requiresInvoice: true,
          allowsEarlyPayment: false,
          allowsInstallments: true,
          originalText: "结算生效后 30 天付款。"
        }
      ]
    },
    attachments: [
      { slotKey: "supporting", fileId: "file-1", displayOrder: 0 }
    ],
    negotiationDocuments: {
      selectedNegotiationRoundId: "round-1",
      selectedOfflineRevisionId: "offline-revision-1",
      referencedGeneratedDocumentIds: ["generated-document-1"]
    }
  };
}

async function validate(value: unknown) {
  return createApiValidationPipe().transform(value, bodyMetadata);
}

describe("SaveContractDraftAggregateDto", () => {
  it("accepts a complete aggregate snapshot", async () => {
    await expect(validate(validPayload())).resolves.toBeInstanceOf(
      SaveContractDraftAggregateDto
    );
  });

  it("accepts an optional canonical estimated amount for an unlimited draft", async () => {
    const payload = validPayload();
    payload.draft.pricingNature = "framework";
    payload.draft.amountSource = "bill_sum";
    Reflect.deleteProperty(payload.draft, "manualAmountCents");
    Object.assign(payload.draft, { estimatedAmountCents: "300000" });

    await expect(validate(payload)).resolves.toBeInstanceOf(
      SaveContractDraftAggregateDto
    );
  });

  it.each([
    ["non-integer revision", { expectedRevision: 7.1 }],
    ["invalid idempotency key", { idempotencyKey: "retry-key" }],
    ["invalid save kind", { saveKind: "background" }],
    ["empty changed sections", { changedSections: [] }],
    ["duplicate changed sections", { changedSections: ["draft", "draft"] }]
  ])("rejects %s", async (_label, override) => {
    await expect(validate({ ...validPayload(), ...override })).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 400,
        code: "DRAFT_VALIDATION_FAILED"
      })
    });
  });

  it("rejects duplicate party, bill, row and attachment positions", async () => {
    const duplicateParty = validPayload();
    duplicateParty.parties.push({
      ...duplicateParty.parties[0],
      displayOrder: 1
    });
    await expect(validate(duplicateParty)).rejects.toBeTruthy();

    const duplicateBill = validPayload();
    duplicateBill.bills.push({ ...duplicateBill.bills[0] });
    await expect(validate(duplicateBill)).rejects.toBeTruthy();

    const duplicateRow = validPayload();
    duplicateRow.bills[0].rows.push({ ...duplicateRow.bills[0].rows[0] });
    await expect(validate(duplicateRow)).rejects.toBeTruthy();

    const duplicateAttachment = validPayload();
    duplicateAttachment.attachments.push({
      ...duplicateAttachment.attachments[0]
    });
    await expect(validate(duplicateAttachment)).rejects.toBeTruthy();
  });

  it("rejects non-integer money text and an empty attachment file id", async () => {
    const money = validPayload();
    money.draft.manualAmountCents = "750000.50";
    await expect(validate(money)).rejects.toBeTruthy();

    const attachment = validPayload();
    attachment.attachments[0].fileId = "";
    await expect(validate(attachment)).rejects.toBeTruthy();
  });

  it.each(["formalCode", "status", "amountCents"])(
    "rejects server-authoritative field %s at the request boundary",
    async (field) => {
      await expect(
        validate({ ...validPayload(), [field]: field === "status" ? "effective" : "x" })
      ).rejects.toBeTruthy();
    }
  );

  it("rejects server-authoritative fields hidden inside the draft object", async () => {
    const payload = validPayload();
    await expect(
      validate({
        ...payload,
        draft: { ...payload.draft, status: "effective", amountCents: "1" }
      })
    ).rejects.toBeTruthy();
  });
});

describe("SubmitContractDraftDto", () => {
  const metadata = {
    type: "body" as const,
    metatype: SubmitContractDraftDto
  };

  it("accepts the exact revision and UUID idempotency contract", async () => {
    await expect(
      createApiValidationPipe().transform(
        {
          expectedRevision: 8,
          idempotencyKey: "11111111-1111-4111-8111-111111111111"
        },
        metadata
      )
    ).resolves.toBeInstanceOf(SubmitContractDraftDto);
  });

  it("accepts counterpartySignedFileIds as [] or omitted for v2 rich_html_pdf submission (CON-15)", async () => {
    const basePayload = {
      expectedRevision: 8,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      submissionProtocolVersion: 2,
      documentContentRevision: 3,
      documentContentFingerprint: "a".repeat(64),
      bodySource: "rich_html_pdf",
      richBody: true
    };

    const withEmptyScans = await createApiValidationPipe().transform(
      { ...basePayload, counterpartySignedFileIds: [] },
      metadata
    );
    expect(withEmptyScans).toBeInstanceOf(SubmitContractDraftDto);
    expect((withEmptyScans as SubmitContractDraftDto).counterpartySignedFileIds).toEqual([]);

    const withoutScans = await createApiValidationPipe().transform(basePayload, metadata);
    expect(withoutScans).toBeInstanceOf(SubmitContractDraftDto);
    expect((withoutScans as SubmitContractDraftDto).counterpartySignedFileIds).toBeUndefined();

    const withScans = await createApiValidationPipe().transform(
      { ...basePayload, counterpartySignedFileIds: ["scan-1"] },
      metadata
    );
    expect(withScans).toBeInstanceOf(SubmitContractDraftDto);
  });

  it("rejects invalid SubmitContractDraftDto fields with pure Chinese messages (no English field names)", async () => {
    await expect(
      createApiValidationPipe().transform(
        {
          expectedRevision: 8,
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
          submissionProtocolVersion: 2,
          documentContentRevision: 3,
          documentContentFingerprint: "not-sha256",
          bodySource: "unknown_source",
          richBody: "yes",
          counterpartySignedFileIds: "not-an-array",
          generatedDocumentId: "not-uuid",
          sourceSha256: "bad-sha",
          blanksReviewed: "true"
        },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 400,
        code: "DRAFT_VALIDATION_FAILED",
        errors: expect.arrayContaining([
          "正文内容摘要格式不正确",
          "合同正文来源不正确",
          "富文本正文标记必须是布尔值",
          "乙方盖章扫描件列表必须是数组",
          "生成文档编号格式不正确",
          "合同正文校验摘要格式不正确",
          "正文空位核对标记必须是布尔值"
        ])
      })
    });

    await expect(
      createApiValidationPipe().transform(
        {
          expectedRevision: 8,
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
          counterpartySignedFileIds: [123]
        },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 400,
        errors: expect.arrayContaining(["乙方盖章扫描件编号必须是文字"])
      })
    });

    await expect(
      createApiValidationPipe().transform(
        {
          expectedRevision: 8,
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
          counterpartySignedFileIds: ["dup-1", "dup-1"]
        },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 400,
        errors: expect.arrayContaining(["乙方盖章扫描件不能重复"])
      })
    });
  });

  it("rejects invalid UploadContractDraftFileDto slotKey with a pure Chinese message", async () => {
    await expect(
      createApiValidationPipe().transform(
        { slotKey: "invalid_slot" },
        { type: "body", metatype: UploadContractDraftFileDto }
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        errors: expect.arrayContaining(["合同草稿附件位置不正确"])
      })
    });
  });

  it("fails closed with the draft validation code for incomplete submissions", async () => {
    await expect(
      createApiValidationPipe().transform(
        {
          expectedRevision: 0,
          idempotencyKey: "retry-key",
          formalCode: "HT-FORGED"
        },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 400,
        code: "DRAFT_VALIDATION_FAILED"
      })
    });
  });
});

describe("GenerateContractDraftPreviewDto", () => {
  const metadata = {
    type: "body" as const,
    metatype: GenerateContractDraftPreviewDto
  };

  it("accepts only a positive saved draft revision", async () => {
    await expect(
      createApiValidationPipe().transform({ sourceRevision: 8 }, metadata)
    ).resolves.toBeInstanceOf(GenerateContractDraftPreviewDto);

    await expect(
      createApiValidationPipe().transform(
        { sourceRevision: 0, purpose: "internal_review" },
        metadata
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 400,
        code: "DRAFT_VALIDATION_FAILED"
      })
    });
  });
});
