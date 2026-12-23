import { BadRequestException } from "@nestjs/common";
import { createApiValidationPipe } from "../../validation/api-validation";
import { BusinessEntryCreateTargetDto } from "./business-entry-create-target.dto";
import { BusinessEntryDraftRequestDto } from "./business-entry-draft-request.dto";
import { BusinessEntryExcelPreviewDto } from "./business-entry-excel-preview.dto";
import { BusinessEntrySubmissionTargetDto } from "./business-entry-submission-target.dto";
import {
  BusinessPartyCreateIntentDto,
  BusinessPartySubmissionIntentDto
} from "./business-party-create-intent.dto";

async function expectValidationErrors(
  value: unknown,
  metatype: new () => object
): Promise<string[]> {
  try {
    await createApiValidationPipe().transform(value, { type: "body", metatype });
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const response = (error as BadRequestException).getResponse() as {
      errors: string[];
    };
    return response.errors;
  }
  throw new Error(`Expected ${metatype.name} validation to fail`);
}

describe("business-entry-definition DTOs via ApiValidationPipe", () => {
  it("returns pure Chinese errors without English field names for BusinessEntryCreateTargetDto", async () => {
    const errors = await expectValidationErrors(
      {
        entityType: "",
        idempotencyKey: "bad-key",
        fingerprint: "",
        definitionKey: "",
        definitionVersion: 0
      },
      BusinessEntryCreateTargetDto
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        "业务单据类型不能为空",
        "请求防重标识格式不正确",
        "表单内容指纹不能为空",
        "填单模板标识不能为空",
        "填单模板版本必须大于零"
      ])
    );
    expect(errors.every((msg) => !/[A-Za-z_]/u.test(msg))).toBe(true);
  });

  it("returns pure Chinese errors without English field names for BusinessEntryDraftRequestDto", async () => {
    const errors = await expectValidationErrors(
      {
        definitionVersion: 0,
        expectedRevision: -1,
        target: "not-an-object",
        values: "not-an-object",
        operation: "invalid_op"
      },
      BusinessEntryDraftRequestDto
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        "填单模板版本必须大于零",
        "草稿版本不能小于零",
        "提交目标信息必须是对象",
        "表单填写内容必须是对象",
        "填单操作类型不正确"
      ])
    );
    expect(errors.every((msg) => !/[A-Za-z_]/u.test(msg))).toBe(true);
  });

  it("returns pure Chinese errors without English field names for BusinessEntryExcelPreviewDto", async () => {
    const errors = await expectValidationErrors(
      {
        definitionVersion: 0,
        targetEntityType: "",
        targetEntityId: "",
        targetCreateTarget: ""
      },
      BusinessEntryExcelPreviewDto
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        "填单模板版本必须大于零",
        "导入目标单据类型不能为空",
        "导入目标单据编号不能为空",
        "导入目标标识不能为空"
      ])
    );
    expect(errors.every((msg) => !/[A-Za-z_]/u.test(msg))).toBe(true);
  });

  it("returns pure Chinese errors without English field names for BusinessEntrySubmissionTargetDto", async () => {
    const errors = await expectValidationErrors(
      {
        entityType: "",
        probe: "",
        idempotencyKey: "bad",
        fingerprint: "",
        definitionKey: "",
        definitionVersion: 0
      },
      BusinessEntrySubmissionTargetDto
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        "业务单据类型不能为空",
        "提交校验凭据不能为空",
        "提交防重标识格式不正确",
        "表单内容指纹不能为空",
        "填单模板标识不能为空",
        "填单模板版本必须大于零"
      ])
    );
    expect(errors.every((msg) => !/[A-Za-z_]/u.test(msg))).toBe(true);
  });

  it("returns pure Chinese errors without English field names for BusinessPartyCreateIntentDto & BusinessPartySubmissionIntentDto", async () => {
    const createErrors = await expectValidationErrors(
      {
        idempotencyKey: "not-uuid",
        fingerprint: "short"
      },
      BusinessPartyCreateIntentDto
    );
    expect(createErrors).toEqual(
      expect.arrayContaining(["提交防重标识格式不正确", "客商内容指纹格式不正确"])
    );
    expect(createErrors.every((msg) => !/[A-Za-z_]/u.test(msg))).toBe(true);

    const submitErrors = await expectValidationErrors(
      {
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
        fingerprint: "a".repeat(64),
        probe: ""
      },
      BusinessPartySubmissionIntentDto
    );
    expect(submitErrors).toEqual(["提交校验凭据不能为空"]);
  });
});
