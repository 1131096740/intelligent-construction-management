import "reflect-metadata";
import { validate } from "class-validator";
import { CreateSettlementTemplateDto } from "./settlement-template.dto";

describe("Settlement template DTO", () => {
  it("fails closed for unregistered amount roles and pricing modes", async () => {
    const input = Object.assign(new CreateSettlementTemplateDto(), {
      name: "测试结算模板",
      code: "SET-TEST",
      xlsxFileId: "file-1",
      compatibleContractTypeKeys: [],
      compatibleAmountRoles: ["unknown_role"],
      compatiblePricingModes: ["unknown_pricing"],
      columnSchema: {},
      printRules: {},
      evidenceRules: {},
      anomalyRules: {}
    });

    const messages = (await validate(input)).flatMap((error) =>
      Object.values(error.constraints ?? {})
    );

    expect(messages).toEqual(
      expect.arrayContaining([
        "兼容金额角色不在系统允许范围内",
        "兼容计价模式不在系统允许范围内"
      ])
    );
  });
});
