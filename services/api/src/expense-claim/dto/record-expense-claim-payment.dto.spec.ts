import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { RecordExpenseClaimPaymentDto } from "./record-expense-claim-payment.dto";

const legacy = {
  amountCents: "1800", paidAt: "2026-10-16", voucherFileId: "voucher",
  paymentMethod: "银行转账", confirmationPassword: "example"
};
const registeredFunding = {
  scopeKey: "company:example", expectedRegistrationId: "aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  sourceAllocations: [{ sourceBatchId: "bbbb1111-bbbb-4bbb-8bbb-bbbbbbbbbbbb", amountCents: "1800" }]
};
const validate = (body: unknown) => validateSync(plainToInstance(RecordExpenseClaimPaymentDto, body), { whitelist: true, forbidNonWhitelisted: true });

it("accepts historical requests and validates an explicit registered source selection", () => {
  expect(validate(legacy)).toEqual([]);
  expect(validate({ ...legacy, registeredFunding })).toEqual([]);
});

it.each([null, [], { ...registeredFunding, sourceAllocations: [] },
  { ...registeredFunding, sourceAllocations: [{ sourceBatchId: "not-a-batch", amountCents: "1800" }] },
  { ...registeredFunding, actualPayerCompanyId: "must-come-from-account" },
  { ...registeredFunding, openingTreatment: "included_in_opening", openingReason: "核对前已付" },
  { ...registeredFunding, openingTreatment: "included_in_opening", sourceAllocations: [] },
  { ...registeredFunding, openingTreatment: "included_in_opening", openingReason: "   ", sourceAllocations: [] },
  { ...registeredFunding, openingTreatment: "not_included", openingReason: "非期初不应填" }
])("rejects malformed or caller-specified registered funding", (funding) => {
  expect(validate({ ...legacy, registeredFunding: funding })).not.toEqual([]);
});

it("accepts included_in_opening registered funding with empty sourceAllocations and openingReason", () => {
  expect(
    validate({
      ...legacy,
      registeredFunding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        openingTreatment: "included_in_opening",
        openingReason: "2026-12-07 核对前已线下现金付讫",
        openingEvidence: "现金日记账第12页",
        sourceAllocations: []
      }
    })
  ).toEqual([]);
});

it("accepts omitted sourceAllocations or autoAllocateSources=true for automatic pool allocation", () => {
  expect(
    validate({
      ...legacy,
      registeredFunding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
      }
    })
  ).toEqual([]);
  expect(
    validate({
      ...legacy,
      registeredFunding: {
        scopeKey: "company:example",
        expectedRegistrationId: "aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        autoAllocateSources: true
      }
    })
  ).toEqual([]);
  // Conflicting autoAllocateSources=true + non-empty sourceAllocations is rejected
  expect(
    validate({
      ...legacy,
      registeredFunding: {
        ...registeredFunding,
        autoAllocateSources: true
      }
    })
  ).not.toEqual([]);
});
