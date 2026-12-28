import { describe, expect, it } from "vitest";

import {
  CLEARING_AUTHORITY_EVENT_ENTRY_DEFINITION,
  CLEARING_CASE_ENTRY_DEFINITION,
  CLEARING_CONFIRMATION_ENTRY_DEFINITION,
  CLEARING_EVENT_ENTRY_DEFINITION
} from "../clearing/clearing-entry-definitions";

describe("POL-19D presentation-only entry definitions", () => {
  it("does not declare an authorization role and keeps original server capabilities authoritative", () => {
    for (const definition of [
      CLEARING_CASE_ENTRY_DEFINITION,
      CLEARING_EVENT_ENTRY_DEFINITION,
      CLEARING_AUTHORITY_EVENT_ENTRY_DEFINITION,
      CLEARING_CONFIRMATION_ENTRY_DEFINITION
    ]) {
      for (const field of definition.fields) {
        expect(field.permissions.view).toEqual([]);
        expect(field.permissions.edit).toEqual([]);
      }
    }
  });

  it("uses yuan-facing exact fields for clearing without exposing manual evidenceLevel choices", () => {
    expect(CLEARING_CASE_ENTRY_DEFINITION.fields.find(
      (field) => field.key === "authoritativeGrossCapYuan"
    )).toMatchObject({ type: "money", unit: "元", precision: 2, required: true });
    expect(CLEARING_EVENT_ENTRY_DEFINITION.fields.find(
      (field) => field.key === "amountYuan"
    )).toMatchObject({ type: "money", unit: "元", precision: 2, required: true });
    expect(CLEARING_EVENT_ENTRY_DEFINITION.fields.find(
      (field) => field.key === "evidenceLevel"
    )).toBeUndefined();
    expect(CLEARING_EVENT_ENTRY_DEFINITION.fields.map((field) => field.key)).toEqual([
      "kind",
      "amountYuan",
      "businessReason",
      "evidenceRef"
    ]);
    expect(CLEARING_CONFIRMATION_ENTRY_DEFINITION.fields.find(
      (field) => field.key === "amountYuan"
    )).toMatchObject({ type: "money", unit: "元", precision: 2, required: true });
    expect(CLEARING_CONFIRMATION_ENTRY_DEFINITION.fields.find(
      (field) => field.key === "sourceEventVersionId"
    )).toMatchObject({ type: "single_select" });
  });
});
