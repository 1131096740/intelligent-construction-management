import { BadRequestException } from "@nestjs/common";
import { createApiValidationPipe } from "../validation/api-validation";
import {
  CreateUserFormDraftDto,
  ListUserFormDraftsQueryDto,
  UpdateUserFormDraftDto
} from "./dto/user-form-draft.dto";

describe("UserFormDraft DTO validation with ApiValidationPipe", () => {
  const pipe = createApiValidationPipe();

  it("accepts valid create payload including nested payload object and attachments", async () => {
    const result = await pipe.transform(
      {
        formKey: "offline_paid_backfill",
        schemaVersion: 1,
        title: "补录草稿",
        amountText: null,
        projectId: "project-1",
        scopeKey: "account-1",
        payload: {
          amountYuan: "123.45",
          sourceAllocations: [{ batchId: "b-1", amountYuan: "123.45" }]
        },
        attachments: [{ slotKey: "approval", fileId: "file-1" }]
      },
      { type: "body", metatype: CreateUserFormDraftDto }
    );
    expect(result).toMatchObject({
      formKey: "offline_paid_backfill",
      title: "补录草稿",
      amountText: null,
      payload: {
        amountYuan: "123.45",
        sourceAllocations: [{ batchId: "b-1", amountYuan: "123.45" }]
      },
      attachments: [{ slotKey: "approval", fileId: "file-1" }]
    });
  });

  it("rejects unsupported formKey and unexpected properties", async () => {
    await expect(
      pipe.transform(
        {
          formKey: "unknown_form",
          title: "非法",
          payload: {}
        },
        { type: "body", metatype: CreateUserFormDraftDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      pipe.transform(
        {
          expectedRevision: 1,
          extraField: "nope"
        },
        { type: "body", metatype: UpdateUserFormDraftDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("requires expectedRevision >= 1 on update and allows empty query strings on list", async () => {
    await expect(
      pipe.transform(
        { expectedRevision: 0, title: "bad" },
        { type: "body", metatype: UpdateUserFormDraftDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);

    const queryResult = await pipe.transform(
      { formKey: "", scopeKey: "" },
      { type: "query", metatype: ListUserFormDraftsQueryDto }
    );
    expect(queryResult).toEqual({ formKey: "", scopeKey: "" });
  });
});
