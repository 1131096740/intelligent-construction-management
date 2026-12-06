-- Non-destructive extension to allow 'none' (无票) invoice type and multi-rate confirmed tax facts.
-- Existing constraints are dropped safely if present and re-added as NOT VALID so historical rows are unaffected.

ALTER TABLE "ContractVersion"
  DROP CONSTRAINT IF EXISTS "ContractVersion_invoice_type_check";
ALTER TABLE "ContractVersion"
  ADD CONSTRAINT "ContractVersion_invoice_type_check"
  CHECK ("invoiceType" IS NULL OR "invoiceType" IN ('vat_general', 'vat_special', 'none')) NOT VALID;

ALTER TABLE "Settlement"
  DROP CONSTRAINT IF EXISTS "Settlement_invoice_type_snapshot_check";
ALTER TABLE "Settlement"
  ADD CONSTRAINT "Settlement_invoice_type_snapshot_check"
  CHECK (
    "invoiceTypeSnapshot" IS NULL
    OR "invoiceTypeSnapshot" IN ('vat_general', 'vat_special', 'none')
  ) NOT VALID;

ALTER TABLE "ContractVersion"
  DROP CONSTRAINT IF EXISTS "ContractVersion_confirmed_tax_facts_check";
ALTER TABLE "ContractVersion"
  ADD CONSTRAINT "ContractVersion_confirmed_tax_facts_check"
  CHECK (
    ("numericProtocolVersion" = 1 AND (
      "taxFactStatus" <> 'confirmed'
      OR (
        "invoiceType" IS NOT NULL
        AND (
          ("taxMode" = 'multiple_rate' AND "defaultTaxRatePercent" IS NULL)
          OR (
            "defaultTaxRatePercent" IS NOT NULL
            AND "defaultTaxRatePercent" > 0
            AND "defaultTaxRatePercent" <= 100
          )
        )
      )
    ))
    OR ("numericProtocolVersion" = 2 AND (
      "taxFactStatus" <> 'confirmed'
      OR (
        "invoiceType" IS NOT NULL
        AND (
          ("taxMode" = 'multiple_rate' AND "defaultTaxRatePercent" IS NULL)
          OR (
            "defaultTaxRatePercent" IS NOT NULL
            AND "defaultTaxRatePercent" BETWEEN 0 AND 100
          )
        )
      )
    ))
  ) NOT VALID;
