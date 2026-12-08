-- Pure additive table for V2 contract dual-control archive review (#515-B2).
-- Ordinary contract_staff submits mutually signed PDFs here for contract_director
-- confirmation or return; leaves existing pinned V2 ContractArchiveFile triggers intact.

CREATE TABLE IF NOT EXISTS "ContractV2ArchiveReview" (
  "id" TEXT NOT NULL,
  "contractVersionId" TEXT NOT NULL,
  "approvalInstanceId" TEXT NOT NULL,
  "sealTaskId" TEXT NOT NULL,
  "documentContentRevision" INTEGER NOT NULL,
  "documentContentFingerprint" TEXT NOT NULL,
  "fileIds" JSONB NOT NULL,
  "submittedByUserId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending_confirm',
  "reviewedByUserId" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "returnReason" TEXT,
  "archiveFileId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ContractV2ArchiveReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ContractV2ArchiveReview_status_check" CHECK ("status" IN ('pending_confirm', 'confirmed', 'returned')),
  CONSTRAINT "ContractV2ArchiveReview_fileIds_array_check" CHECK (jsonb_typeof("fileIds") = 'array' AND jsonb_array_length("fileIds") BETWEEN 1 AND 20)
);

CREATE INDEX IF NOT EXISTS "ContractV2ArchiveReview_contractVersionId_status_idx"
  ON "ContractV2ArchiveReview"("contractVersionId", "status");

CREATE INDEX IF NOT EXISTS "ContractV2ArchiveReview_status_createdAt_idx"
  ON "ContractV2ArchiveReview"("status", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "ContractV2ArchiveReview_one_pending_version"
  ON "ContractV2ArchiveReview"("contractVersionId")
  WHERE "status" = 'pending_confirm';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ContractV2ArchiveReview" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ContractV2ArchiveReview" TO jiangkong_backup_reader;
  END IF;
END $$;
