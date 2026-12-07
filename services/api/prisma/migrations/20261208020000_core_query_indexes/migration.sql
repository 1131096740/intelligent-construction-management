-- Pure additive query indexes for high-frequency approval, audit, contract,
-- settlement, payment, PDF, archive, RBAC, and operating-fact reads (#519).
-- Zero table/column/data mutations; all statements are idempotent.

CREATE INDEX IF NOT EXISTS "ApprovalActionLog_approvalInstanceId_createdAt_idx"
  ON "ApprovalActionLog"("approvalInstanceId", "createdAt");

CREATE INDEX IF NOT EXISTS "ApprovalActionLog_actorUserId_createdAt_idx"
  ON "ApprovalActionLog"("actorUserId", "createdAt");

CREATE INDEX IF NOT EXISTS "AuditLog_businessType_businessId_action_createdAt_idx"
  ON "AuditLog"("businessType", "businessId", "action", "createdAt");

CREATE INDEX IF NOT EXISTS "AuditLog_businessType_action_createdAt_idx"
  ON "AuditLog"("businessType", "action", "createdAt");

CREATE INDEX IF NOT EXISTS "AuditLog_actorUserId_createdAt_idx"
  ON "AuditLog"("actorUserId", "createdAt");

CREATE INDEX IF NOT EXISTS "ApprovalInstance_businessType_businessId_createdAt_idx"
  ON "ApprovalInstance"("businessType", "businessId", "createdAt");

CREATE INDEX IF NOT EXISTS "ApprovalInstance_status_businessType_updatedAt_idx"
  ON "ApprovalInstance"("status", "businessType", "updatedAt");

CREATE INDEX IF NOT EXISTS "ApprovalInstance_applicantUserId_status_updatedAt_idx"
  ON "ApprovalInstance"("applicantUserId", "status", "updatedAt");

CREATE INDEX IF NOT EXISTS "Contract_projectId_voidedAt_idx"
  ON "Contract"("projectId", "voidedAt");

CREATE INDEX IF NOT EXISTS "Contract_ownerUserId_voidedAt_updatedAt_idx"
  ON "Contract"("ownerUserId", "voidedAt", "updatedAt");

CREATE INDEX IF NOT EXISTS "Settlement_projectId_status_updatedAt_idx"
  ON "Settlement"("projectId", "status", "updatedAt");

CREATE INDEX IF NOT EXISTS "Settlement_contractVersionId_idx"
  ON "Settlement"("contractVersionId");

CREATE INDEX IF NOT EXISTS "PaymentRequest_projectId_status_idx"
  ON "PaymentRequest"("projectId", "status");

CREATE INDEX IF NOT EXISTS "PaymentRequest_contractVersionId_idx"
  ON "PaymentRequest"("contractVersionId");

CREATE INDEX IF NOT EXISTS "PaymentRequest_settlementId_idx"
  ON "PaymentRequest"("settlementId");

CREATE INDEX IF NOT EXISTS "PdfDocument_businessType_businessId_templateKey_createdAt_idx"
  ON "PdfDocument"("businessType", "businessId", "templateKey", "createdAt");

CREATE INDEX IF NOT EXISTS "PdfDocument_fileId_idx"
  ON "PdfDocument"("fileId");

CREATE INDEX IF NOT EXISTS "ArchiveRecord_businessType_businessId_departmentScope_idx"
  ON "ArchiveRecord"("businessType", "businessId", "departmentScope");

CREATE INDEX IF NOT EXISTS "ArchiveRecord_fileId_idx"
  ON "ArchiveRecord"("fileId");

CREATE INDEX IF NOT EXISTS "ProjectMember_userId_projectId_idx"
  ON "ProjectMember"("userId", "projectId");

CREATE INDEX IF NOT EXISTS "UserPosition_projectId_userId_idx"
  ON "UserPosition"("projectId", "userId");

CREATE INDEX IF NOT EXISTS "PaymentTermsVersion_contractVersionId_idx"
  ON "PaymentTermsVersion"("contractVersionId");

CREATE INDEX IF NOT EXISTS "PaymentTermsStage_paymentTermsVersionId_idx"
  ON "PaymentTermsStage"("paymentTermsVersionId");

CREATE INDEX IF NOT EXISTS "ContractArchiveFile_contractVersionId_status_idx"
  ON "ContractArchiveFile"("contractVersionId", "status");

CREATE INDEX IF NOT EXISTS "OperatingFact_projectId_status_id_idx"
  ON "OperatingFact"("projectId", "status", "id");
